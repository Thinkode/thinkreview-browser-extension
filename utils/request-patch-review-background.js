/**
 * Start REVIEW_PATCH_CODE and, if Chrome / GFE drops the long message (~5–6 min),
 * poll POLL_REVIEW_PATCH_CODE (getReviewPatchCode_1_1) after the safe window.
 * Do not abort the long fetch: Cloud Run can cancel reviewPatchCode_1_2 on disconnect.
 * Treat 504 / timeout as "still running" and keep polling until the cache is ready.
 * Cache polling is ThinkReview Cloud only (never Ollama / OpenRouter / self-hosted).
 */

import { createReviewTimeoutTracker } from './review-timeout-details.js';

// Chrome MV3 often kills the SW / message port around 5–6 min. Wait this long
// on REVIEW_PATCH_CODE before starting cache polls.
const CHROME_SAFE_WAIT_MS = 4 * 60 * 1000;
// Cheap loop while still inside the safe window (no cloud poll yet).
const PRE_POLL_CHECK_MS = 2 * 1000;
// Panel poll of getReviewPatchCode_1_1 after the safe window.
const POLL_INTERVAL_MS = 15 * 1000;
// Matches reviewPatchCode_1_1_v2 timeout; give up if cache never appears.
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
  if (resp.success === true && (resp.data?.status === 'success' || resp.data?.review)) return true;
  if (resp.isAuthExpired || resp.isLimitExceeded || resp.isPatchTooLarge) return true;
  return false;
}

/**
 * @param {object} payload - same fields as REVIEW_PATCH_CODE
 * @returns {Promise<object>} background response { success, data?, error?, ... }
 */
export async function requestPatchReviewFromBackground(payload) {
  // Same timestamp the backend uses to ignore older cached reviews.
  const startedAt = Date.now();
  const tracker = createReviewTimeoutTracker(startedAt);
  const aiProviderAtStart = await getAiProvider().catch(() => null);
  let settled = null;
  let replied = false;

  const longReview = sendMessage({ type: 'REVIEW_PATCH_CODE', ...payload, startedAt }).then((resp) => {
    replied = true;
    tracker.recordReply(resp);
    if (settled == null && isTerminalReviewResponse(resp)) settled = resp;
    return resp;
  });

  while (settled == null && Date.now() - startedAt < DEADLINE_MS) {
    if (Date.now() - startedAt < CHROME_SAFE_WAIT_MS || (await getAiProvider()) !== 'cloud') {
      await wait(PRE_POLL_CHECK_MS);
      continue;
    }
    const pollResp = await sendMessage({
      type: 'POLL_REVIEW_PATCH_CODE',
      patchContent: payload.patchContent,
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

  if (settled) return settled;
  const repliedBeforeDeadline = replied;
  const late = await longReview;
  if (isTerminalReviewResponse(late)) return late;
  return {
    success: false,
    error: 'Review timed out. Please try again.',
    timeoutDetails: tracker.details({ aiProvider: aiProviderAtStart, repliedBeforeDeadline }),
  };
}
