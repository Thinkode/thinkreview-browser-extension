import { jest } from '@jest/globals';
import { getReviewVerdict } from '../components/utils/review-verdict.js';
import { renderSeverityLayout } from '../components/severity-review-layout.js';

const issue = (title) => ({ title, description: 'Why it matters', filePath: 'a.js', startLine: 1 });
const review = (critical, high, low) => ({
  prDescription: 'Adds a guard.',
  criticalIssues: Array.from({ length: critical }, (_, i) => issue(`c${i}`)),
  highIssues: Array.from({ length: high }, (_, i) => issue(`h${i}`)),
  lowIssues: Array.from({ length: low }, (_, i) => issue(`l${i}`))
});

let container;
let bubble;

beforeAll(async () => {
  globalThis.chrome = { runtime: { getURL: (path) => `chrome-extension://id/${path}` } };
  bubble = await import('../components/popup-modules/completion-message-bubble.js');
});

beforeEach(() => {
  document.body.innerHTML = '<div id="c"></div>';
  container = document.getElementById('c');
});

test.each([
  [[1, 3, 2], 'critical', 'Fix before merging: 1 critical issue'],
  [[0, 2, 1], 'high', 'Worth a closer look: 2 high issues'],
  [[0, 0, 1], 'low', 'Only minor points: 1 low issue'],
  [[0, 0, 0], 'clean', 'No issues found']
])('the most serious finding decides the verdict: %j', (counts, level, title) => {
  expect(getReviewVerdict(review(...counts))).toMatchObject({ level, title });
});

test('a partly reviewed pull request is never called clean without saying so', () => {
  const verdict = getReviewVerdict(review(0, 0, 0), { isPartial: true });
  expect(verdict.title).toBe('No issues found in the part reviewed');
  expect(verdict.detail).toContain('Only part of this pull request was reviewed');
  expect(bubble.getCompletionBubbleText(review(0, 0, 1), true, { isPartial: true }))
    .toBe('Only minor points in the part reviewed: 1 low issue');

  renderSeverityLayout(container, review(0, 0, 0), { onVerdictAction: jest.fn(), isPartial: true });
  expect(container.querySelector('.thinkreview-verdict')).not.toBeNull();
  expect(container.querySelector('.thinkreview-verdict-btn')).toBeNull();
});

test('a missing list gives no verdict and keeps every section', () => {
  const incomplete = { ...review(0, 0, 0), highIssues: undefined };
  expect(getReviewVerdict(incomplete)).toBeNull();
  expect(getReviewVerdict(null)).toBeNull();
  renderSeverityLayout(container, incomplete);
  expect(container.querySelector('.thinkreview-verdict')).toBeNull();
  expect(container.querySelectorAll('.thinkreview-severity-section')).toHaveLength(3);
});

test('the verdict comes first, with a button for each severity that has findings', () => {
  const onVerdictAction = jest.fn();
  renderSeverityLayout(container, review(1, 0, 2), { onVerdictAction });
  expect(container.firstElementChild.className).toContain('thinkreview-verdict-critical');
  const buttons = [...container.querySelectorAll('.thinkreview-verdict-btn')];
  expect(buttons.map((b) => b.textContent)).toEqual(['Critical 1', 'Low 2']);
  expect(container.querySelectorAll('.thinkreview-severity-section')).toHaveLength(2);

  const low = container.querySelector('.thinkreview-severity-section.thinkreview-severity-low');
  low.scrollIntoView = jest.fn();
  buttons[1].click();
  expect(low.scrollIntoView).toHaveBeenCalled();
  expect(onVerdictAction).toHaveBeenCalledWith('jump', { severity: 'low' });
});

test('a clean review offers an approval comment once', () => {
  const onVerdictAction = jest.fn();
  renderSeverityLayout(container, review(0, 0, 0), { onVerdictAction });
  expect(container.querySelectorAll('.thinkreview-severity-section')).toHaveLength(0);
  const button = container.querySelector('.thinkreview-verdict-btn');
  button.click();
  button.click();
  expect(onVerdictAction.mock.calls).toEqual([['approval_comment']]);
});

test('the bubble beside the tab reports a clean review with a check', () => {
  expect(bubble.getCompletionBubbleText(review(0, 0, 0), true)).toBe('No issues found');
  expect(bubble.getCompletionBubbleIcon(review(0, 0, 0), true)).toBe('check');
  expect(bubble.getCompletionBubbleText(review(0, 1, 0), true)).toContain('h0');
  expect(bubble.getCompletionBubbleIcon(review(0, 1, 0), true)).toBe('warning');
  expect(bubble.getCompletionBubbleIcon({ suggestions: ['x'] }, false)).toBe('warning');
});
