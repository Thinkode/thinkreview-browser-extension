/**
 * Several account-data requests can be in flight after a review, and their answers can arrive
 * out of order. An answer read before the review was charged carries an older last-review time
 * and a lower usage count; storing it after a newer answer would make the meters go backwards.
 */

const USAGE_KEYS = ['monthReviewCount', 'todayReviewCount', 'lastReviewDate'];

/**
 * Milliseconds since epoch from a stored last-review time: an ISO string, epoch milliseconds,
 * or a Firestore timestamp as JSON ({ seconds } or { _seconds }). Null when unknown.
 */
export function reviewTimeMs(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'object') {
    const seconds = value.seconds ?? value._seconds;
    return Number.isFinite(seconds) ? seconds * 1000 : null;
  }
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * The fields to store from a fresh account-data answer. When the answer is older than what is
 * stored (its last review is earlier), its usage counts are left out and the stored ones kept.
 * Everything else in the answer is stored as usual.
 * @param {Object} incoming - account data from the server
 * @param {Object} stored - current values of the usage keys in storage
 * @returns {Object}
 */
export function freshUserDataToStore(incoming, stored) {
  const incomingAt = reviewTimeMs(incoming?.lastReviewDate);
  const storedAt = reviewTimeMs(stored?.lastReviewDate);
  if (incomingAt === null || storedAt === null || incomingAt >= storedAt) return { ...incoming };
  const kept = { ...incoming };
  for (const key of USAGE_KEYS) delete kept[key];
  return kept;
}

export { USAGE_KEYS };
