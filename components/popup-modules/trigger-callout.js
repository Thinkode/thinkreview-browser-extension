/**
 * trigger-callout.js
 * A clickable note beside the collapsed ThinkReview tab, for the states where nothing happens
 * until the user acts: signed out, a pull request too large to review automatically, or a Git
 * host that still needs connecting. Without it these states are only visible inside the panel.
 */

const CALLOUT_ID = 'thinkreview-trigger-callout';
const SNOOZE_STORAGE_KEY = 'thinkreviewCalloutSnoozedUntil';
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
/** Closing these hides them for a week. The large pull request note is about one PR, so it is not snoozed. */
const SNOOZED_KINDS = new Set(['sign_in', 'connect']);

const cssURL = chrome.runtime.getURL('components/popup-modules/trigger-callout.css');
if (!document.querySelector(`link[href="${cssURL}"]`)) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = cssURL;
  document.head.appendChild(link);
}

const HOST_NAMES = { azure: 'Azure DevOps', bitbucket: 'Bitbucket' };

/** Counts up on every show and hide, so a slow storage read cannot show a note that is no longer true. */
let calloutVersion = 0;

/**
 * Text for each state.
 * @param {string} kind - 'sign_in' | 'large_pr' | 'connect'
 * @param {{ patchSize?: number, platform?: string }} [details]
 * @returns {{ title: string, detail: string, action: string } | null}
 */
export function getCalloutCopy(kind, details = {}) {
  if (kind === 'sign_in') {
    return {
      title: 'Review this pull request',
      detail: 'Sign in to ThinkReview to start. Only you see the review.',
      action: 'Sign in'
    };
  }
  if (kind === 'large_pr') {
    const size = Number(details.patchSize);
    const sizeKb = Number.isFinite(size) && size > 0 ? ` (${Math.max(1, Math.round(size / 1024))} KB)` : '';
    return {
      title: `Large pull request${sizeKb}`,
      detail: 'Large changes are not reviewed automatically. Start this one when you are ready.',
      action: 'Review now'
    };
  }
  if (kind === 'connect') {
    const host = HOST_NAMES[details.platform];
    return {
      title: host ? `Connect ${host} to review` : 'One step left to review',
      detail: 'ThinkReview needs access to read this pull request.',
      action: 'Show me how'
    };
  }
  return null;
}

function handleResize() {
  const callout = document.getElementById(CALLOUT_ID);
  const trigger = getTrigger();
  if (callout && trigger) positionCallout(callout, trigger);
}

function getTrigger() {
  return document.getElementById('code-review-btn') || document.getElementById('thinkreview-sidebar-tab');
}

async function isSnoozed(kind) {
  if (!SNOOZED_KINDS.has(kind)) return false;
  try {
    const stored = await chrome.storage.local.get([SNOOZE_STORAGE_KEY]);
    return Number(stored?.[SNOOZE_STORAGE_KEY]?.[kind]) > Date.now();
  } catch {
    return false;
  }
}

async function snooze(kind) {
  if (!SNOOZED_KINDS.has(kind)) return;
  try {
    const stored = await chrome.storage.local.get([SNOOZE_STORAGE_KEY]);
    await chrome.storage.local.set({
      [SNOOZE_STORAGE_KEY]: { ...(stored?.[SNOOZE_STORAGE_KEY] || {}), [kind]: Date.now() + SNOOZE_MS }
    });
  } catch {
    // The note is already closed on this page; it may show again on the next one.
  }
}

function positionCallout(callout, trigger) {
  const rect = trigger.getBoundingClientRect();
  const gap = 10;
  const triggerIsOnLeft = rect.left + rect.width / 2 < window.innerWidth / 2;
  callout.style.left = callout.style.right = callout.style.top = callout.style.bottom = '';
  if (triggerIsOnLeft) {
    callout.style.left = `${rect.right + gap}px`;
  } else {
    callout.style.right = `${window.innerWidth - rect.left + gap}px`;
  }
  if (trigger.id === 'thinkreview-sidebar-tab') {
    callout.style.top = `${rect.top + rect.height / 2}px`;
    callout.classList.add('is-centered');
  } else {
    callout.style.bottom = `${Math.max(8, window.innerHeight - rect.bottom)}px`;
  }
}

/**
 * Shows the note for a state. Replaces any note already on the page.
 * @param {string} kind - 'sign_in' | 'large_pr' | 'connect'
 * @param {Object} options
 * @param {{ patchSize?: number, platform?: string }} [options.details]
 * @param {() => void} options.onAction - Opens the panel
 * @param {(event: 'shown'|'clicked'|'dismissed') => void} [options.onEvent]
 * @returns {Promise<boolean>} true when the note was shown
 */
export async function showTriggerCallout(kind, { details, onAction, onEvent } = {}) {
  hideTriggerCallout();
  const version = calloutVersion;
  const copy = getCalloutCopy(kind, details);
  if (!copy || await isSnoozed(kind)) return false;

  const trigger = getTrigger();
  if (version !== calloutVersion || !trigger) return false;

  const callout = document.createElement('div');
  callout.id = CALLOUT_ID;
  callout.className = 'thinkreview-trigger-callout';
  callout.setAttribute('role', 'status');

  const title = document.createElement('p');
  title.className = 'thinkreview-trigger-callout-title';
  title.textContent = copy.title;

  const detail = document.createElement('p');
  detail.className = 'thinkreview-trigger-callout-detail';
  detail.textContent = copy.detail;

  const action = document.createElement('button');
  action.type = 'button';
  action.className = 'thinkreview-trigger-callout-action';
  action.textContent = copy.action;
  action.addEventListener('click', () => {
    hideTriggerCallout();
    onEvent?.('clicked');
    onAction?.();
  });

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'thinkreview-trigger-callout-close';
  close.setAttribute('aria-label', 'Close');
  close.textContent = '×';
  close.addEventListener('click', () => {
    hideTriggerCallout();
    onEvent?.('dismissed');
    snooze(kind);
  });

  callout.append(close, title, detail, action);
  positionCallout(callout, trigger);
  document.body.appendChild(callout);
  window.addEventListener('resize', handleResize);
  onEvent?.('shown');
  return true;
}

/** Removes the note, and cancels one that is still being prepared. */
export function hideTriggerCallout() {
  calloutVersion += 1;
  window.removeEventListener('resize', handleResize);
  document.getElementById(CALLOUT_ID)?.remove();
}
