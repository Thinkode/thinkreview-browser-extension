import { jest } from '@jest/globals';
import { createReviewTimeoutTracker, describeReviewReply } from '../utils/review-timeout-details.js';
import { redactReviewErrorText, timeoutReportContext } from '../utils/review-failure.js';
import { requestPatchReviewFromBackground } from '../utils/request-patch-review-background.js';

describe('describeReviewReply', () => {
  it('labels each kind of reply', () => {
    expect(describeReviewReply(null)).toBe('no_reply');
    expect(describeReviewReply(undefined)).toBe('no_reply');
    expect(describeReviewReply({ success: true, pending: true })).toBe('pending');
    expect(describeReviewReply({ success: true, data: { status: 'pending' } })).toBe('pending');
    expect(describeReviewReply({ success: false, isTransientTimeout: true })).toBe('transient_timeout');
    expect(describeReviewReply({ success: true, data: {} })).toBe('success_without_review');
    expect(describeReviewReply({ success: false, error: 'HTTP error 500: boom' })).toBe('error');
    expect(describeReviewReply({})).toBe('unrecognized');
  });
});

describe('createReviewTimeoutTracker', () => {
  it('records the background reply, the polls and the elapsed time', () => {
    let clock = 1000;
    const tracker = createReviewTimeoutTracker(1000, () => clock);

    clock = 4000;
    tracker.recordReply({ success: false, error: 'Ollama error: model not found', provider: 'ollama' });
    clock = 5000;
    tracker.recordReply({ success: true }); // only the first reply counts
    tracker.recordPoll({ success: true, pending: true });
    tracker.recordPoll({ success: false, error: 'HTTP error 503: unavailable' });
    clock = 901000;

    expect(tracker.settled).toBe(true);
    expect(tracker.details({ aiProvider: 'ollama', settledBeforeDeadline: true })).toEqual({
      ai_provider: 'ollama',
      elapsed_ms: 900000,
      bg_replied: true,
      bg_settled: true,
      bg_settled_before_deadline: true,
      bg_reply_ms: 3000,
      bg_reply: 'error',
      bg_reply_provider: 'ollama',
      bg_error: 'Ollama error: model not found',
      polls: 2,
      last_poll: 'error',
      last_poll_error: 'HTTP error 503: unavailable',
    });
  });

  it('says when the background never answered', () => {
    const tracker = createReviewTimeoutTracker(0, () => 10);
    expect(tracker.settled).toBe(false);
    const details = tracker.details({ aiProvider: 'cloud', settledBeforeDeadline: false });
    expect(details.bg_replied).toBe(false);
    expect(details.bg_settled).toBe(false);
    expect(details.bg_reply).toBe('none');
    expect(details.bg_error).toBeUndefined();
    expect(details.polls).toBe(0);
  });

  it('does not count a dropped message as a reply', () => {
    const tracker = createReviewTimeoutTracker(0, () => 10);
    tracker.recordReply(null);
    const details = tracker.details({ settledBeforeDeadline: true });
    expect(details.bg_replied).toBe(false);
    expect(details.bg_settled).toBe(true);
    expect(details.bg_reply).toBe('no_reply');
  });
});

describe('timeoutReportContext', () => {
  it('redacts and shortens error text and pulls out the HTTP status', () => {
    const context = timeoutReportContext({
      elapsed_ms: 900000,
      bg_replied: true,
      bg_reply: 'error',
      bg_error: `HTTP error 500: {"message":"failed for dev@example.com at https://gw.acme.internal/review?token=abc"} ${'word '.repeat(80)}`,
      polls: 0,
    });
    expect(context.bg_http_status).toBe(500);
    expect(context.bg_error).not.toContain('dev@example.com');
    expect(context.bg_error).not.toContain('token=abc');
    expect(context.bg_error).toContain('[email]');
    expect(context.bg_error.length).toBeLessThanOrEqual(301);
    expect(context.bg_error.endsWith('…')).toBe(true);
    expect(context.last_poll_error).toBeUndefined();
  });

  it('removes key-like strings and quoted parse input', () => {
    const text = [
      'OpenRouter rejected sk-or-v1-0123456789abcdef0123',
      'Authorization: Bearer abc.def.ghi',
      `token ${'A1b2'.repeat(10)}`,
      'Unexpected token \'H\', "Here is th"... is not valid JSON',
    ].join(' | ');
    const redacted = redactReviewErrorText(text);
    expect(redacted).not.toContain('sk-or-v1');
    expect(redacted).not.toContain('abc.def.ghi');
    expect(redacted).not.toContain('A1b2A1b2');
    expect(redacted).not.toContain('Here is th');
    expect(redacted).toContain('[input] is not valid JSON');
    expect(redacted).toContain('OpenRouter rejected [redacted]');
    expect(redactReviewErrorText('')).toBeUndefined();
    expect(redactReviewErrorText(null)).toBeUndefined();
  });

  it('returns nothing for failures that are not timeouts', () => {
    expect(timeoutReportContext(null)).toEqual({});
    expect(timeoutReportContext(undefined)).toEqual({});
  });
});

