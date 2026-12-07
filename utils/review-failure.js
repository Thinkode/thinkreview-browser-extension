// review-failure.js
// Classifies code review failures for GA4 and reports unexpected ones to Honeybadger.
// Nothing here sends code or email addresses. Page URLs are sent only for the
// failure types in PAGE_URL_ERROR_TYPES, which can't be debugged without them.

import { notifyWithDetails, redactSensitiveText } from './honeybadger-service.js';

/**
 * Where a review failed. Every stage except 'review' happens before review_started fires.
 *  - 'setup':       before the patch fetch (login check, loading UI)
 *  - 'patch_fetch': reading the diff from GitHub/GitLab/Bitbucket/Azure DevOps
 *  - 'prepare':     after the patch fetch, before the review request
 *  - 'review':      the review request and rendering the result
 */
export const REVIEW_STAGES = Object.freeze({
  SETUP: 'setup',
  PATCH_FETCH: 'patch_fetch',
  PREPARE: 'prepare',
  REVIEW: 'review',
});

// User or page state the panel already explains. These go to GA4 only, not Honeybadger.
const EXPECTED_ERROR_TYPES = new Set([
  'no_code_changes',
  'not_pr_page',
  'azure_token',
  'git_credentials',
  'extension_context_invalidated',
]);

// The page URL is the only way to tell why these happen (which host or URL shape we don't recognise).
const PAGE_URL_ERROR_TYPES = new Set([
  'unsupported_platform',
  'patch_fetch_404',
]);

/**
 * Page URL without query string or fragment (those can carry tokens), or undefined.
 * @param {string} [href]
 * @returns {string|undefined}
 */
export function pageUrlForReport(href) {
  try {
    const url = new URL(href);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    return `${url.origin}${url.pathname}`;
  } catch (_) {
    return undefined;
  }
}

/**
 * Error with a known error_type (and optional HTTP status) set where it is thrown.
 * @param {string} errorType
 * @param {string} message
 * @param {{ httpStatus?: number }} [extra]
 * @returns {Error}
 */
export function createReviewError(errorType, message, extra = {}) {
  const error = new Error(message);
  error.reviewErrorType = errorType;
  if (Number.isFinite(extra.httpStatus)) error.httpStatus = extra.httpStatus;
  return error;
}

/**
 * HTTP status in an error, from error.httpStatus or messages such as
 * "HTTP error 500: ...", "Failed to fetch GitHub diff: 404 Not Found",
 * "Azure DevOps API error: 403 Forbidden" or "Could not list repositories (404)".
 * @returns {number|null}
 */
export function httpStatusFrom(error, message = String(error?.message || '')) {
  if (Number.isFinite(error?.httpStatus)) return error.httpStatus;
  const match =
    message.match(/(?:HTTP|status|error|diff)[^0-9\n]{0,12}\b([45]\d\d)\b/i) ||
    message.match(/\(([45]\d\d)\)/);
  return match ? Number(match[1]) : null;
}

function isNetworkMessage(lower) {
  return (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network error') ||
    lower.includes('load failed')
  );
}

function statusType(prefix, status) {
  return status >= 500 ? `${prefix}5xx` : `${prefix}${status}`;
}

/**
 * GA4 error_type for a review failure. Values stay a small fixed set so the dimension is readable.
 * Throw sites can set it directly with createReviewError(); otherwise it comes from the message.
 * @param {unknown} error
 * @returns {string}
 */
export function classifyReviewError(error) {
  const tagged = error && typeof error === 'object' && typeof error.reviewErrorType === 'string'
    ? error.reviewErrorType
    : null;
  const message = String((error && error.message) || error || '');
  const lower = message.toLowerCase();

  if (lower.includes('extension context invalidated') || lower.includes('receiving end does not exist')) {
    return 'extension_context_invalidated';
  }
  if (tagged && tagged !== 'patch_fetch') return tagged;

  const status = httpStatusFrom(error, message);
  const timedOut = lower.includes('timed out') || lower.includes('timeout');

  if (tagged === 'patch_fetch') {
    if (status) return statusType('patch_fetch_', status);
    if (timedOut) return 'patch_fetch_timeout';
    if (isNetworkMessage(lower)) return 'patch_fetch_network';
    return 'patch_fetch_failed';
  }

  if (message.includes('patchContent') || lower.includes('no code changes')) return 'no_code_changes';
  if (message.includes('Not a Merge request') || message.includes('Not a Pull request')) return 'not_pr_page';
  if (message.includes('Azure DevOps token')) return 'azure_token';
  if (message.includes('Integrations') || message.includes('GIT_TOOLS') || message.includes('Git credentials')) {
    return 'git_credentials';
  }
  if (status) return statusType('http_', status);
  if (timedOut) return 'timeout';
  if (isNetworkMessage(lower)) return 'network';
  if (message.includes('Invalid response from code review service')) return 'invalid_response';
  return 'unknown';
}

