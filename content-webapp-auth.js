/**
 * Content script for ThinkReview webapp domain
 * Listens for Firebase auth state changes and notifies the extension
 * 
 * Security: This script only runs on trusted webapp domains
 */

(function() {
  'use strict';

  // The portal reads this attribute from the shared document. The same event is
  // also dispatched on document and window.
  function markExtensionInstalled() {
    const root = document.documentElement;
    if (!root) return;
    if (!canMessageExtension()) {
      root.removeAttribute('data-thinkreview-extension');
      return;
    }
    root.setAttribute('data-thinkreview-extension', '1');
    document.dispatchEvent(new CustomEvent('thinkreview-extension-present'));
    window.dispatchEvent(new CustomEvent('thinkreview-extension-present'));
  }
  markExtensionInstalled();
  document.addEventListener('thinkreview-extension-presence', markExtensionInstalled);

  let openExtensionInFlight = false;
  function openExtensionFromPortal() {
    if (openExtensionInFlight || !canMessageExtension()) return;
    openExtensionInFlight = true;
    setTimeout(() => { openExtensionInFlight = false; }, 1000);
    try {
      chrome.runtime.sendMessage({ type: 'OPEN_EXTENSION_PAGE' }, () => {
        void chrome.runtime.lastError;
      });
    } catch (_) {}
  }
  document.addEventListener('thinkreview-open-extension', openExtensionFromPortal);
  window.addEventListener('thinkreview-open-extension', openExtensionFromPortal);

  // Debug toggle: set to false to disable console logs in production
  const DEBUG = false;
  
  // Logger functions - loaded dynamically to avoid module import issues in content scripts
  // Provide fallback functions immediately, then upgrade when logger loads
  // Check if variables already exist to avoid redeclaration errors (though IIFE should prevent this)
  var dbgLog = (...args) => { if (DEBUG) console.log('[ThinkReview Extension]', ...args); };
  var dbgWarn = (...args) => { if (DEBUG) console.warn('[ThinkReview Extension]', ...args); };
  var dbgError = (...args) => { if (DEBUG) console.error('[ThinkReview Extension]', ...args); };

  /** True when this content script can still talk to the extension (false after reload/update). */
  function canMessageExtension() {
    try {
      return typeof chrome !== 'undefined'
        && !!chrome.runtime
        && typeof chrome.runtime.sendMessage === 'function'
        && !!chrome.runtime.id;
    } catch (_) {
      return false;
    }
  }

  function getExtensionResourceUrl(path) {
    if (!canMessageExtension()) return null;
    try {
      return chrome.runtime.getURL(path);
    } catch (_) {
      return null;
    }
  }
  
  // Initialize logger functions with dynamic import
  (async () => {
    try {
      const loggerUrl = getExtensionResourceUrl('utils/logger.js');
      if (!loggerUrl) return;
      const loggerModule = await import(loggerUrl);
      dbgLog = loggerModule.dbgLog;
      dbgWarn = loggerModule.dbgWarn;
      dbgError = loggerModule.dbgError;
    } catch (error) {
      dbgWarn('Failed to load logger module, using console fallback:', error);
    }
  })();
  
  // Origin validation - imported from utils/origin-validator.js
  // Using dynamic import since content scripts can't use static ES6 imports
  let isValidOrigin;
  let originValidatorLoaded = false;
  
  // Load the origin validator utility
  (async () => {
    try {
      const validatorUrl = getExtensionResourceUrl('utils/origin-validator.js');
      if (!validatorUrl) {
        dbgWarn('Extension context unavailable; refresh the portal page after updating ThinkReview.');
        return;
      }
      const module = await import(validatorUrl);
      isValidOrigin = module.isValidOrigin;
      originValidatorLoaded = true;
      initializeContentScript();
    } catch (error) {
      dbgError('Failed to load origin validator utility:', error);
      // Don't initialize if we can't load the shared utility - ensures we always use the single source of truth
      dbgError('Content script initialization aborted due to missing origin validator');
    }
  })();
  
  function initializeContentScript() {
    if (!originValidatorLoaded) return;

    const currentOrigin = window.location.hostname;
    const isAllowedOrigin = isValidOrigin(currentOrigin);
  
    if (!isAllowedOrigin) {
      dbgWarn('Content script loaded on unauthorized domain:', currentOrigin);
      return; // Don't run on wrong domain
    }
  
    dbgLog('Webapp auth content script loaded on:', currentOrigin);

    // Firefox keeps content-script objects in a separate compartment, so the page
    // throws `Permission denied to access property` when it reads a plain `detail`.
    // cloneInto copies the object into the page; Chrome and Edge do not define it.
    /* global cloneInto */
    const dispatchToPage = (eventName, detail) => {
      let pageDetail = detail;
      try {
        if (typeof cloneInto === 'function') pageDetail = cloneInto(detail, window);
      } catch (error) {
        dbgWarn('cloneInto failed, sending detail as-is:', error);
      }
      window.dispatchEvent(new CustomEvent(eventName, { detail: pageDetail }));
    };

    window.addEventListener('thinkreview-request-signin-return', () => {
      const reply = (detail) => dispatchToPage('thinkreview-signin-return-info', detail);
      if (!canMessageExtension()) {
        reply({ available: false });
        return;
      }
      try {
        chrome.runtime.sendMessage({ type: 'GET_SIGNIN_RETURN_TARGET' }, (response) => {
          if (chrome.runtime.lastError || !response || response.available !== true) {
            reply({ available: false });
            return;
          }
          reply({ available: true, label: response.label || 'your review' });
        });
      } catch (error) {
        dbgWarn('Failed to read sign-in return tab:', error);
        reply({ available: false });
      }
    });

    window.addEventListener('thinkreview-return-to-signin-source', () => {
      const reply = (detail) => dispatchToPage('thinkreview-signin-return-result', detail);
      if (!canMessageExtension()) {
        reply({ success: false, error: 'extension-unavailable' });
        return;
      }
      try {
        chrome.runtime.sendMessage({ type: 'RETURN_TO_SIGNIN_SOURCE' }, (response) => {
          if (chrome.runtime.lastError || !response || response.success !== true) {
            reply({
              success: false,
              error: (chrome.runtime.lastError && chrome.runtime.lastError.message) || (response && response.error) || 'return-failed',
            });
            return;
          }
          reply({ success: true, label: response.label || null });
        });
      } catch (error) {
        dbgWarn('Failed to return to sign-in source tab:', error);
        reply({ success: false, error: error.message });
      }
    });
  
    // Onboarding: Bitbucket Cloud needs an optional browser permission before the review
    // button can appear. The portal asks for its state and opens the extension's Allow window.
    const replyBitbucketPermission = (detail) => dispatchToPage('thinkreview-bitbucket-permission-status', detail);
    const sendBitbucketPermissionMessage = (type) => {
      if (!canMessageExtension()) {
        replyBitbucketPermission({ supported: false });
        return;
      }
      try {
        chrome.runtime.sendMessage({ type }, (response) => {
          if (chrome.runtime.lastError || !response || response.success !== true) {
            replyBitbucketPermission({ supported: true, error: true });
            return;
          }
          replyBitbucketPermission({
            supported: true,
            allowed: response.allowed === true,
            opened: response.opened === true,
          });
        });
      } catch (error) {
        dbgWarn('Bitbucket permission message failed:', error);
        replyBitbucketPermission({ supported: false });
      }
    };
    window.addEventListener('thinkreview-check-bitbucket-permission', () => {
      sendBitbucketPermissionMessage('GET_BITBUCKET_PERMISSION');
    });
    window.addEventListener('thinkreview-open-bitbucket-permission', () => {
      sendBitbucketPermissionMessage('OPEN_BITBUCKET_PERMISSION');
    });

    // Setup for a company's own Git server (GitLab self-managed, Azure DevOps Server, GitHub
    // Enterprise Server): same handshake as Bitbucket, with the kind of server and its address
    // sent by the portal. Both are echoed back so the portal can tell its replies apart.
    const readHostPermissionRequest = (event) => {
      try {
        const detail = event && event.detail;
        if (!detail || typeof detail.platform !== 'string' || typeof detail.serverUrl !== 'string') return null;
        return { platform: detail.platform, serverUrl: detail.serverUrl };
      } catch (_) {
        return null;
      }
    };
    const sendHostPermissionMessage = (type, event) => {
      const request = readHostPermissionRequest(event);
      if (!request) return;
      const reply = (detail) => dispatchToPage('thinkreview-host-permission-status', { ...request, ...detail });
      if (!canMessageExtension()) {
        reply({ supported: false });
        return;
      }
      try {
        chrome.runtime.sendMessage({ type, ...request }, (response) => {
          if (chrome.runtime.lastError || !response || response.success !== true) {
            reply({ supported: true, error: true });
            return;
          }
          reply({
            supported: true,
            allowed: response.allowed === true,
            opened: response.opened === true,
          });
        });
      } catch (error) {
        dbgWarn('Server permission message failed:', error);
        reply({ supported: false });
      }
    };
    window.addEventListener('thinkreview-check-host-permission', (event) => {
      sendHostPermissionMessage('GET_HOST_PERMISSION', event);
    });
    window.addEventListener('thinkreview-open-host-permission', (event) => {
      sendHostPermissionMessage('OPEN_HOST_PERMISSION', event);
    });

    // Maximum age for auth data (5 minutes)
    const MAX_AUTH_AGE = 5 * 60 * 1000;
  
    /**
     * Validates user data structure
     */
    function validateUserData(userData) {
      if (!userData) return false;
      if (!userData.email || typeof userData.email !== 'string') return false;
      if (!userData.uid || typeof userData.uid !== 'string') return false;
      return true;
    }
  
    /**
     * Sends auth state to extension background script
     */
    function sendAuthToExtension(userData, timestamp) {
      // SECURITY: Validate data before sending
      if (!validateUserData(userData)) {
        dbgWarn('Invalid user data structure:', userData);
        return;
      }
      
      // SECURITY: Check timestamp freshness
      if (timestamp && (Date.now() - timestamp > MAX_AUTH_AGE)) {
        dbgWarn('Auth data is stale, ignoring');
        return;
      }

      if (!canMessageExtension()) {
        dbgWarn('Extension context unavailable; refresh the portal page to sync sign-in with ThinkReview.');
        return;
      }
      
      try {
        chrome.runtime.sendMessage({
          type: 'webapp-auth-changed',
          userData: userData,
          timestamp: timestamp || Date.now(),
          origin: window.location.origin
        }, (response) => {
          if (chrome.runtime.lastError) {
            dbgWarn('Failed to send auth message:', chrome.runtime.lastError);
          } else if (response && response.success) {
            dbgLog('Auth state synced to extension');
          }
        });
      } catch (error) {
        dbgWarn('Error sending auth message:', error);
      }
    }
  
    // Listen for custom events from webapp (login only)
    window.addEventListener('thinkreview-auth-changed', (event) => {
      dbgLog('Received auth-changed event:', event.detail);
      
      // Only handle login events, ignore logout (event.detail === null)
      if (event.detail !== null) {
        // Login/auth state change
        sendAuthToExtension(event.detail, Date.now());
      }
    });
  
    // Listen for postMessage from webapp (backup method, login only)
    window.addEventListener('message', (event) => {
      // SECURITY: Parse and validate event.origin using the same strict logic as initial domain check
      try {
        const eventOriginUrl = new URL(event.origin);
        const eventHostname = eventOriginUrl.hostname;
        
        // Validate the origin hostname using shared utility
        if (!isValidOrigin(eventHostname)) {
          dbgLog('Rejected postMessage from unauthorized origin:', event.origin);
          return; // Ignore messages from unauthorized origins
        }
        
        // Same-origin: event.origin must match window.location.origin to prevent spoofing
        if (event.origin !== window.location.origin) {
          dbgLog('Rejected postMessage from different origin:', event.origin, 'expected:', window.location.origin);
          return;
        }
      } catch (error) {
        // Invalid origin URL, reject
        dbgWarn('Invalid postMessage origin:', event.origin, error);
        return;
      }
      
      if (event.data && event.data.type === 'thinkreview-auth-state') {
        dbgLog('Received auth state via postMessage:', event.data);
        
        // Only handle login events, ignore logout (event.data.userData === null)
        if (event.data.userData !== null) {
          // Login/auth state change
          sendAuthToExtension(event.data.userData, event.data.timestamp);
        }
      }
    });
  
    dbgLog('Webapp auth listener initialized');
  }
})();

