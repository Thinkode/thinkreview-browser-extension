import {
  classifyReviewError,
  createReviewError,
  httpStatusFrom,
  isExpectedReviewError,
  pageUrlForReport,
} from '../utils/review-failure.js';
import { redactSensitiveText, safePageDetails, sanitizeNotice, shouldSendNotice } from '../utils/honeybadger-service.js';
import { errorDetails, formatMessage } from '../utils/logger.js';

describe('classifyReviewError', () => {
  it('turns tagged patch fetch failures into a status-specific type', () => {
    expect(classifyReviewError(createReviewError('patch_fetch', 'Not a Merge request page', { httpStatus: 404 })))
      .toBe('patch_fetch_404');
    expect(classifyReviewError(createReviewError('patch_fetch', 'Failed to fetch GitHub diff: 403 Forbidden')))
      .toBe('patch_fetch_403');
    expect(classifyReviewError(createReviewError('patch_fetch', 'Azure DevOps API error: 503 Service Unavailable')))
      .toBe('patch_fetch_5xx');
    expect(classifyReviewError(createReviewError('patch_fetch', 'Failed to fetch'))).toBe('patch_fetch_network');
    expect(classifyReviewError(createReviewError('patch_fetch', 'Review timed out'))).toBe('patch_fetch_timeout');
    expect(classifyReviewError(createReviewError('patch_fetch', 'Something else'))).toBe('patch_fetch_failed');
  });

  it('keeps other tagged types as they are', () => {
    expect(classifyReviewError(createReviewError('unsupported_platform', 'Unsupported platform')))
      .toBe('unsupported_platform');
  });

  it('classifies untagged errors from their message', () => {
    expect(classifyReviewError(new Error('HTTP error 400: {"message":"patchContent is required"}')))
      .toBe('no_code_changes');
    expect(classifyReviewError(new Error('Not a Pull request page'))).toBe('not_pr_page');
    expect(classifyReviewError(new Error('Azure DevOps token is invalid or expired.'))).toBe('azure_token');
    expect(classifyReviewError(new Error('Git credentials unavailable'))).toBe('git_credentials');
    expect(classifyReviewError(new Error('HTTP error 502: Bad Gateway'))).toBe('http_5xx');
    expect(classifyReviewError(new Error('HTTP 401: Unauthorized'))).toBe('http_401');
    expect(classifyReviewError(new Error('Review timed out. Please try again.'))).toBe('timeout');
    expect(classifyReviewError(new TypeError('Failed to fetch'))).toBe('network');
    expect(classifyReviewError(new Error('Invalid response from code review service'))).toBe('invalid_response');
    expect(classifyReviewError(new Error('Extension context invalidated.'))).toBe('extension_context_invalidated');
    expect(classifyReviewError(new Error('x is not a function'))).toBe('unknown');
  });

  it('does not read sizes or counts as HTTP statuses', () => {
    expect(httpStatusFrom(new Error('Patch has 4000 lines'))).toBeNull();
    expect(httpStatusFrom(new Error('Could not list repositories (404). Collection-level'))).toBe(404);
  });

  it('marks only user or page states as expected', () => {
    expect(isExpectedReviewError('no_code_changes')).toBe(true);
    expect(isExpectedReviewError('git_credentials')).toBe(true);
    expect(isExpectedReviewError('patch_fetch_404')).toBe(false);
    expect(isExpectedReviewError('unknown')).toBe(false);
  });
});

