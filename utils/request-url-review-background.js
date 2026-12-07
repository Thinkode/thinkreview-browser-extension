/**
 * Start REVIEW_URL_CODE (reviewUrlCode_1_1). If Chrome / GFE drops the long
 * message (~5–6 min), poll POLL_REVIEW_URL_CODE (getReviewUrlCode_1_1) after
 * the safe window. Do not re-call REVIEW_URL_CODE — that starts another LLM run.
 * Do not abort the long fetch: Cloud Run can cancel on disconnect.
 */

import { createReviewTimeoutTracker } from './review-timeout-details.js';

const CHROME_SAFE_WAIT_MS = 4 * 60 * 1000;
const PRE_POLL_CHECK_MS = 2 * 1000;
const POLL_INTERVAL_MS = 15 * 1000;
const DEADLINE_MS = 15 * 60 * 1000;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getAiProvider() {
  const stored = await chrome.storage.local.get(['aiProvider']);
  return stored.aiProvider || 'cloud';
}

function sendMessage(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (resp) => {
      if (chrome.runtime.lastError) {
        resolve(null);
        return;
      }
      resolve(resp);
    });
  });
}

function isTerminalReviewResponse(resp) {
  if (!resp || resp.pending) return false;
  if (resp.isTransientTimeout) return false;
  if (resp.success === true && (resp.data?.status === 'success' || resp.data?.review)) return true;
  if (resp.success === true && (resp.data == null || resp.data === '')) return true;
  if (resp.success === false) return true;
  if (resp.isAuthExpired || resp.isLimitExceeded || resp.isPatchTooLarge || resp.isGitToolsUnavailable) {
    return true;
  }
  return false;
}

/**
 * @param {object} payload - mrUrl, mrId, language, forceRegenerate, reviewFormat, runAgents, reviewSource
 * @returns {Promise<object>} background response { success, data?, error?, ... }
 */
export { isTerminalReviewResponse };

export async function requestUrlReviewFromBackground(payload) {
  const startedAt = Date.now();
  const tracker = createReviewTimeoutTracker(startedAt);
  let settled = null;
  let replied = false;

  const longReview = sendMessage({ type: 'REVIEW_URL_CODE', ...payload }).then((resp) => {
    replied = true;
    tracker.recordReply(resp);
    if (settled == null && isTerminalReviewResponse(resp)) settled = resp;
    return resp;
  });

  while (settled == null && Date.now() - startedAt < DEADLINE_MS) {
    if (Date.now() - startedAt < CHROME_SAFE_WAIT_MS) {
      await wait(PRE_POLL_CHECK_MS);
      continue;
    }
    const pollResp = await sendMessage({
      type: 'POLL_REVIEW_URL_CODE',
      mrUrl: payload.mrUrl,
      mrId: payload.mrId,
      reviewFormat: payload.reviewFormat,
      startedAt,
    });
    tracker.recordPoll(pollResp);
    if (pollResp?.success && pollResp.data?.status === 'success') {
      settled = pollResp;
      break;
    }
    if (isTerminalReviewResponse(pollResp)) {
      settled = pollResp;
      break;
    }
    await wait(POLL_INTERVAL_MS);
  }

  if (settled) {
    if (settled.success === true && (settled.data == null || settled.data === '')) {
      return { success: false, error: 'URL review returned no result' };
    }
    return settled;
  }
  const repliedBeforeDeadline = replied;
  const late = await longReview;
  if (isTerminalReviewResponse(late)) return late;
  const aiProvider = await getAiProvider().catch(() => null);
  return {
    success: false,
    error: 'Review timed out. Please try again.',
    timeoutDetails: tracker.details({ aiProvider, repliedBeforeDeadline }),
  };
}
