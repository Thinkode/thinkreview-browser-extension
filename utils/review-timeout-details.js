/**
 * Records what happened while a review poller waited, so a "Review timed out"
 * report says why: did the background ever answer, with what, and what did the
 * cache polls see. Raw error text is kept here; review-failure.js redacts and
 * truncates it before it leaves the browser.
 */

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
  let replied = false;
  let replyMs = null;
  let polls = 0;
  let lastPoll = null;
  let lastPollError = null;

  return {
    /** Call when the long REVIEW_* message resolves (null when Chrome dropped it). */
    recordReply(resp) {
      if (replied) return;
      replied = true;
      reply = resp ?? null;
      replyMs = now() - startedAt;
    },

    /** Call after each cache poll. */
    recordPoll(resp) {
      polls += 1;
      lastPoll = describeReviewReply(resp);
      lastPollError = resp && resp.success === false ? resp.error || null : null;
    },

    /**
     * @param {{ aiProvider?: string|null, repliedBeforeDeadline: boolean }} extra
     * @returns {object} timeout details for the failure report
     */
    details({ aiProvider = null, repliedBeforeDeadline }) {
      return {
        ai_provider: aiProvider || undefined,
        elapsed_ms: now() - startedAt,
        bg_replied: replied,
        bg_replied_before_deadline: repliedBeforeDeadline,
        bg_reply_ms: replyMs ?? undefined,
        bg_reply: replied ? describeReviewReply(reply) : 'none',
        bg_reply_provider: reply?.provider || undefined,
        bg_error: reply && reply.success === false ? reply.error || undefined : undefined,
        polls,
        last_poll: lastPoll || undefined,
        last_poll_error: lastPollError || undefined,
      };
    },
  };
}