describe('requestPatchReviewFromBackground timeout', () => {
  const realChrome = globalThis.chrome;

  afterEach(() => {
    jest.useRealTimers();
    globalThis.chrome = realChrome;
  });

  function mockChrome({ aiProvider, onMessage }) {
    globalThis.chrome = {
      runtime: {
        lastError: undefined,
        sendMessage: jest.fn((message, callback) => onMessage(message, callback)),
      },
      storage: {
        local: { get: jest.fn(async () => ({ aiProvider })) },
      },
    };
  }

  it('reports a background error that was hidden behind the timeout', async () => {
    jest.useFakeTimers();
    mockChrome({
      aiProvider: 'ollama',
      onMessage: (message, callback) => {
        if (message.type === 'REVIEW_PATCH_CODE') {
          setTimeout(() => callback({ success: false, error: 'Ollama error: model not found', provider: 'ollama' }), 2000);
        }
      },
    });

    const result = requestPatchReviewFromBackground({ patchContent: 'diff', mrId: '1' });
    await jest.advanceTimersByTimeAsync(15 * 60 * 1000 + 5000);
    const resp = await result;

    expect(resp.success).toBe(false);
    expect(resp.error).toBe('Review timed out. Please try again.');
    expect(resp.timeoutDetails).toMatchObject({
      ai_provider: 'ollama',
      bg_replied: true,
      bg_settled_before_deadline: true,
      bg_reply: 'error',
      bg_reply_provider: 'ollama',
      bg_error: 'Ollama error: model not found',
      polls: 0,
    });
    expect(resp.timeoutDetails.bg_reply_ms).toBeGreaterThanOrEqual(2000);
  });

  it('reports a dropped message and the cache polls for ThinkReview Cloud', async () => {
    jest.useFakeTimers();
    mockChrome({
      aiProvider: 'cloud',
      onMessage: (message, callback) => {
        if (message.type === 'REVIEW_PATCH_CODE') {
          // Chrome drops the long message after ~5 minutes.
          setTimeout(() => {
            globalThis.chrome.runtime.lastError = { message: 'The message port closed' };
            callback(undefined);
            globalThis.chrome.runtime.lastError = undefined;
          }, 5 * 60 * 1000);
          return;
        }
        if (message.type === 'POLL_REVIEW_PATCH_CODE') {
          setTimeout(() => callback({ success: true, pending: true }), 0);
        }
      },
    });

    const result = requestPatchReviewFromBackground({ patchContent: 'diff', mrId: '1' });
    await jest.advanceTimersByTimeAsync(16 * 60 * 1000);
    const resp = await result;

    expect(resp.error).toBe('Review timed out. Please try again.');
    expect(resp.timeoutDetails).toMatchObject({
      ai_provider: 'cloud',
      bg_replied: false,
      bg_settled: true,
      bg_reply: 'no_reply',
      last_poll: 'pending',
    });
    expect(resp.timeoutDetails.polls).toBeGreaterThan(30);
  });

  it('returns a successful review without timeout details', async () => {
    jest.useFakeTimers();
    mockChrome({
      aiProvider: 'cloud',
      onMessage: (message, callback) => {
        if (message.type === 'REVIEW_PATCH_CODE') {
          setTimeout(() => callback({ success: true, data: { status: 'success', review: {} } }), 1000);
        }
      },
    });

    const result = requestPatchReviewFromBackground({ patchContent: 'diff', mrId: '1' });
    await jest.advanceTimersByTimeAsync(5000);
    const resp = await result;

    expect(resp.success).toBe(true);
    expect(resp.timeoutDetails).toBeUndefined();
  });
});
