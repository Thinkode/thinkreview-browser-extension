/**
 * Records what happened while a review poller waited, so a "Review timed out"
 * report says why: did the background ever answer, with what, and what did the
 * cache polls see. Raw error text is kept here; review-failure.js redacts and
 * truncates it before it leaves the browser.
 */

/**
 * The AI provider setting ('cloud' when unset).
 * @returns {Promise<string>}
 */
export async function readAiProvider() {
  const stored = await chrome.storage.local.get(['aiProvider']);
  return stored.aiProvider || 'cloud';
}

/**
 * Short label for a background or poll response.
 * @param {object|null|undefined} resp
 * @returns {string}
 */
export function describeReviewReply(resp) {
  if (resp == null) return 'no_reply';
  if (resp.pending || resp.data?.status === 'pending') return 'pending';
  if (resp.isTransientTimeout) return 'transient_timeout';
  if (resp.success === true) return 'success_without_review';
  if (resp.success === false) return 'error';
  return 'unrecognized';
}

/**
 * @param {number} startedAt - Date.now() when the review request was sent
 * @param {() => number} [now]
 */
export function createReviewTimeoutTracker(startedAt, now = Date.now) {
  let reply = null;
  let settled = false;
  let settledMs = null;
  let polls = 0;
  let lastPoll = null;
  let lastPollError = null;

  return {
    /** Call when the long REVIEW_* message resolves (null when Chrome dropped it). */
    recordReply(resp) {
      if (settled) return;
      settled = true;
      reply = resp ?? null;
      settledMs = now() - startedAt;
    },

    /** True once the long message resolved, with an answer or because Chrome dropped it. */
    get settled() {
      return settled;
    },

    /** Call after each cache poll. */
    recordPoll(resp) {
      polls += 1;
      lastPoll = describeReviewReply(resp);
      lastPollError = resp && resp.success === false ? resp.error || null : null;
    },

    /**
     * bg_replied is true only for a real answer; a dropped message is bg_settled
     * with bg_reply 'no_reply'.
     * @param {{ aiProvider?: string|null, settledBeforeDeadline: boolean }} extra
     * @returns {object} timeout details for the failure report
     */
    details({ aiProvider = null, settledBeforeDeadline }) {
      return {
        ai_provider: aiProvider || undefined,
        elapsed_ms: now() - startedAt,
        bg_replied: settled && reply != null,
        bg_settled: settled,
        bg_settled_before_deadline: settledBeforeDeadline,
        bg_reply_ms: settledMs ?? undefined,
        bg_reply: settled ? describeReviewReply(reply) : 'none',
        bg_reply_provider: reply?.provider || undefined,
        bg_error: reply && reply.success === false ? reply.error || undefined : undefined,
        polls,
        last_poll: lastPoll || undefined,
        last_poll_error: lastPollError || undefined,
      };
    },
  };
}
