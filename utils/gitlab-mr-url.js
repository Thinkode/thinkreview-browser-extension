// gitlab-mr-url.js
// GitLab merge request URL helpers. content.js is a classic script and keeps its own copy of
// GITLAB_MR_PATH_PATTERN; keep the two in sync.

/** `/merge_requests/<number>` (old and `/-/` layouts), followed by a tab such as `/diffs` or nothing. */
export const GITLAB_MR_PATH_PATTERN = /^(.*\/merge_requests\/\d+)(?:\/|$)/;

/**
 * True for a single merge request (any tab), false for the MR list, `/merge_requests/new` and other pages.
 * @param {string} pathname
 * @returns {boolean}
 */
export function isGitLabMRPath(pathname) {
  return GITLAB_MR_PATH_PATTERN.test(String(pathname || ''));
}

/**
 * The merge request's `.patch` URL, whichever tab is open (`/diffs.patch` or `/commits.patch` aren't patch URLs).
 * @param {string} origin - e.g. https://gitlab.example.com
 * @param {string} pathname
 * @returns {string|null}
 */
export function gitLabPatchUrl(origin, pathname) {
  const match = String(pathname || '').match(GITLAB_MR_PATH_PATTERN);
  return match ? `${origin}${match[1]}.patch` : null;
}
