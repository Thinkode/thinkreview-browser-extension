// honeybadger-service.js
// Honeybadger error tracking service for Chrome extension

import { HONEYBADGER_API_KEY } from './env-config.js';

let honeybadgerInitialized = false;
let Honeybadger = null;

/**
 * Check if we're in a service worker context (ES module)
 * @returns {boolean}
 */
function isServiceWorkerContext() {
  return typeof chrome !== 'undefined' && chrome.runtime && 
         typeof chrome.runtime.getBackgroundPage === 'undefined' &&
         typeof window === 'undefined';
}

/**
 * Check if we're in a content script context
 * @returns {boolean}
 */
function isContentScriptContext() {
  return typeof chrome !== 'undefined' && chrome.runtime && 
         typeof window !== 'undefined' &&
         !window.location.href.startsWith('chrome-extension://') &&
         !window.location.href.startsWith('moz-extension://');
}

const PUBLIC_HOSTS = [
  { platform: 'github', test: (host) => host === 'github.com' },
  { platform: 'gitlab', test: (host) => host === 'gitlab.com' },
  { platform: 'bitbucket', test: (host) => host === 'bitbucket.org' },
  { platform: 'azure', test: (host) => host === 'dev.azure.com' || host.endsWith('.visualstudio.com') },
];

/**
 * Removes URL paths, query strings and email addresses from free text, keeping the host.
 * @param {unknown} text
 * @returns {string}
 */
