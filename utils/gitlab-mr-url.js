// gitlab-mr-url.js
// GitLab merge request URL helpers. content.js is a classic script and keeps its own copy of
// GITLAB_MR_PATH_PATTERN; keep the two in sync.

/**
 * `/merge_requests/<number>` (old and `/-/` layouts), followed by a tab such as `/diffs` or nothing.
 * Group 1 is the MR's own path; content.js appends `.patch` to it for the patch URL.
 */
export const GITLAB_MR_PATH_PATTERN = /^(.*\/merge_requests\/\d+)(?:\/|$)/;

/**
 * True for a single merge request (any tab), false for the MR list, `/merge_requests/new` and other pages.
 * @param {string} pathname
 * @returns {boolean}
 */
export function isGitLabMRPath(pathname) {
  return GITLAB_MR_PATH_PATTERN.test(String(pathname || ''));
}