describe('Honeybadger privacy', () => {
  it('drops URL paths and email addresses from text', () => {
    expect(redactSensitiveText('Failed for https://github.com/acme/secret-repo/pull/7.diff?x=1 (dev@acme.com)'))
      .toBe('Failed for https://github.com/… ([email])');
  });

  it('keeps only the origin of public hosts and hides self-hosted hosts', () => {
    expect(safePageDetails('https://github.com/acme/secret-repo/pull/7/files'))
      .toEqual({ url: 'https://github.com', pagePlatform: 'github' });
    expect(safePageDetails('https://acme.visualstudio.com/Project/_git/repo/pullrequest/3'))
      .toEqual({ url: 'https://acme.visualstudio.com', pagePlatform: 'azure' });
    expect(safePageDetails('https://gitlab.acme.internal/team/repo/-/merge_requests/9'))
      .toEqual({ url: 'https://self-hosted.invalid', pagePlatform: 'self_hosted' });
  });

  it('rewrites the notice URL, referrer and message before sending', () => {
    const notice = {
      url: 'https://gitlab.com/acme/secret/-/merge_requests/1',
      message: 'Failed https://gitlab.com/acme/secret/-/merge_requests/1.patch',
      context: { component: 'content' },
    };
    sanitizeNotice(notice);
    expect(notice.url).toBe('https://gitlab.com');
    expect(notice.cgiData.HTTP_REFERER).toBe('[FILTERED]');
    expect(notice.message).toBe('Failed https://gitlab.com/…');
    expect(notice.context).toEqual({ page_platform: 'gitlab', component: 'content' });
  });

  it('removes page paths from the backtrace and stack of uncaught page errors', () => {
    const notice = {
      url: 'https://bitbucket.org/acme/secret/pull-requests/290/diff',
      message: 'ResizeObserver loop completed with undelivered notifications.',
      stack: 'Error\n    at https://bitbucket.org/acme/secret/pull-requests/290/diff:1:1',
      backtrace: [
        { file: 'https://bitbucket.org/acme/secret/pull-requests/290/diff', method: '?', number: 0 },
        { file: 'chrome-extension://abc/content.js', method: 'run', number: 10 },
      ],
    };
    sanitizeNotice(notice);
    expect(notice.backtrace).toEqual([
      { file: 'https://bitbucket.org/…', method: '?', number: 0 },
      { file: 'chrome-extension://abc/content.js', method: 'run', number: 10 },
    ]);
    expect(notice.stack).toBe('Error\n    at https://bitbucket.org/…');
  });
});

describe('shouldSendNotice', () => {
  it('drops known noise and keeps real errors', () => {
    expect(shouldSendNotice({ message: 'UnhandledPromiseRejectionWarning: Error: Extension context invalidated.' })).toBe(false);
    expect(shouldSendNotice({ message: 'ResizeObserver loop completed with undelivered notifications.' })).toBe(false);
    expect(shouldSendNotice({ message: 'Review timed out. Please try again.' })).toBe(true);
    expect(shouldSendNotice({})).toBe(true);
  });
});

describe('logger formatting', () => {
  it('writes Error objects as name and message instead of {}', () => {
    expect(formatMessage(['Error during code review:', new TypeError('boom')]))
      .toBe('Error during code review: TypeError: boom');
    expect(formatMessage(['data', { a: 1 }, null])).toBe('data {"a":1} null');
  });

  it('attaches the first Error in any position, redacted', () => {
    const details = errorDetails(['label', new Error('failed https://github.com/acme/repo/pull/1')]);
    expect(details.error_name).toBe('Error');
    expect(details.error_message).toBe('failed https://github.com/…');
    expect(typeof details.error_stack).toBe('string');
    expect(errorDetails(['no error here'])).toEqual({});
  });
});

describe('pageUrlForReport', () => {
  it('keeps the origin and path but drops the query string and fragment', () => {
    expect(pageUrlForReport('https://git.example.com/group/repo/-/merge_requests/12/diffs?private_token=abc#note_1'))
      .toBe('https://git.example.com/group/repo/-/merge_requests/12/diffs');
  });

  it('ignores missing, invalid and non-web URLs', () => {
    expect(pageUrlForReport(undefined)).toBeUndefined();
    expect(pageUrlForReport('not a url')).toBeUndefined();
    expect(pageUrlForReport('chrome-extension://abc/popup.html')).toBeUndefined();
  });
});
