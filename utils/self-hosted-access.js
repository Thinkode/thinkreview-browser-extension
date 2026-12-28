// self-hosted-access.js
// Letting ThinkReview run on a company's own Git server (GitLab self-managed, Azure DevOps
// Server, GitHub Enterprise Server). The browser permission for the server and the saved
// domain list go together: the review button only shows on a domain that has both.
// Shared by the portal's Allow window and the background script.

/** The kinds of server the portal can ask for, and the storage list each one is kept in. */
export const SELF_HOSTED_PLATFORMS = {
  gitlab: { storageKey: 'gitlabDomains', defaults: ['https://gitlab.com'], label: 'GitLab' },
  azureDevOps: { storageKey: 'azureDevOpsDomains', defaults: [], label: 'Azure DevOps Server' },
  github: { storageKey: 'githubEnterpriseDomains', defaults: [], label: 'GitHub Enterprise Server' },
};

const MAX_SERVER_URL_LENGTH = 2048;

/** `https://host[:port]` of a saved domain (stored with or without a scheme or path), or null. */
export function domainOrigin(domain) {
  if (typeof domain !== 'string') return null;
  const value = domain.trim();
  if (!value) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    if (!['http:', 'https:'].includes(url.protocol) || !url.host) return null;
    return `${url.protocol}//${url.host}`.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * What the portal asked for, checked: one named server of a known kind. Anything else
 * (an unknown kind, a wildcard host, a URL with a sign-in in it, another scheme) is null.
 * @returns {{ platform: string, storageKey: string, defaults: string[], label: string,
 *   origin: string, host: string, pattern: string } | null}
 */
export function selfHostedTarget(platform, serverUrl) {
  const config = Object.prototype.hasOwnProperty.call(SELF_HOSTED_PLATFORMS, platform)
    ? SELF_HOSTED_PLATFORMS[platform]
    : null;
  if (!config || typeof serverUrl !== 'string') return null;
  const raw = serverUrl.trim();
  if (!raw || raw.length > MAX_SERVER_URL_LENGTH || !/^https?:\/\//i.test(raw)) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  if (!url.hostname || url.username || url.password) return null;
  // One server only: the browser treats * in a host as "every matching site".
  if (url.hostname.includes('*')) return null;
  const origin = `${url.protocol}//${url.host}`.toLowerCase();
  return {
    platform,
    ...config,
    origin,
    host: url.host.toLowerCase(),
    pattern: `${origin}/*`,
  };
}

export function listHasOrigin(domains, origin) {
  return Array.isArray(domains) && domains.some((domain) => domainOrigin(domain) === origin);
}

async function savedDomains(target) {
  const result = await chrome.storage.local.get([target.storageKey]);
  const saved = result[target.storageKey];
  return Array.isArray(saved) ? saved : target.defaults;
}

/** True when the browser permission is granted and the server is in its saved list. */
export async function isServerAllowed(target) {
  if (!await chrome.permissions.contains({ origins: [target.pattern] })) return false;
  return listHasOrigin(await savedDomains(target), target.origin);
}

const SAVED_DOMAINS_LOCK = 'thinkreview-saved-domains';
let pendingUpdate = Promise.resolve();

/**
 * Runs one change to a saved list at a time. A change reads the list and writes it back, so
 * two at once (two Allow windows) would each write a list without the other's server. Calls
 * in this page are queued here; the browser lock orders them across the extension's pages.
 */
function oneAtATime(task) {
  const locks = globalThis.navigator?.locks;
  const run = () => (locks ? locks.request(SAVED_DOMAINS_LOCK, task) : task());
  const result = pendingUpdate.then(run, run);
  pendingUpdate = result.catch(() => {});
  return result;
}

/**
 * After the permission is granted: add the server to its list. The background script
 * registers the review button for it when the list changes; the message covers the case
 * where the list already had it.
 * @returns {Promise<boolean>} true when the server was newly added
 */
export async function rememberServerAllowed(target) {
  const added = await oneAtATime(async () => {
    const domains = await savedDomains(target);
    if (listHasOrigin(domains, target.origin)) return false;
    await chrome.storage.local.set({ [target.storageKey]: [...domains, target.origin] });
    return true;
  });
  chrome.runtime.sendMessage({ type: 'UPDATE_CONTENT_SCRIPTS' }, () => void chrome.runtime.lastError);
  return added;
}