export function redactSensitiveText(text) {
  return String(text ?? '')
    .replace(/\bhttps?:\/\/([^\s/"'<>?#]+)[^\s"'<>)]*/gi, (_, host) => `https://${host}/…`)
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]');
}

/**
 * Page details that are safe to send: the origin of a public host, or a placeholder
 * for self-hosted servers (their host names identify the customer).
 * @param {string} [href]
 * @returns {{ url: string, pagePlatform: string }}
 */
export function safePageDetails(href) {
  try {
    const url = new URL(href);
    if (url.protocol === 'chrome-extension:' || url.protocol === 'moz-extension:') {
      return { url: `${url.protocol}//extension`, pagePlatform: 'extension' };
    }
    const host = url.hostname.toLowerCase();
    const match = PUBLIC_HOSTS.find((entry) => entry.test(host));
    if (match) return { url: url.origin, pagePlatform: match.platform };
    return { url: 'https://self-hosted.invalid', pagePlatform: 'self_hosted' };
  } catch (_) {
    return { url: '', pagePlatform: 'unknown' };
  }
}

/**
 * Runs before every notice, including uncaught errors. By default the SDK sends the full
 * page URL and referrer, which name private repositories and pull requests.
 */
export function sanitizeNotice(notice) {
  try {
    const href = notice.url || (typeof location !== 'undefined' ? location.href : '');
    const { url, pagePlatform } = safePageDetails(href);
    notice.url = url;
    notice.cgiData = { ...(notice.cgiData || {}), HTTP_REFERER: '[FILTERED]' };
    notice.message = redactSensitiveText(notice.message);
    // Uncaught page errors (window.onerror) put the page URL in the backtrace, which names private repositories.
    if (Array.isArray(notice.backtrace)) {
      notice.backtrace = notice.backtrace.map((frame) => (
        frame && typeof frame.file === 'string' ? { ...frame, file: redactSensitiveText(frame.file) } : frame
      ));
    }
    if (typeof notice.stack === 'string') notice.stack = redactSensitiveText(notice.stack);
    notice.context = { page_platform: pagePlatform, ...(notice.context || {}) };
  } catch (_) {
    // Never block a notice because of sanitizing
  }
}

// Not actionable: tabs left open across an extension update, and a harmless browser warning from the page.
const IGNORED_MESSAGES = /extension context invalidated|ResizeObserver loop/i;

/** beforeNotify handler: returning false stops the notice from being sent. */
export function shouldSendNotice(notice) {
  return !IGNORED_MESSAGES.test(String(notice?.message ?? ''));
}

/**
 * Safe configure + setContext helper; never throws.
 */
function safeConfigure(hb, apiKey, revision) {
  try {
    if (!hb || typeof hb.configure !== 'function') return false;
    hb.configure({
      apiKey,
      environment: 'production',
      revision: revision || '',
      // Breadcrumbs record page navigation, request URLs and clicked text on PR pages.
      breadcrumbsEnabled: false,
    });
    if (!hb.__thinkreviewSanitizer && typeof hb.beforeNotify === 'function') {
      hb.beforeNotify(shouldSendNotice);
      hb.beforeNotify(sanitizeNotice);
      hb.__thinkreviewSanitizer = true;
    }
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Load and initialize Honeybadger SDK. Wrapped in error boundaries so vendor load/init failures never break the extension.
 * @returns {Promise<void>}
 */
async function initHoneybadger() {
  if (honeybadgerInitialized || !HONEYBADGER_API_KEY) return;

  try {
    const isServiceWorker = isServiceWorkerContext();
    const isContentScript = isContentScriptContext();
    const revision = typeof chrome?.runtime?.getManifest === 'function' ? chrome.runtime.getManifest().version : '';

    if (isServiceWorker) {
      // For ES module service workers, we need to load via fetch and eval
      try {
        const response = await fetch(chrome.runtime.getURL('vendor/honeybadger.ext.min.js'));
        if (!response.ok) return;
        const scriptText = await response.text();
        try {
          new Function(scriptText)();
        } catch (_) {
          return; // Vendor script execution failed
        }

        const hb = (typeof self !== 'undefined' && self.Honeybadger) ||
                   (typeof globalThis !== 'undefined' && globalThis.Honeybadger) ||
                   (typeof Honeybadger !== 'undefined' ? Honeybadger : null);

        if (hb && safeConfigure(hb, HONEYBADGER_API_KEY, revision)) {
          Honeybadger = hb;
          try {
            const userData = await chrome.storage.local.get(['userId']);
            if (userData.userId) {
              Honeybadger.setContext({ user_id: userData.userId });
            }
          } catch (_) {}
          honeybadgerInitialized = true;
        }
      } catch (_) {
        // fetch/network or script load failed
      }
      return;
    }

    if (isContentScript || typeof window !== 'undefined') {
      return new Promise((resolve) => {
        try {
          if (typeof window === 'undefined') {
            resolve();
            return;
          }

          if (window.Honeybadger) {
            if (safeConfigure(window.Honeybadger, HONEYBADGER_API_KEY, revision)) {
              Honeybadger = window.Honeybadger;
              honeybadgerInitialized = true;
              chrome.storage?.local?.get(['userId']).then((userData) => {
                try {
                  if (userData?.userId) {
                    Honeybadger?.setContext?.({ user_id: userData.userId });
                  }
                } catch (_) {}
              }).catch(() => {});
            }
            resolve();
            return;
          }

          const script = document.createElement('script');
          script.src = chrome.runtime.getURL('vendor/honeybadger.ext.min.js');
          script.onload = () => {
            try {
              if (window.Honeybadger && safeConfigure(window.Honeybadger, HONEYBADGER_API_KEY, revision)) {
                Honeybadger = window.Honeybadger;
                honeybadgerInitialized = true;
                chrome.storage?.local?.get(['userId']).then((userData) => {
                  try {
                    if (userData?.userId) {
                      Honeybadger?.setContext?.({ user_id: userData.userId });
                    }
                  } catch (_) {}
                }).catch(() => {});
              }
            } catch (_) {}
            resolve();
          };
          script.onerror = () => resolve();
          (document.head || document.documentElement).appendChild(script);
        } catch (_) {
          resolve();
        }
      });
    }
  } catch (_) {
    // Top-level boundary: init must never throw
  }
}

/**
 * Report an error to Honeybadger
 * @param {Error|string} error - Error object or error message
 * @param {Object} context - Additional context
 */
export function reportError(error, context = {}) {
  if (!honeybadgerInitialized || !Honeybadger) {
    return;
  }

  try {
    if (error instanceof Error) {
      Honeybadger.notify(error, { context });
    } else {
      Honeybadger.notify(error, {
        context: {
          level: 'error',
          ...context
        }
      });
    }
  } catch (e) {
    // Silently fail - Honeybadger shouldn't break logging
  }
}

/**
 * Report a message to Honeybadger
 * @param {string} message - Message to report
 * @param {Object} context - Additional context
 */
export function reportMessage(message, context = {}) {
  if (!honeybadgerInitialized || !Honeybadger) {
    return;
  }

  try {
    Honeybadger.notify(message, { context });
  } catch (e) {
    // Silently fail
  }
}

/**
 * Report an error with Honeybadger notice options (context, tags, fingerprint, component, action).
 * @param {Error} error
 * @param {{ context?: Object, tags?: string[], fingerprint?: string, component?: string, action?: string }} options
 * @returns {boolean} whether the notice was handed to Honeybadger
 */
export function notifyWithDetails(error, options = {}) {
  if (!honeybadgerInitialized || !Honeybadger) {
    return false;
  }

  try {
    Honeybadger.notify(error, options);
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Check if Honeybadger is initialized
 * @returns {boolean}
 */
export function isInitialized() {
  return honeybadgerInitialized && Honeybadger !== null;
}

// Initialize Honeybadger asynchronously
initHoneybadger().catch(() => {
  // Silently fail
});

export const HoneybadgerService = {
  initHoneybadger,
  reportError,
  reportMessage,
  notifyWithDetails,
  isInitialized
};

