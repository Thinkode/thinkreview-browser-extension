/**
 * Severity review layout — PR description + Critical / High / Low issues.
 * Loaded via chrome.runtime.getURL for Firefox-safe dynamic imports.
 */

import { getReviewVerdict } from './utils/review-verdict.js';

const SEVERITIES = [
  { key: 'critical', label: 'Critical', field: 'criticalIssues' },
  { key: 'high', label: 'High', field: 'highIssues' },
  { key: 'low', label: 'Low', field: 'lowIssues' }
];

/**
 * The verdict line, with a button per severity that has findings, or a next step when there are none.
 * @param {ReturnType<typeof getReviewVerdict>} verdict
 * @param {HTMLElement} container - Holds the severity sections the buttons scroll to
 * @param {(event: string, details?: Object) => void} [onVerdictAction]
 * @returns {HTMLElement}
 */
function buildVerdict(verdict, container, onVerdictAction) {
  const box = document.createElement('div');
  box.className = `gl-mb-4 thinkreview-verdict thinkreview-verdict-${verdict.level}`;

  const title = document.createElement('h5');
  title.className = 'thinkreview-verdict-title';
  title.textContent = verdict.title;

  const detail = document.createElement('p');
  detail.className = 'thinkreview-verdict-detail';
  detail.textContent = verdict.detail;
  box.append(title, detail);

  const actions = document.createElement('div');
  actions.className = 'thinkreview-verdict-actions';
  const addButton = (label, onClick) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'thinkreview-verdict-btn';
    button.textContent = label;
    button.addEventListener('click', onClick);
    actions.appendChild(button);
    return button;
  };

  if (verdict.level === 'clean') {
    // No approval is suggested for changes that were only partly read.
    if (typeof onVerdictAction === 'function' && !verdict.isPartial) {
      const button = addButton('Write an approval comment', () => {
        button.disabled = true;
        onVerdictAction('approval_comment');
      });
    }
  } else {
    SEVERITIES.filter(({ key }) => verdict.counts[key] > 0).forEach(({ key, label }) => {
      const button = addButton(`${label} ${verdict.counts[key]}`, () => {
        container.querySelector(`.thinkreview-severity-section.thinkreview-severity-${key}`)
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        onVerdictAction?.('jump', { severity: key });
      });
      button.classList.add(`thinkreview-verdict-btn-${key}`);
      button.setAttribute('aria-label', `Go to ${label.toLowerCase()} issues (${verdict.counts[key]})`);
    });
  }
  if (actions.childElementCount > 0) box.appendChild(actions);
  return box;
}

/**
 * @param {{ filePath?: string, startLine?: number, endLine?: number }} issue
 * @returns {string}
 */
function formatLocation(issue) {
  if (!issue || !issue.filePath) return '';
  const start = typeof issue.startLine === 'number' ? issue.startLine : null;
  const end = typeof issue.endLine === 'number' ? issue.endLine : start;
  if (start == null) return issue.filePath;
  if (end != null && end !== start) {
    return `${issue.filePath}:${start}-${end}`;
  }
  return `${issue.filePath}:${start}`;
}

/**
 * @param {string} title
 * @param {string} severityClass - CSS modifier (critical|high|low)
 * @param {Array} issues
 * @param {Object} handlers
 * @param {Function} [handlers.onIssueClick]
 * @param {Function} [handlers.markdownToHtml]
 * @param {Function} [handlers.preprocessAIResponse]
 * @param {Function} [handlers.attachCopyButtonToItem]
 * @param {Function} [handlers.attachPostCommentButtonToItem]
 * @returns {HTMLElement|null}
 */
function buildIssueSection(title, severityClass, issues, handlers = {}) {
  const section = document.createElement('div');
  section.className = `gl-mb-4 thinkreview-severity-section thinkreview-severity-${severityClass}`;

  const heading = document.createElement('h5');
  heading.className = 'gl-font-weight-bold thinkreview-section-title';
  heading.textContent = title;
  section.appendChild(heading);

  if (!Array.isArray(issues) || issues.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'thinkreview-severity-empty';
    empty.textContent = 'None found.';
    section.appendChild(empty);
    return section;
  }

  const list = document.createElement('ul');
  list.className = 'gl-pl-5 thinkreview-section-list thinkreview-severity-list';

  const {
    onIssueClick,
    markdownToHtml,
    preprocessAIResponse,
    attachCopyButtonToItem,
    attachPostCommentButtonToItem
  } = handlers;

  issues.forEach((issue) => {
    const li = document.createElement('li');
    li.className = 'thinkreview-severity-issue-item';

    const wrapper = document.createElement('div');
    wrapper.className = 'thinkreview-item-wrapper thinkreview-severity-issue-wrapper';

    const content = document.createElement('div');
    content.className = 'thinkreview-severity-issue-content';

    const titleEl = document.createElement('div');
    titleEl.className = 'thinkreview-severity-issue-title';
    titleEl.textContent = issue.title || 'Untitled issue';
    content.appendChild(titleEl);

    const location = formatLocation(issue);
    if (location) {
      const locEl = document.createElement('div');
      locEl.className = 'thinkreview-severity-issue-location';
      locEl.textContent = location;
      content.appendChild(locEl);
    }

    const descEl = document.createElement('div');
    descEl.className = 'thinkreview-severity-issue-description thinkreview-section-content';
    const descText = issue.description || '';
    if (typeof markdownToHtml === 'function' && typeof preprocessAIResponse === 'function') {
      descEl.innerHTML = markdownToHtml(preprocessAIResponse(descText));
    } else {
      descEl.textContent = descText;
    }
    content.appendChild(descEl);

    const issuePlainText = [
      issue.title || '',
      location,
      issue.description || ''
    ].filter(Boolean).join('\n\n');

    if (typeof onIssueClick === 'function') {
      wrapper.classList.add('thinkreview-clickable-item');
      wrapper.setAttribute('title', 'Click to ask a follow-up about this issue');
      wrapper.addEventListener('click', (e) => {
        if (
          e.target.closest('.thinkreview-copy-btn') ||
          e.target.closest('.thinkreview-item-copy-btn') ||
          e.target.closest('.thinkreview-item-post-comment-btn') ||
          e.target.closest('.thinkreview-ide-assist-btn')
        ) {
          return;
        }
        onIssueClick(issuePlainText.replace(/\n\n/g, '\n'), severityClass, issue);
      });
    }

    wrapper.appendChild(content);

    if (typeof attachCopyButtonToItem === 'function') {
      const copySource = document.createElement('div');
      copySource.textContent = issuePlainText;
      attachCopyButtonToItem(copySource, wrapper);
    }

    if (typeof attachPostCommentButtonToItem === 'function') {
      attachPostCommentButtonToItem(wrapper, () => issuePlainText);
    }

    li.appendChild(wrapper);
    list.appendChild(li);
  });

  section.appendChild(list);
  return section;
}

