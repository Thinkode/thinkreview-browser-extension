// bitbucket-access.js
// The optional browser permission that lets ThinkReview run on Bitbucket Cloud.
// Shared by the popup, the portal's Allow window and the background script.

/** Bitbucket Cloud pages and the Bitbucket API. */
export const BITBUCKET_ORIGINS = ['https://bitbucket.org/*', 'https://api.bitbucket.org/*'];

/**
 * After the permission is granted: store it and ask the background to register the content
 * script and load it into Bitbucket tabs that are already open.
 */
export async function rememberBitbucketAllowed() {
  await chrome.storage.local.set({ bitbucketAllowed: true });
  chrome.runtime.sendMessage({ type: 'UPDATE_CONTENT_SCRIPTS' }, () => void chrome.runtime.lastError);
}
