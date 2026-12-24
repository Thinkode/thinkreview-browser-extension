/**
 * review-verdict.js
 * One line that says what a severity review found, shown before the details.
 */

const count = (n, word) => `${n} ${word} ${n === 1 ? 'issue' : 'issues'}`;

/**
 * @param {Object} review - { criticalIssues, highIssues, lowIssues }
 * @param {{ isPartial?: boolean }} [options] - isPartial: only part of the changes was reviewed
 * @returns {{ level: 'critical'|'high'|'low'|'clean', title: string, detail: string,
 *   counts: { critical: number, high: number, low: number }, isPartial: boolean } | null}
 *   null when the review does not carry all three lists, so a missing list is never read as "nothing found".
 */
export function getReviewVerdict(review, { isPartial = false } = {}) {
  const lists = [review?.criticalIssues, review?.highIssues, review?.lowIssues];
  if (!lists.every(Array.isArray)) return null;
  const [critical, high, low] = lists.map((list) => list.length);
  const counts = { critical, high, low };
  const partialNote = 'Only part of this pull request was reviewed, so check the rest yourself.';

  if (critical > 0) {
    return {
      level: 'critical',
      title: `Fix before merging: ${count(critical, 'critical')}`,
      detail: isPartial ? partialNote : 'Start with the critical findings below.',
      counts,
      isPartial
    };
  }
  if (high > 0) {
    return {
      level: 'high',
      title: `Worth a closer look: ${count(high, 'high')}`,
      detail: isPartial ? partialNote : 'No critical issues found.',
      counts,
      isPartial
    };
  }
  if (low > 0) {
    return {
      level: 'low',
      title: `Only minor points${isPartial ? ' in the part reviewed' : ''}: ${count(low, 'low')}`,
      detail: isPartial ? partialNote : 'No critical or high issues found.',
      counts,
      isPartial
    };
  }
  return {
    level: 'clean',
    title: isPartial ? 'No issues found in the part reviewed' : 'No issues found',
    detail: isPartial ? partialNote : 'ThinkReview has nothing to flag in these changes. The final call is yours.',
    counts,
    isPartial
  };
}