/**
 * Render the severity review layout into a container.
 * @param {HTMLElement} container
 * @param {Object} review - { prDescription, criticalIssues, highIssues, lowIssues, suggestedQuestions }
 * @param {Object} [handlers]
 * @param {Function} [handlers.onIssueClick] - (plainText, severity, issue) => void
 * @param {Function} [handlers.markdownToHtml]
 * @param {Function} [handlers.preprocessAIResponse]
 * @param {Function} [handlers.attachCopyButtonToItem]
 * @param {Function} [handlers.attachPostCommentButtonToItem]
 * @param {Function} [handlers.applySimpleSyntaxHighlighting]
 * @param {(event: 'jump'|'approval_comment', details?: Object) => void} [handlers.onVerdictAction]
 * @param {boolean} [handlers.isPartial] - Only part of the changes was reviewed
 * @returns {HTMLElement|null}
 */
export function renderSeverityLayout(container, review, handlers = {}) {
  if (!container || !review) return null;

  container.replaceChildren();
  container.classList.remove('gl-hidden');

  const {
    markdownToHtml,
    preprocessAIResponse,
    attachCopyButtonToItem,
    attachPostCommentButtonToItem,
    applySimpleSyntaxHighlighting,
    onIssueClick,
    onVerdictAction,
    isPartial = false
  } = handlers;

  const verdict = getReviewVerdict(review, { isPartial });
  if (verdict) container.appendChild(buildVerdict(verdict, container, onVerdictAction));

  // PR Description section
  const prSection = document.createElement('div');
  prSection.className = 'gl-mb-4 thinkreview-severity-pr-section';

  const prHeader = document.createElement('div');
  prHeader.className = 'thinkreview-section-header-row';

  const prTitle = document.createElement('h5');
  prTitle.className = 'gl-font-weight-bold thinkreview-section-title';
  prTitle.textContent = 'PR Description';
  prHeader.appendChild(prTitle);
  prSection.appendChild(prHeader);

  const prWrapper = document.createElement('div');
  prWrapper.className = 'thinkreview-item-wrapper';
  const prContent = document.createElement('div');
  prContent.className = 'thinkreview-section-content thinkreview-severity-pr-description';
  // Spacing comes from the model (blank lines after sentences); markdownToHtml
  // turns those newlines into breaks — do not regex-split on '.' / '!' / '?'.
  const prText = review.prDescription || 'No PR description provided.';
  if (typeof markdownToHtml === 'function' && typeof preprocessAIResponse === 'function') {
    prContent.innerHTML = markdownToHtml(preprocessAIResponse(prText));
  } else {
    prContent.textContent = prText;
  }
  prWrapper.appendChild(prContent);

  if (typeof attachCopyButtonToItem === 'function') {
    const copySource = document.createElement('div');
    copySource.textContent = prText;
    attachCopyButtonToItem(copySource, prWrapper);
  }

  if (typeof attachPostCommentButtonToItem === 'function') {
    attachPostCommentButtonToItem(prWrapper, () => prText);
  }

  prSection.appendChild(prWrapper);
  container.appendChild(prSection);

  const issueHandlers = {
    onIssueClick,
    markdownToHtml,
    preprocessAIResponse,
    attachCopyButtonToItem,
    attachPostCommentButtonToItem
  };

  SEVERITIES.forEach(({ key, label, field }) => {
    const issues = review[field];
    const total = Array.isArray(issues) ? issues.length : 0;
    // The verdict already says which severities are empty.
    if (verdict && total === 0) return;
    container.appendChild(buildIssueSection(`${label} Issues (${total})`, key, issues, issueHandlers));
  });

  if (typeof applySimpleSyntaxHighlighting === 'function') {
    applySimpleSyntaxHighlighting(container);
  }

  return container;
}

export default { renderSeverityLayout };