/** True for failures the panel already explains to the user (missing token, no changes, ...). */
export function isExpectedReviewError(errorType) {
  return EXPECTED_ERROR_TYPES.has(errorType);
}

// Longest raw error text kept in a timeout report.
const MAX_REPORTED_ERROR_CHARS = 300;
// API keys (sk-or-..., sk-...), bearer tokens and other long key-like strings.
const KEY_LIKE = /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}|\bBearer\s+\S+|[A-Za-z0-9_+/=-]{32,}/gi;
// JSON.parse errors quote the start of the text they failed on, which can be model output.
const QUOTED_INPUT = /("[^"]*"\.\.\.|"[^"]*") is not valid JSON/g;

/**
 * Provider and backend error text with emails, URL paths, key-like strings and
 * quoted parse input removed, cut to MAX_REPORTED_ERROR_CHARS.
 * @param {unknown} text
 * @returns {string|undefined}
 */
export function redactReviewErrorText(text) {
  if (text == null || text === '') return undefined;
  const redacted = redactSensitiveText(String(text))
    .replace(QUOTED_INPUT, '[input] is not valid JSON')
    .replace(KEY_LIKE, '[redacted]');
  return redacted.length > MAX_REPORTED_ERROR_CHARS
    ? `${redacted.slice(0, MAX_REPORTED_ERROR_CHARS)}…`
    : redacted;
}

/**
 * Timeout details from utils/review-timeout-details.js, safe to send:
 * error text is redacted and shortened, and the HTTP status is pulled out.
 * @param {object|null|undefined} timeoutDetails
 * @returns {object}
 */
export function timeoutReportContext(timeoutDetails) {
  if (!timeoutDetails || typeof timeoutDetails !== 'object') return {};
  const bgError = timeoutDetails.bg_error;
  return {
    elapsed_ms: timeoutDetails.elapsed_ms,
    bg_replied: timeoutDetails.bg_replied,
    bg_settled: timeoutDetails.bg_settled,
    bg_settled_before_deadline: timeoutDetails.bg_settled_before_deadline,
    bg_reply_ms: timeoutDetails.bg_reply_ms,
    bg_reply: timeoutDetails.bg_reply,
    bg_reply_provider: timeoutDetails.bg_reply_provider,
    bg_error: redactReviewErrorText(bgError),
    bg_http_status: bgError ? httpStatusFrom(null, String(bgError)) || undefined : undefined,
    polls: timeoutDetails.polls,
    last_poll: timeoutDetails.last_poll,
    last_poll_error: redactReviewErrorText(timeoutDetails.last_poll_error),
  };
}

/**
 * Reports a review failure to Honeybadger unless it is an expected user/page state.
 * Each (stage, platform, error_type) combination gets its own Honeybadger error group.
 * @param {unknown} error
 * @param {{ stage: string, platform?: string|null, errorType: string, trigger?: string, reviewMode?: string, aiProvider?: string|null, timeoutDetails?: object|null, pageUrl?: string }} details
 * @returns {boolean} whether a notice was sent
 */
export function reportReviewFailure(error, details) {
  const { stage, errorType } = details;
  if (isExpectedReviewError(errorType)) return false;

  const platform = details.platform || 'unknown';
  const source = error instanceof Error ? error : new Error(String(error ?? 'Unknown review failure'));
  const notice = new Error(redactSensitiveText(source.message) || 'Unknown review failure');
  notice.name = source.name && source.name !== 'Error' ? source.name : 'ReviewFailure';
  if (source.stack) notice.stack = redactSensitiveText(source.stack);

  return notifyWithDetails(notice, {
    component: 'content',
    action: 'code_review',
    fingerprint: `review_failed:${stage}:${platform}:${errorType}`,
    tags: ['review_failed', `stage:${stage}`, `platform:${platform}`, `error_type:${errorType}`],
    context: {
      stage,
      platform,
      error_type: errorType,
      http_status: httpStatusFrom(source) || undefined,
      trigger: details.trigger,
      review_mode: details.reviewMode,
      ai_provider: details.aiProvider || undefined,
      page_url: PAGE_URL_ERROR_TYPES.has(errorType) ? pageUrlForReport(details.pageUrl) : undefined,
      ...timeoutReportContext(details.timeoutDetails),
    },
  });
}
