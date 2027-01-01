// background.js
// Handles patch storage, downloads, and communication with content/popup

// Patch size constants (in bytes)
const FREE_TIER_PATCH_SIZE_LIMIT = 40_000;

// Import services statically since dynamic imports aren't allowed in service workers
import { CloudService } from './services/cloud-service.js';
import { OllamaService } from './services/ollama-service.js';
import { OpenRouterService } from './services/openrouter-service.js';
import { isValidOrigin } from './utils/origin-validator.js';
import { classifySignInReturnUrl, isExtensionPageUrl } from './utils/signin-return.js';
import './vendor/diff.min.js';
import { azureDevOpsFetcher } from './services/azure-devops-fetcher.js';
import { AzureDevOpsAuthError } from './services/azure-devops-api.js';

import { dbgLog, dbgWarn, dbgError } from './utils/logger.js';
import {
  FEEDBACK_PROMPT_LOCAL_INTERACTION_KEY,
  resolveFeedbackPromptInteraction
} from './utils/feedback-prompt-interaction.js';
import { trackUserActionSafe } from './utils/analytics-service.js';
import { getThinkReviewAuthHeaders, EXTENSION_AUTH_TOKEN_KEY, isAuthExpiredError, isCurrentExtensionToken, handleUnauthorizedResponse, AuthExpiredError } from './utils/extension-auth.js';
import { hasOpenRouterHostPermission } from './utils/openrouter-permissions.js';
import { freshUserDataToStore, USAGE_KEYS } from './utils/user-data-freshness.js';
import { assertSelfHostedGatewayReady } from './utils/enterprise-gateway.js';
import { fetchPatchContent } from './services/bitbucket-api.js';
import { createContentScriptRecovery } from './utils/content-script-recovery.js';
import { BITBUCKET_ORIGINS } from './utils/bitbucket-access.js';
import { isServerAllowed, selfHostedTarget } from './utils/self-hosted-access.js';
// Logger module will automatically initialize Honeybadger
// Set uninstall URL to redirect users to feedback page
chrome.runtime.setUninstallURL('https://thinkreview.dev/goodbye.html', () => {
  dbgLog('Uninstall URL set successfully');
});

// OAuth constants
const AUTH_TOKEN_KEY = 'oauth_token';
const AUTH_USER_KEY = 'oauth_user';

function authExpiredPayload(err) {
  return { isAuthExpired: isAuthExpiredError(err) };
}

/**
 * Write user-data refresh fields without clobbering a newer local
 * feedback-prompt dismiss/submit (including the dedicated local key
 * that refresh payloads do not own).
 * @param {Object} toStore
 * @param {Object|null|undefined} remoteInteraction
 * @returns {Promise<Object|null>}
 */
async function applyUserDataStorage(toStore, remoteInteraction) {
  const localState = await chrome.storage.local.get([
    'lastFeedbackPromptInteraction',
    FEEDBACK_PROMPT_LOCAL_INTERACTION_KEY
  ]);
  const merged = resolveFeedbackPromptInteraction(localState, remoteInteraction);
  toStore.lastFeedbackPromptInteraction = merged;
  delete toStore[FEEDBACK_PROMPT_LOCAL_INTERACTION_KEY];
  await chrome.storage.local.set(toStore);
  return merged;
}

// Rate limiter for OPEN_EXTENSION_PAGE — max 3 opens per 60 seconds
const OPEN_PAGE_RATE_LIMIT = { max: 3, windowMs: 60 * 1000 };
const openPageRateLimit = { count: 0, windowStart: 0 };

const OPEN_PAGE_ALLOWED_ORIGINS = [
  'thinkreview.dev',
  'portal.thinkreview.dev',
  'app.thinkreview.dev'
];

/** Portal page for extension sign-up / sign-in (same as popup google-signin). */
const SIGNIN_EXTENSION_PORTAL_URL = 'https://portal.thinkreview.dev/signin-extension';
const SIGNIN_RETURN_STORAGE_KEY = 'signinReturnTabs';
const SIGNIN_RETURN_TTL_MS = 30 * 60 * 1000;
const SIGNIN_RETURN_MAX_ENTRIES = 8;

function signInReturnStorageArea() {
  return chrome.storage.session || chrome.storage.local;
}

function hostnameFromUrl(rawUrl) {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return '';
  }
}

function chromeCallback(invoke) {
  return new Promise((resolve, reject) => {
    invoke((result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(result);
      }
    });
  });
}

async function readSignInReturnMap() {
  const stored = await signInReturnStorageArea().get(SIGNIN_RETURN_STORAGE_KEY);
  const map = stored?.[SIGNIN_RETURN_STORAGE_KEY];
  if (!map || typeof map !== 'object') return {};
  const now = Date.now();
  const fresh = {};
  for (const [portalTabId, entry] of Object.entries(map)) {
    if (!entry || typeof entry !== 'object') continue;
    if (!entry.savedAt || now - entry.savedAt > SIGNIN_RETURN_TTL_MS) continue;
    fresh[portalTabId] = entry;
  }
  return fresh;
}

async function writeSignInReturnMap(map) {
  await signInReturnStorageArea().set({ [SIGNIN_RETURN_STORAGE_KEY]: map });
}

async function rememberSignInReturn(portalTabId, target) {
  const map = await readSignInReturnMap();
  const oldestFirst = Object.entries(map).sort(
    (a, b) => (a[1].savedAt || 0) - (b[1].savedAt || 0)
  );
  while (oldestFirst.length >= SIGNIN_RETURN_MAX_ENTRIES) {
    const [oldId] = oldestFirst.shift();
    delete map[oldId];
  }
  map[String(portalTabId)] = {
    tabId: target.tabId,
    windowId: target.windowId ?? null,
    kind: target.kind,
    label: target.label,
    url: target.kind === 'review' ? target.url : null,
    savedAt: Date.now(),
  };
  await writeSignInReturnMap(map);
}

async function forgetSignInPortalTab(portalTabId) {
  const map = await readSignInReturnMap();
  if (!map[String(portalTabId)]) return;
  delete map[String(portalTabId)];
  await writeSignInReturnMap(map);
}

async function resolveSignInReturnTarget(sender) {
  const senderUrl = sender?.url || sender?.tab?.url || '';
  if (sender?.tab?.id != null && isExtensionPageUrl(senderUrl)) {
    return {
      tabId: sender.tab.id,
      windowId: sender.tab.windowId,
      kind: 'extension',
      label: 'the extension',
    };
  }

  if (sender?.tab?.id != null && senderUrl && !isExtensionPageUrl(senderUrl)) {
    const classified = classifySignInReturnUrl(sender.tab.url || senderUrl, {
      fromContentScript: true,
    });
    if (!classified) return null;
    return {
      tabId: sender.tab.id,
      windowId: sender.tab.windowId,
      ...classified,
    };
  }

  const tabs = await chromeCallback((done) => chrome.tabs.query({ active: true, currentWindow: true }, done));
  const active = tabs?.[0];
  if (!active?.id || !active.url) return null;
  const classified = classifySignInReturnUrl(active.url);
  if (!classified) return null;
  return {
    tabId: active.id,
    windowId: active.windowId,
    ...classified,
  };
}

async function openSignInPortalTab(sender) {
  const returnTarget = await resolveSignInReturnTarget(sender);
  const tab = await chromeCallback((done) => chrome.tabs.create({ url: SIGNIN_EXTENSION_PORTAL_URL }, done));
  if (returnTarget && tab?.id != null) {
    await rememberSignInReturn(tab.id, returnTarget);
  }
  return { success: true, tabId: tab?.id ?? null };
}

async function getSignInReturnInfo(portalTabId) {
  const map = await readSignInReturnMap();
  const entry = map[String(portalTabId)];
  if (!entry?.label) return { available: false };
  return { available: true, label: entry.label };
}

async function focusSignInReturnTab(portalTabId) {
  const map = await readSignInReturnMap();
  const entry = map[String(portalTabId)];
  if (!entry?.tabId) return { success: false, error: 'no-return-tab' };

  let focused = false;
  try {
    await chromeCallback((done) => chrome.tabs.update(entry.tabId, { active: true }, done));
    if (entry.windowId != null) {
      try {
        await chromeCallback((done) => chrome.windows.update(entry.windowId, { focused: true }, done));
      } catch (err) {
        dbgLog('Could not focus sign-in return window:', err);
      }
    }
    focused = true;
  } catch (err) {
    dbgLog('Sign-in return tab is gone:', err);
  }

  if (!focused && entry.kind === 'extension') {
    await chromeCallback((done) => chrome.tabs.create({ url: chrome.runtime.getURL('popup.html') }, done));
    focused = true;
  } else if (!focused && entry.url) {
    const again = classifySignInReturnUrl(entry.url, { fromContentScript: true });
    if (again?.url) {
      await chromeCallback((done) => chrome.tabs.create({ url: again.url }, done));
      focused = true;
    }
  }

  if (!focused) return { success: false, error: 'return-tab-closed' };

  delete map[String(portalTabId)];
  await writeSignInReturnMap(map);
  return { success: true, label: entry.label, closePortalTabId: portalTabId };
}

chrome.tabs.onRemoved.addListener((tabId) => {
  forgetSignInPortalTab(tabId).catch((err) => {
    dbgLog('Sign-in return cleanup failed:', err);
  });
});

// Azure fetcher/API use singleton state, so serialize requests to avoid cross-tab races.
let azureFetchQueue = Promise.resolve();

function runAzureFetchTask(taskFn) {
  const run = azureFetchQueue.then(taskFn);
  azureFetchQueue = run.catch((err) => {
    dbgError('Azure fetch queue task failed:', err);
  });
  return run;
}

function isAllowedOpenPageOrigin(senderOrigin) {
  try {
    const hostname = new URL(senderOrigin).hostname;
    return OPEN_PAGE_ALLOWED_ORIGINS.includes(hostname);
  } catch {
    return false;
  }
}

function checkOpenPageRateLimit() {
  const now = Date.now();
  if (now - openPageRateLimit.windowStart > OPEN_PAGE_RATE_LIMIT.windowMs) {
    openPageRateLimit.count = 0;
    openPageRateLimit.windowStart = now;
  }
  if (openPageRateLimit.count >= OPEN_PAGE_RATE_LIMIT.max) return false;
  openPageRateLimit.count++;
  return true;
}

function getEmailFromStorage(storageResult) {
  try {
    const parsed = JSON.parse(storageResult.user);
    return parsed?.email || null;
  } catch (e) {
    dbgWarn('Failed to parse stored user data:', e);
    return null;
  }
}

// Helper function to fetch user info from Google
async function fetchUserInfo(token) {
  try {
    const userInfoResponse = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    
    if (!userInfoResponse.ok) {
      throw new Error('Failed to fetch user info');
    }
    
    return await userInfoResponse.json();
  } catch (error) {
    dbgWarn('Error fetching user info:', error);
    throw error;
  }
}

/**
 * Handles Google Sign-In flow
 * @returns {Promise<Object>} User data from Google Sign-In
 */
async function handleGoogleSignIn() {
  try {
    // Request an OAuth token from the Chrome Identity API
    const token = await new Promise((resolve, reject) => {
      chrome.identity.getAuthToken({ interactive: true }, (token) => {
        if (chrome.runtime.lastError) {
          reject(chrome.runtime.lastError);
        } else {
          resolve(token);
        }
      });
    });
    
    if (!token) {
      throw new Error('Failed to get auth token');
    }
    
    // Use the token to get user info from Google
    const response = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${token}` }
    });
    
    if (!response.ok) {
      throw new Error(`Failed to get user info: ${response.status}`);
    }
    
    const userData = await response.json();
    
    // Sync user data with our backend using CloudService
    const syncedUser = await CloudService.syncUserData(userData);
    
    // Notify any listeners that sign-in is complete
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]) {
        // Send message to content script
        chrome.tabs.sendMessage(tabs[0].id, { type: 'GOOGLE_SIGNIN_COMPLETE', user: syncedUser });
        
        // Also execute a script to post a message to the window for the event listener in content.js
        chrome.scripting.executeScript({
          target: { tabId: tabs[0].id },
          func: (userData) => {
            window.postMessage({ type: 'GOOGLE_SIGNIN_COMPLETE', user: userData }, '*');
          },
          args: [syncedUser]
        }).catch(err => dbgWarn('Failed to execute script:', err));
      }
    });
    
    return syncedUser;
  } catch (error) {
    dbgError('Google Sign-In error:', error);
    throw error;
  }
}

/**
 * Track Ollama review in Firebase
 * @param {string} patchContent - The patch content
 * @param {string} mrId - Merge request ID
 * @param {string} mrUrl - Merge request URL
 * @param {Object} reviewData - The review data from Ollama
 * @param {string} model - The Ollama model used
 */
async function trackOllamaReview(patchContent, mrId, mrUrl, reviewData, model) {
  try {
    // Get user email from storage
    const storageData = await new Promise((resolve) => {
      chrome.storage.local.get(['userData', 'user'], (result) => {
        resolve(result);
      });
    });
    
    let email = null;
    
    // Extract email from userData or user
    if (storageData.userData && storageData.userData.email) {
      email = storageData.userData.email;
    } else if (storageData.user) {
      try {
        const parsedUser = JSON.parse(storageData.user);
        if (parsedUser && parsedUser.email) {
          email = parsedUser.email;
        }
      } catch (e) {
        dbgWarn('Failed to parse user data for Ollama tracking:', e);
      }
    }
    
    if (!email) {
      dbgWarn('No email found for Ollama review tracking');
      return;
    }
    
    // Log only that tracking occurred, not the email address
    dbgLog('Tracking Ollama review');
    
    // Extract review object from response
    const review = reviewData.review || reviewData;
    
    // Calculate patch size
    const originalPatchSize = patchContent.length;
    const wasTruncated = originalPatchSize > FREE_TIER_PATCH_SIZE_LIMIT;
    const truncatedPatchSize = wasTruncated ? FREE_TIER_PATCH_SIZE_LIMIT : originalPatchSize;
    
    const patchSize = {
      original: originalPatchSize,
      truncated: truncatedPatchSize,
      wasTruncated: wasTruncated
    };
    
    // Generate checksum (simple MD5-like hash using crypto.subtle)
    const encoder = new TextEncoder();
    const data = encoder.encode(`${patchContent}:${mrId}`);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const patchChecksum = hashArray.map(b => b.toString(16).padStart(2, '0')).join('').substring(0, 32);
    
    // Extract metrics from review
    const metrics = review.metrics || null;
    
    // Calculate review counts
    const reviewCounts = {
      suggestions: Array.isArray(review.suggestions) ? review.suggestions.length : 0,
      securityIssues: Array.isArray(review.securityIssues) ? review.securityIssues.length : 0,
      bestPractices: Array.isArray(review.bestPractices) ? review.bestPractices.length : 0,
      suggestedQuestions: Array.isArray(review.suggestedQuestions) ? review.suggestedQuestions.length : 0
    };
    
    // Send tracking request to Firebase
    const TRACK_OLLAMA_REVIEW_URL = 'https://us-central1-thinkgpt.cloudfunctions.net/trackOllamaReviewThinkReview';
    
    const authHeaders = await getThinkReviewAuthHeaders();
    const response = await fetch(TRACK_OLLAMA_REVIEW_URL, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        email,
        mrId,
        mrUrl,
        review,
        metrics,
        reviewCounts,
        patchSize,
        patchChecksum,
        model
      })
    });
    
    if (!response.ok) {
      if (response.status === 401) {
        await handleUnauthorizedResponse();
        throw new AuthExpiredError();
      }
      const errorData = await response.json().catch(() => ({}));
      throw new Error(`Failed to track Ollama review: ${response.status} - ${errorData.message || 'Unknown error'}`);
    }
    
    const result = await response.json();
    dbgLog('Ollama review tracked successfully:', result);
  } catch (error) {
    dbgError('Error tracking Ollama review:', error);
    throw error;
  }
}

// Listen for extension icon clicks to open full page
chrome.action.onClicked.addListener((tab) => {
  dbgLog('Extension icon clicked, opening full page');
  chrome.tabs.create({ url: chrome.runtime.getURL('popup.html') });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  
  // Handle OAuth code exchange
  if (message.type === 'exchangeCode') {
    handleExchangeCode(message, sendResponse);
    return true; // Async response
  }
  
  // Handle get user request
  if (message.type === 'getUser') {
    handleGetUser(sendResponse);
    return true; // Async response
  }
  
  // Handle logout
  if (message.type === 'logout') {
    handleLogout(sendResponse);
    return true; // Async response
  }
  
  // Handle webapp auth state changes (from content script)
  if (message.type === 'webapp-auth-changed') {
    handleWebappAuthChanged(message, sender, sendResponse);
    return true; // Async response
  }
  
  if (message.type === 'GET_AI_RESPONSE') {
    const { patchContent, conversationHistory, mrId, mrUrl, language } = message;
    (async () => {
      try {
        // Get AI provider setting
        const settings = await chrome.storage.local.get(['aiProvider', 'ollamaConfig', 'openrouterConfig']);
        let provider = settings.aiProvider || 'cloud';
        
        dbgLog('Using AI provider for conversation:', provider);
        
        // Route to appropriate service based on provider
        if (provider === 'ollama') {
          // Use Ollama for conversational response
          try {
            const config = settings.ollamaConfig || { url: 'http://localhost:11434', model: 'gemma4' };
            
            dbgLog('Getting conversational response from Ollama:', config);
            
            const data = await OllamaService.getConversationalResponse(
              patchContent, 
              conversationHistory, 
              language || 'English',
              mrId, 
              mrUrl
            );
            
            dbgLog('Ollama conversational response completed successfully');
            sendResponse({ success: true, data: data, provider: 'ollama' });
            return;
          } catch (ollamaError) {
            dbgWarn('Ollama conversational response failed:', ollamaError.message);
            
            // Provide a helpful error message
            sendResponse({ 
              success: false, 
              error: ollamaError.message,
              provider: 'ollama',
              suggestion: 'Check if Ollama is running and configured correctly in extension settings.'
            });
            return;
          }
        }

        if (provider === 'openrouter') {
          if (!(await hasOpenRouterHostPermission())) {
            sendResponse({
              success: false,
              error: 'OpenRouter host permission not granted.',
              provider: 'openrouter',
              suggestion: 'Open the extension popup, select OpenRouter, and click Allow OpenRouter.'
            });
            return;
          }
          try {
            const data = await OpenRouterService.getConversationalResponse(
              patchContent,
              conversationHistory,
              language || 'English',
              mrId,
              mrUrl
            );

            dbgLog('OpenRouter conversational response completed successfully');
            sendResponse({ success: true, data: data, provider: 'openrouter' });
            return;
          } catch (openRouterError) {
            dbgWarn('OpenRouter conversational response failed:', openRouterError.message);
            sendResponse({
              success: false,
              error: openRouterError.message,
              provider: 'openrouter',
              suggestion: 'Check your OpenRouter API key and selected model in extension settings.'
            });
            return;
          }
        }

        const latestSettings = await chrome.storage.local.get(['aiProvider']);
        provider = latestSettings.aiProvider || provider || 'cloud';

        const selfHostedGate = await assertSelfHostedGatewayReady(provider);
        if (!selfHostedGate.ok) {
          sendResponse({ success: false, ...selfHostedGate });
          return;
        }
        
        // ThinkReview Cloud or self-hosted gateway (via CloudService routing)
        const data = await CloudService.getConversationalResponse(patchContent, conversationHistory, mrId, mrUrl, language || 'English');
        // Log only metadata, not the actual response content
        dbgLog('Conversational response received:', {
          status: data?.status,
          hasResponse: !!data?.response,
          responseLength: data?.response?.length || 0
        });
        
        sendResponse({ 
          success: true, 
          data: data, 
          provider: provider === 'self-hosted' ? 'self-hosted' : 'cloud'
        });
      } catch (err) {
        // Log error details for debugging
        // if (err.isRateLimit) {
        //   console.warn('Rate limit reached for conversational review:', {
        //     message: err.rateLimitMessage,
        //     retryAfter: err.retryAfter,
        //     minutes: Math.ceil((err.retryAfter || 900) / 60)
        //   });
        // } else {
        //   console.warn('Conversational review fetch error:', err.message);
        // }
        
        // Pass rate limit error properties if available
        const errorResponse = {
          success: false,
          error: err.message,
          isRateLimit: err.isRateLimit || false,
          isLimitExceeded: err.isLimitExceeded || false,
          dailyLimit: err.dailyLimit,
          currentCount: err.currentCount,
          purchasedReviewCredits: err.purchasedReviewCredits,
          limitDetails: err.limitDetails || null,
          rateLimitMessage: err.rateLimitMessage || null,
          retryAfter: err.retryAfter || null,
          ...authExpiredPayload(err),
        };
        
        sendResponse(errorResponse);
      }
    })();
    return true; // Keep channel open for async response
  } 
  
  // Handle code review request from content script to avoid CSP issues
  if (message.type === 'REVIEW_PATCH_CODE') {
    const { patchContent, mrId, mrUrl, language, platform, forceRegenerate, reviewFormat, startedAt } = message;
    
    (async () => {
      // Get AI provider setting (declare outside try block so it's accessible in catch)
      let settings = { aiProvider: 'cloud', ollamaConfig: null, openrouterConfig: null };
      let provider = 'cloud';
      
      try {
        settings = await chrome.storage.local.get(['aiProvider', 'ollamaConfig', 'openrouterConfig']);
        provider = settings.aiProvider || 'cloud';
        
        dbgLog('Using AI provider:', provider);
        
        // Route to appropriate service based on provider
        if (provider === 'ollama') {
          // Use Ollama for local code review
          try {
            const config = settings.ollamaConfig || { url: 'http://localhost:11434', model: 'gemma4' };
            
            dbgLog('Reviewing with Ollama:', config);
            
            const data = await OllamaService.reviewPatchCode(patchContent, language, mrId, mrUrl);
            
            dbgLog('Ollama review completed successfully');
            
            // Track the review in Firebase (fire-and-forget)
            trackOllamaReview(patchContent, mrId, mrUrl, data, config.model).catch(err => {
              dbgWarn('Failed to track Ollama review in Firebase:', err.message);
            });
            
            sendResponse({ success: true, data, provider: 'ollama' });
            return;
          } catch (ollamaError) {
            dbgWarn('Ollama review failed:', ollamaError.message);
            
            // Provide a helpful error message
            sendResponse({ 
              success: false, 
              error: ollamaError.message,
              provider: 'ollama',
              suggestion: 'Check if Ollama is running and configured correctly in extension settings.'
            });
            return;
          }
        }

        if (provider === 'openrouter') {
          if (!(await hasOpenRouterHostPermission())) {
            sendResponse({
              success: false,
              error: 'OpenRouter host permission not granted.',
              provider: 'openrouter',
              suggestion: 'Open the extension popup, select OpenRouter, and click Allow OpenRouter.'
            });
            return;
          }
          try {
            const data = await OpenRouterService.reviewPatchCode(patchContent, language, mrId, mrUrl);

            dbgLog('OpenRouter review completed successfully');
            sendResponse({ success: true, data, provider: 'openrouter' });
            return;
          } catch (openRouterError) {
            dbgWarn('OpenRouter review failed:', openRouterError.message);

            sendResponse({
              success: false,
              error: openRouterError.message,
              provider: 'openrouter',
              suggestion: 'Check your OpenRouter API key and selected model in extension settings.'
            });
            return;
          }
        }

        const latestSettings = await chrome.storage.local.get(['aiProvider']);
        provider = latestSettings.aiProvider || provider || 'cloud';

        const selfHostedGate = await assertSelfHostedGatewayReady(provider);
        if (!selfHostedGate.ok) {
          sendResponse({ success: false, ...selfHostedGate });
          return;
        }
        
        // ThinkReview Cloud or self-hosted gateway (via CloudService routing)
        // Validate patchContent before sending
        if (!patchContent || patchContent.trim().length === 0) {
          throw new Error('There are no code changes yet in this merge request. If you think this is a bug, please report it here: https://thinkreview.dev/bug-report');
        }

        // Use CloudService to review the patch code
        const data = await CloudService.reviewPatchCode(patchContent, language, mrId, mrUrl, forceRegenerate, platform, reviewFormat, startedAt);
        
        // Track the review if mrId is provided
        if (mrId) {
          // Review tracking is now handled automatically by the cloud function reviewPatchCode_1_1
          dbgLog('Review completed for MR:', mrId);
        }

        // Refresh ThinkReviewGetUserData (enabledReviewAgents, counts) without blocking the review response
        (async () => {
          try {
            const storageResult = await chrome.storage.local.get(['userData', 'user']);
            let email = storageResult.userData?.email || null;
            if (!email && storageResult.user) {
              try {
                const parsed = JSON.parse(storageResult.user);
                if (parsed?.email) email = parsed.email;
              } catch {
                /* ignore */
              }
            }
            const userData = await CloudService.refreshUserData();
            // An answer older than what is stored must not move the usage counts back.
            const toStore = freshUserDataToStore(userData, await chrome.storage.local.get(USAGE_KEYS));
            if (email) {
              const subscriptionData = await CloudService.getUserSubscriptionData(email);
              if (subscriptionData) toStore.userSubscriptionData = subscriptionData;
            }
            await applyUserDataStorage(toStore, userData.lastFeedbackPromptInteraction);
            dbgLog('Post-review user data refresh stored');
          } catch (refreshErr) {
            dbgWarn('Post-review user data refresh failed:', refreshErr?.message || refreshErr);
          }
        })();
        
        sendResponse({
          success: true,
          data,
          provider: provider === 'self-hosted' ? 'self-hosted' : 'cloud',
        });
      } catch (err) {
        // Hitting the review limit is expected and the panel explains it; keep it out of Honeybadger.
        if (err?.isLimitExceeded) {
          dbgLog('Review fetch stopped: review limit exceeded');
        } else {
          dbgWarn('Review fetch error:', err);
        }
        sendResponse({
          success: false, 
          error: err.message,
          isTransientTimeout: err.isTransientTimeout === true,
          isLimitExceeded: err.isLimitExceeded || false,
          isPatchTooLarge: err.isPatchTooLarge || false,
          patchSize: err.patchSize,
          maxPatchSize: err.maxPatchSize,
          dailyLimit: err.dailyLimit,
          currentCount: err.currentCount,
          purchasedReviewCredits: err.purchasedReviewCredits,
          limitDetails: err.limitDetails || null,
          provider: settings.aiProvider || 'cloud',
          ...authExpiredPayload(err),
        });
      }
    })();
    return true; // Keep channel open
  }

  // Portal Integrations for the signed-in user, used to pre-check URL reviews.
  // Any failure answers success:false so the caller falls back to the server.
  if (message.type === 'GET_PORTAL_INTEGRATIONS') {
    (async () => {
      try {
        const stored = await chrome.storage.local.get(['userData', 'user']);
        const email = stored.userData?.email || getEmailFromStorage(stored);
        if (!email) {
          sendResponse({ success: false, error: 'Not logged in' });
          return;
        }
        const headers = await getThinkReviewAuthHeaders();
        const response = await fetch('https://us-central1-thinkgpt.cloudfunctions.net/listPATIntegrationsThinkReview', {
          method: 'POST',
          headers,
          body: JSON.stringify({ email }),
        });
        if (!response.ok) {
          sendResponse({ success: false, error: `HTTP ${response.status}` });
          return;
        }
        const data = await response.json();
        if (!data || data.status !== 'success' || !data.integrations) {
          sendResponse({ success: false, error: 'Invalid integrations response' });
          return;
        }
        sendResponse({ success: true, integrations: data.integrations });
      } catch (error) {
        dbgWarn('GET_PORTAL_INTEGRATIONS failed:', error);
        sendResponse({ success: false, error: error?.message || String(error) });
      }
    })();
    return true;
  }

  if (message.type === 'REVIEW_URL_CODE') {
    const { mrUrl, mrId, language, forceRegenerate, reviewFormat, runAgents, reviewSource } = message;

    (async () => {
      try {
        const settings = await chrome.storage.local.get(['aiProvider']);
        const provider = settings.aiProvider || 'cloud';
        if (provider !== 'cloud') {
          sendResponse({
            success: false,
            error: 'URL review is only available with ThinkReview Cloud.',
            provider,
          });
          return;
        }
        if (!mrUrl || typeof mrUrl !== 'string') {
          sendResponse({ success: false, error: 'Missing pull request URL', provider: 'cloud' });
          return;
        }

        const data = await CloudService.reviewUrlCode({
          mrUrl,
          language,
          mrId,
          forceRegenerate,
          reviewFormat,
          runAgents: runAgents !== false,
          reviewSource: reviewSource || 'extension',
        });

        (async () => {
          try {
            const storageResult = await chrome.storage.local.get(['userData', 'user']);
            let email = storageResult.userData?.email || null;
            if (!email && storageResult.user) {
              try {
                const parsed = JSON.parse(storageResult.user);
                if (parsed?.email) email = parsed.email;
              } catch {
                /* ignore */
              }
            }
            const userData = await CloudService.refreshUserData();
            // An answer older than what is stored must not move the usage counts back.
            const toStore = freshUserDataToStore(userData, await chrome.storage.local.get(USAGE_KEYS));
            if (email) {
              const subscriptionData = await CloudService.getUserSubscriptionData(email);
              if (subscriptionData) toStore.userSubscriptionData = subscriptionData;
            }
            await chrome.storage.local.set(toStore);
            dbgLog('Post-URL-review user data refresh stored');
          } catch (refreshErr) {
            dbgWarn('Post-URL-review user data refresh failed:', refreshErr?.message || refreshErr);
          }
        })();

        sendResponse({ success: true, data, provider: 'cloud' });
      } catch (err) {
        dbgWarn('URL review fetch error:', err);
        sendResponse({
          success: false,
          error: err.message,
          isTransientTimeout: err.isTransientTimeout === true,
          isLimitExceeded: err.isLimitExceeded || false,
          isPatchTooLarge: err.isPatchTooLarge || false,
          isGitToolsUnavailable: err.isGitToolsUnavailable === true,
          patchSize: err.patchSize,
          maxPatchSize: err.maxPatchSize,
          dailyLimit: err.dailyLimit,
          currentCount: err.currentCount,
          purchasedReviewCredits: err.purchasedReviewCredits,
          limitDetails: err.limitDetails || null,
          provider: 'cloud',
          ...authExpiredPayload(err),
        });
      }
    })();
    return true;
  }

  if (message.type === 'POLL_REVIEW_URL_CODE') {
    const { mrUrl, reviewFormat, startedAt } = message;
    (async () => {
      try {
        const settings = await chrome.storage.local.get(['aiProvider']);
        const provider = settings.aiProvider || 'cloud';
        if (provider !== 'cloud') {
          sendResponse({ success: true, pending: true, provider });
          return;
        }
        if (!mrUrl || typeof mrUrl !== 'string') {
          sendResponse({ success: true, pending: true, provider: 'cloud' });
          return;
        }
        const data = await CloudService.pollReviewUrlStatus({
          mrUrl,
          reviewFormat,
          startedAt,
        });
        if (data?.status === 'success' && data.review) {
          sendResponse({ success: true, data, provider: 'cloud' });
          return;
        }
        sendResponse({ success: true, pending: true, provider: 'cloud' });
      } catch (err) {
        sendResponse({
          success: false,
          error: err.message,
          isTransientTimeout: err.isTransientTimeout === true,
          isGitToolsUnavailable: err.isGitToolsUnavailable === true,
          ...authExpiredPayload(err),
        });
      }
    })();
    return true;
  }

  if (message.type === 'POLL_REVIEW_PATCH_CODE') {
    const { patchContent, mrId, reviewFormat, startedAt } = message;
    (async () => {
      try {
        const settings = await chrome.storage.local.get(['aiProvider']);
        const provider = settings.aiProvider || 'cloud';
        if (provider !== 'cloud') {
          sendResponse({ success: true, pending: true, provider });
          return;
        }
        if (!patchContent) {
          sendResponse({ success: true, pending: true, provider: 'cloud' });
          return;
        }
        const data = await CloudService.pollReviewPatchStatus({
          patchContent,
          mrId,
          reviewFormat,
          startedAt,
        });
        if (data?.status === 'success' && data.review) {
          sendResponse({ success: true, data, provider: 'cloud' });
          return;
        }
        sendResponse({ success: true, pending: true, provider: 'cloud' });
      } catch (err) {
        sendResponse({
          success: false,
          error: err.message,
          isTransientTimeout: err.isTransientTimeout === true,
          ...authExpiredPayload(err),
        });
      }
    })();
    return true;
  }

  if (message.type === 'FETCH_AGENT_REVIEWS_FOR_PATCH') {
    const { patchContent, mrId, mrUrl } = message;
    (async () => {
      try {
        const storageResult = await chrome.storage.local.get(['userData', 'user']);
        let email = storageResult.userData?.email || null;
        if (!email && storageResult.user) {
          try {
            const parsed = JSON.parse(storageResult.user);
            if (parsed?.email) email = parsed.email;
          } catch {
            /* ignore */
          }
        }
        if (!email) {
          sendResponse({ success: false, error: 'Not logged in' });
          return;
        }
        const hasPatch = typeof patchContent === 'string' && patchContent.length > 0;
        const hasMrUrl = typeof mrUrl === 'string' && mrUrl.trim().length > 0;
        if (!hasPatch && !hasMrUrl) {
          sendResponse({ success: false, error: 'Missing patch content or mrUrl' });
          return;
        }
        const payload = await CloudService.fetchAgentReviewsForPatch(
          email,
          hasPatch ? patchContent : '',
          mrId,
          hasMrUrl ? mrUrl : null
        );
        sendResponse({ success: true, data: payload });
      } catch (err) {
        dbgWarn('FETCH_AGENT_REVIEWS_FOR_PATCH error:', err);
        sendResponse({ success: false, error: err?.message || String(err), ...authExpiredPayload(err) });
      }
    })();
    return true;
  }

  // Handle request to fetch Azure DevOps PR patch in background
  if (message.type === 'FETCH_AZURE_DEVOPS_PATCH') {
    const { prInfo, azureToken } = message;
    const DUMMY_AZURE_DEVOPS_TOKEN = 'thinkreview-azure-no-token-placeholder';
    (async () => {
      try {
        if (!prInfo || !prInfo.prId) {
          throw new Error('Invalid Azure DevOps pull request information');
        }
        if (!azureToken || typeof azureToken !== 'string' || azureToken === DUMMY_AZURE_DEVOPS_TOKEN) {
          sendResponse({
            success: false,
            isAuthError: true,
            error: 'Azure DevOps Personal Access Token is required',
            detailMessage: 'Please configure your Personal Access Token in the extension popup to use Azure DevOps.'
          });
          return;
        }

        const result = await runAzureFetchTask(async () => {
          await azureDevOpsFetcher.init(prInfo, azureToken);
          const changes = await azureDevOpsFetcher.fetchCodeChanges();
          const content = azureDevOpsFetcher.toPatchString(changes);
          return {
            content,
            fileCount: changes?.files?.length || 0,
            totalLines: changes?.totalLines || 0
          };
        });

        sendResponse({ success: true, ...result });
      } catch (error) {
        if (error instanceof AzureDevOpsAuthError) {
          sendResponse({
            success: false,
            isAuthError: true,
            error: error.message,
            detailMessage: error.details?.userMessage || error.details?.rawMessage || error.message
          });
          return;
        }

        dbgWarn('Error fetching Azure DevOps patch in background:', error);
        sendResponse({ success: false, error: error?.message || String(error) });
      }
    })();
    return true; // Keep channel open
  }

  // Handle request to fetch GitHub diff (to avoid CORS)
  if (message.type === 'FETCH_GITHUB_DIFF') {
    const { url } = message;
    (async () => {
      try {
        dbgLog('Fetching GitHub diff from:', url);
        const response = await fetch(url);
        if (!response.ok) {
          throw new Error(`Failed to fetch GitHub diff: ${response.status} ${response.statusText}`);
        }
        const diffContent = await response.text();
        dbgLog('Successfully fetched GitHub diff, length:', diffContent.length);
        sendResponse({ success: true, content: diffContent });
      } catch (error) {
        dbgWarn('Error fetching GitHub diff:', error);
        sendResponse({ success: false, error: error.message });
      }
    })();
    return true; // Keep channel open
  }

  // Handle request to fetch extension resource as text (avoids page CSP blocking fetch to chrome-extension://)
  if (message.type === 'GET_EXTENSION_RESOURCE') {
    const { path } = message;
    (async () => {
      try {
        if (!path || typeof path !== 'string') {
          sendResponse({ success: false, error: 'Invalid path' });
          return;
        }
        const url = chrome.runtime.getURL(path);
        const response = await fetch(url);
        if (!response.ok) {
          sendResponse({ success: false, error: `Failed to load: ${response.status}` });
          return;
        }
        const text = await response.text();
        sendResponse({ success: true, content: text });
      } catch (error) {
        dbgWarn('Error fetching extension resource:', error);
        sendResponse({ success: false, error: error.message });
      }
    })();
    return true;
  }

  // Return list of available Ollama models for the metadata bar dropdown
  if (message.type === 'GET_OLLAMA_MODELS') {
    (async () => {
      try {
        const { ollamaConfig } = await chrome.storage.local.get(['ollamaConfig']);
        const url = ollamaConfig?.url || 'http://localhost:11434';
        const result = await OllamaService.getAvailableModels(url);
        if (result.error) {
          sendResponse({ models: [], error: result.error });
          return;
        }
        sendResponse({ models: result.models || [] });
      } catch (error) {
        dbgWarn('GET_OLLAMA_MODELS error:', error);
        sendResponse({ models: [], error: error?.message || String(error) });
      }
    })();
    return true;
  }

  // Bitbucket patch/diff fetch (avoids page CSP blocking connect-src). Logic in services/bitbucket-api.js.
  if (message.type === 'FETCH_BITBUCKET_PATCH') {
    const { url } = message;
    (async () => {
      // Use Data Center credentials when the URL points to a self-hosted REST API endpoint
      const isDataCenter = typeof url === 'string' && url.includes('/rest/api/1.0/');
      let token, email;
      if (isDataCenter) {
        const creds = await chrome.storage.local.get(['bitbucketDataCenterToken']);
        token = creds.bitbucketDataCenterToken;
        email = null; // Bearer auth — no username needed
      } else {
        const creds = await chrome.storage.local.get(['bitbucketToken', 'bitbucketEmail']);
        token = creds.bitbucketToken;
        email = creds.bitbucketEmail;
      }
      const result = await fetchPatchContent(url, { token, email });
      sendResponse(result);
    })();
    return true; // Keep channel open
  }

  // Handle request to open extension page in a new tab
  if (message.type === 'OPEN_EXTENSION_PAGE') {
    if (!sender.origin || !isAllowedOpenPageOrigin(sender.origin)) {
      dbgWarn('OPEN_EXTENSION_PAGE rejected: unauthorized origin', sender.origin);
      sendResponse({ success: false, error: 'Unauthorized origin' });
      return true;
    }

    if (!checkOpenPageRateLimit()) {
      dbgWarn('OPEN_EXTENSION_PAGE rejected: rate limit exceeded');
      sendResponse({ success: false, error: 'Rate limit exceeded' });
      return true;
    }

    dbgLog('Opening extension page in new tab with auto sign-in');
    const extensionUrl = chrome.runtime.getURL('popup.html') + '?autoSignIn=true';
    chrome.tabs.create({ url: extensionUrl }, (tab) => {
      if (chrome.runtime.lastError) {
        dbgWarn('Error opening extension page:', chrome.runtime.lastError);
        sendResponse({ success: false, error: chrome.runtime.lastError.message });
      } else {
        dbgLog('Extension page opened successfully in tab:', tab.id);
        sendResponse({ success: true, tabId: tab.id });
      }
    });
    
    return true; // Keep message channel open for async response
  }

  // Portal onboarding: whether ThinkReview may run on bitbucket.org (optional host permission).
  if (message.type === 'GET_BITBUCKET_PERMISSION') {
    if (!isAllowedOpenPageOrigin(sender.origin || sender.url)) {
      sendResponse({ success: false, error: 'Unauthorized origin' });
      return true;
    }
    chrome.permissions.contains({ origins: BITBUCKET_ORIGINS })
      .then((allowed) => sendResponse({ success: true, allowed }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  // Portal onboarding: open the small window whose Allow button shows the browser's permission prompt.
  // The portal cannot show that prompt itself; it needs a click inside an extension page.
  if (message.type === 'OPEN_BITBUCKET_PERMISSION') {
    if (!isAllowedOpenPageOrigin(sender.origin || sender.url)) {
      sendResponse({ success: false, error: 'Unauthorized origin' });
      return true;
    }
    (async () => {
      try {
        if (await chrome.permissions.contains({ origins: BITBUCKET_ORIGINS })) {
          sendResponse({ success: true, allowed: true, opened: false });
          return;
        }
        if (!checkOpenPageRateLimit()) {
          sendResponse({ success: false, error: 'Rate limit exceeded' });
          return;
        }
        await chrome.windows.create({
          url: chrome.runtime.getURL('bitbucket-permission.html'),
          type: 'popup',
          width: 440,
          height: 400,
          focused: true,
        });
        sendResponse({ success: true, allowed: false, opened: true });
      } catch (error) {
        dbgWarn('Could not open the Bitbucket permission window:', error);
        sendResponse({ success: false, error: error.message });
      }
    })();
    return true;
  }

  // Portal setup: whether ThinkReview may run on a company's own Git server, and the small
  // window whose Allow button shows the browser's permission prompt for it. The server is
  // named by the portal and checked here; the user still confirms it in that window.
  if (message.type === 'GET_HOST_PERMISSION' || message.type === 'OPEN_HOST_PERMISSION') {
    if (!isAllowedOpenPageOrigin(sender.origin || sender.url)) {
      sendResponse({ success: false, error: 'Unauthorized origin' });
      return true;
    }
    const target = selfHostedTarget(message.platform, message.serverUrl);
    if (!target) {
      sendResponse({ success: false, error: 'Invalid server' });
      return true;
    }
    (async () => {
      try {
        if (await isServerAllowed(target)) {
          sendResponse({ success: true, allowed: true, opened: false });
          return;
        }
        if (message.type === 'GET_HOST_PERMISSION') {
          sendResponse({ success: true, allowed: false, opened: false });
          return;
        }
        if (!checkOpenPageRateLimit()) {
          sendResponse({ success: false, error: 'Rate limit exceeded' });
          return;
        }
        const query = new URLSearchParams({ platform: target.platform, server: target.origin });
        await chrome.windows.create({
          url: `${chrome.runtime.getURL('host-permission.html')}?${query}`,
          type: 'popup',
          width: 440,
          height: 420,
          focused: true,
        });
        sendResponse({ success: true, allowed: false, opened: true });
      } catch (error) {
        dbgWarn('Could not check or open the server permission window:', error);
        sendResponse({ success: false, error: error.message });
      }
    })();
    return true;
  }

  // Open portal sign-in in a new tab (integrated panel + anywhere in extension; fixed URL only).
  if (message.type === 'OPEN_SIGNIN_PORTAL') {
    if (!checkOpenPageRateLimit()) {
      dbgWarn('OPEN_SIGNIN_PORTAL rejected: rate limit exceeded');
      sendResponse({ success: false, error: 'Rate limit exceeded' });
      return true;
    }
    dbgLog('Opening portal sign-in extension page in new tab');
    (async () => {
      try {
        sendResponse(await openSignInPortalTab(sender));
      } catch (error) {
        dbgWarn('Error opening portal sign-in:', error);
        sendResponse({ success: false, error: error.message });
      }
    })();
    return true;
  }

  // Portal sign-in dialog asks which tab opened it, then focuses that tab.
  if (message.type === 'GET_SIGNIN_RETURN_TARGET' || message.type === 'RETURN_TO_SIGNIN_SOURCE') {
    const senderHost = hostnameFromUrl(sender?.url || '');
    if (!sender?.tab?.id || !isValidOrigin(senderHost)) {
      sendResponse({ success: false, available: false, error: 'Unauthorized origin' });
      return true;
    }
    const portalTabId = sender.tab.id;
    (async () => {
      try {
        if (message.type === 'GET_SIGNIN_RETURN_TARGET') {
          sendResponse(await getSignInReturnInfo(portalTabId));
          return;
        }
        const result = await focusSignInReturnTab(portalTabId);
        const closePortalTabId = result.closePortalTabId;
        sendResponse({ success: result.success, label: result.label, error: result.error });
        if (closePortalTabId != null) {
          chrome.tabs.remove(closePortalTabId, () => {
            if (chrome.runtime.lastError) {
              dbgLog('Could not close portal sign-in tab:', chrome.runtime.lastError.message);
            }
          });
        }
      } catch (error) {
        dbgWarn('Sign-in return failed:', error);
        sendResponse({ success: false, available: false, error: error.message });
      }
    })();
    return true;
  }

  if (message.type === 'TRIGGER_GOOGLE_SIGNIN') {
    // Handle Google Sign-In request from content script (deprecated, keeping for backward compatibility)
    handleGoogleSignIn()
      .then(userData => {
        // Store user data in chrome.storage.local
        chrome.storage.local.set({ userData }, () => {
          dbgLog('User data stored successfully');
          
          // Reload the active tab to refresh the content
          chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (tabs[0]) {
              chrome.tabs.reload(tabs[0].id);
            }
          });
          
          sendResponse({ success: true, userData });
        });
      })
      .catch(error => {
        // console.error('Google Sign-In failed:', error);
        sendResponse({ success: false, error: error.message });
      });
    return true; // Keep the message channel open for async response
  }
  
  // Handle request to get user data with subscription info
  if (message.type === 'GET_USER_DATA_WITH_SUBSCRIPTION') {
    dbgLog('Getting user data with subscription');
    chrome.storage.local.get(['userData', 'user'], async (storageResult) => {
      let email = null;
      if (storageResult.userData?.email) email = storageResult.userData.email;
      else if (storageResult.user) {
        const storedEmail = getEmailFromStorage(storageResult);
        if (storedEmail) email = storedEmail;
      }
      try {
        const [userData, subscriptionData] = await Promise.all([
          CloudService.getUserDataWithSubscription(),
          email ? CloudService.getUserSubscriptionData(email) : Promise.resolve(null)
        ]);
        // Log only metadata, not full user data which may contain email
        dbgLog('User data retrieved:', {
          hasEmail: !!userData?.email,
          todayReviewCount: userData?.todayReviewCount,
          hasSubscription: !!userData?.subscription
        });
        dbgLog('Today review count:', userData.todayReviewCount);
        // Use consolidated subscriptionType field (fallback to stripeSubscriptionType for legacy support)
        const subscriptionType = userData.subscriptionType || userData.stripeSubscriptionType || 'Free';
        dbgLog('Subscription type:', subscriptionType);
        dbgLog('Is free plan:', subscriptionType === 'Free' || subscriptionType === 'Free plan' || !subscriptionType);
        dbgLog('Is over limit:', userData.todayReviewCount > 10);

        // Store subscription data and review prompt fields in chrome.storage
        const toStore = {
          todayReviewCount: userData.todayReviewCount || 0,
          enabledReviewAgents: Array.isArray(userData.enabledReviewAgents) ? userData.enabledReviewAgents : []
        };
        if (subscriptionData) toStore.userSubscriptionData = subscriptionData;
        const mergedFeedbackInteraction = await applyUserDataStorage(
          toStore,
          userData.lastFeedbackPromptInteraction
        );
        dbgLog('Stored todayReviewCount:', userData.todayReviewCount);
        dbgLog('Stored lastFeedbackPromptInteraction:', mergedFeedbackInteraction);
        if (subscriptionData) dbgLog('Stored userSubscriptionData');

        const responseUserData = {
          userExists: userData.userExists,
          reviewCount: userData.reviewCount,
          todayReviewCount: userData.todayReviewCount || 0,
          subscriptionType: subscriptionType,
          stripeSubscriptionType: userData.stripeSubscriptionType || null,
          currentPlanValidTo: userData.currentPlanValidTo,
          cancellationRequested: userData.cancellationRequested || false,
          planInterval: userData.planInterval || null,
          lastFeedbackPromptInteraction: mergedFeedbackInteraction,
          lastReviewDate: userData.lastReviewDate || null,
          purchasedReviewCredits: userData.purchasedReviewCredits ?? 0,
          enabledReviewAgents: Array.isArray(userData.enabledReviewAgents) ? userData.enabledReviewAgents : []
        };
        if (subscriptionData) responseUserData.userSubscriptionData = subscriptionData;
        sendResponse({ status: 'success', userData: responseUserData });
      } catch (error) {
        dbgWarn('Error getting user data:', error);
        sendResponse({ status: 'error', error: error.message });
      }
    });
    return true; // Keep the message channel open for async response
  }

  // Handle request to refresh user data and update local storage
  // Called after every review (e.g. from integrated-review) - fetches ThinkReviewGetUserData and getUserSubscriptionDataThinkReview
  if (message.type === 'REFRESH_USER_DATA_STORAGE') {
    dbgLog('Refreshing user data and updating local storage');
    chrome.storage.local.get(['userData', 'user'], async (storageResult) => {
      let email = null;
      if (storageResult.userData?.email) email = storageResult.userData.email;
      else if (storageResult.user) {
        const storedEmail = getEmailFromStorage(storageResult);
        if (storedEmail) email = storedEmail;
      }
      try {
        const [userData, subscriptionData] = await Promise.all([
          CloudService.refreshUserData(),
          email ? CloudService.getUserSubscriptionData(email) : Promise.resolve(null)
        ]);
        dbgLog('User data refreshed from CloudService:', {
          todayReviewCount: userData?.todayReviewCount,
          hasSubscriptionData: !!subscriptionData
        });
        // An answer older than what is stored must not move the usage counts back.
        const toStore = freshUserDataToStore(userData, await chrome.storage.local.get(USAGE_KEYS));
        if (subscriptionData) toStore.userSubscriptionData = subscriptionData;
        const mergedFeedbackInteraction = await applyUserDataStorage(
          toStore,
          userData.lastFeedbackPromptInteraction
        );
        dbgLog('Local storage updated with user data and subscription data');
        sendResponse({
          status: 'success',
          data: { ...userData, lastFeedbackPromptInteraction: mergedFeedbackInteraction },
          userSubscriptionData: subscriptionData || null,
          message: 'User data refreshed successfully'
        });
      } catch (error) {
        dbgWarn('Error refreshing user data:', error);
        sendResponse({ status: 'error', error: error.message });
      }
    });
    return true; // Keep the message channel open for async response
  }
  
  // Handle request to open the extension popup
  if (message.type === 'OPEN_POPUP') {
    dbgLog('Opening extension popup');
    chrome.action.openPopup();
    return true;
  }

  // Handle request to open extension popup for Azure DevOps token configuration
  if (message.type === 'OPEN_EXTENSION_POPUP') {
    dbgLog('Opening extension popup for Azure DevOps token configuration');
    
    // Open the extension popup page in a new tab (optionally deep-linking to a section)
    let extensionUrl = chrome.runtime.getURL('popup.html');
    if (message.scrollTo) {
      extensionUrl += `?scrollTo=${encodeURIComponent(message.scrollTo)}`;
    }
    
    chrome.tabs.create({ url: extensionUrl }, (tab) => {
      if (chrome.runtime.lastError) {
        dbgWarn('Error opening extension popup:', chrome.runtime.lastError);
        sendResponse({ success: false, error: chrome.runtime.lastError.message });
      } else {
        dbgLog('Extension popup opened successfully in tab:', tab.id);
        sendResponse({ success: true, tabId: tab.id });
      }
    });
    
    return true; // Keep message channel open for async response
  }
  
  // Handle Azure DevOps (on-prem) version log request from content script (avoids content script fetch to external API / CSP)
  if (message.type === 'LOG_AZURE_DEVOPS_VERSION') {
    const { origin, version, collection, azureOnPremiseApiVersion, azureOnPremiseVersion } = message;
    (async () => {
      try {
        await CloudService.trackAzureDevOpsVersion(origin, version, collection, azureOnPremiseApiVersion ?? null, azureOnPremiseVersion ?? null);
        sendResponse({ success: true });
      } catch (err) {
        dbgWarn('Azure DevOps version cloud log failed (non-critical):', err);
        sendResponse({ success: false, error: err.message });
      }
    })();
    return true; // Keep channel open for async response
  }

  // Handle feedback submission request
  if (message.type === 'SUBMIT_REVIEW_FEEDBACK') {
    const { email, feedbackType, aiResponse, mrUrl, rating, additionalFeedback } = message;
    
    (async () => {
      try {
        dbgLog('Submitting feedback:', { 
          hasEmail: !!email,
          feedbackType,
          hasAiResponse: !!aiResponse,
          hasMrUrl: !!mrUrl,
          rating 
        });
        
        const data = await CloudService.submitReviewFeedback(
          email,
          feedbackType,
          aiResponse,
          mrUrl,
          rating,
          additionalFeedback
        );
        
        // Log only success status, not the response data which may contain review content
        dbgLog('Feedback submitted successfully');
        sendResponse({ success: true, data: data });
      } catch (err) {
        dbgWarn('Error submitting feedback:', err);
        sendResponse({ 
          success: false, 
          error: err.message || 'Failed to submit feedback' 
        });
      }
    })();
    
    return true; // Keep message channel open for async response
  }
});

// OAuth Handler Functions
async function handleExchangeCode(request, sendResponse) {
  try {
    dbgLog('Received code to exchange:', request.code);
    const FUNCTION_URL = 'https://us-central1-thinkgpt.cloudfunctions.net/exchangeGoogleCode';
    dbgLog('Calling Cloud Function for token exchange:', FUNCTION_URL);

    const resp = await fetch(FUNCTION_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: request.code })
    });
    const tokenData = await resp.json();
    dbgLog('Token exchange response:', tokenData);
    const tokens = tokenData.tokens || tokenData;
    
    if (!resp.ok || !tokens.access_token) {
      throw new Error(tokenData.error || 'Token exchange failed');
    }
    
    // Store token
    await chrome.storage.local.set({ [AUTH_TOKEN_KEY]: tokens.access_token });
    
    // Fetch user info
    const userInfo = await fetchUserInfo(tokens.access_token);
    
    // Sync with CloudService
    try {
      const syncedUser = await CloudService.syncUserData(userInfo);
      const userData = syncedUser.data && syncedUser.data.currentUser ? 
        syncedUser.data.currentUser : syncedUser;
      
      await chrome.storage.local.set({ 
        [AUTH_USER_KEY]: userData,
        user: JSON.stringify(userData),
        userData: userData
      });
      
      sendResponse({ success: true, user: userData, tokens });
    } catch (syncError) {
      dbgWarn('Failed to sync with CloudService, using basic user info:', syncError);
      await chrome.storage.local.set({ 
        [AUTH_USER_KEY]: userInfo,
        user: JSON.stringify(userInfo),
        userData: userInfo
      });
      sendResponse({ success: true, user: userInfo, tokens });
    }
  } catch (error) {
    dbgWarn('Error exchanging code for token:', error);
    sendResponse({ success: false, error: error.message || 'Token exchange failed' });
  }
}

async function handleGetUser(sendResponse) {
  try {
    const data = await chrome.storage.local.get([AUTH_USER_KEY, AUTH_TOKEN_KEY]);
    sendResponse({ 
      isLoggedIn: !!data[AUTH_TOKEN_KEY],
      user: data[AUTH_USER_KEY],
      token: data[AUTH_TOKEN_KEY]
    });
  } catch (error) {
    dbgWarn('Error getting user:', error);
    sendResponse({ isLoggedIn: false, user: null });
  }
}

async function handleLogout(sendResponse) {
  try {
    // Get stored access token
    const data = await chrome.storage.local.get(AUTH_TOKEN_KEY);
    const token = data[AUTH_TOKEN_KEY];
    
    if (token) {
      // Revoke token server-side (best effort)
      try {
        await fetch('https://oauth2.googleapis.com/revoke', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token })
        });
      } catch (revokeErr) {
        dbgWarn('Token revocation failed (ignored):', revokeErr);
      }
    }
    
    // Clear local storage
    await chrome.storage.local.remove([
      AUTH_TOKEN_KEY,
      AUTH_USER_KEY,
      'user',
      'userData',
      EXTENSION_AUTH_TOKEN_KEY,
      'authSource',
      'lastSynced',
      // The account's usage and offer: the next account must not inherit them.
      'monthReviewCount',
      'todayReviewCount',
      'lastReviewDate',
      'reviewQuota',
      'introOfferEligible'
    ]);
    sendResponse({ success: true });
  } catch (error) {
    dbgWarn('Logout failed:', error);
    sendResponse({ success: false, error: error.message });
  }
}

/**
 * Notify popup and integrated-pane content scripts that webapp auth was stored.
 * chrome.runtime.sendMessage reaches extension pages (popup); content scripts need tabs.sendMessage.
 */
function notifyWebappAuthSynced(userData) {
  try {
    chrome.runtime.sendMessage({
      type: 'WEBAPP_AUTH_SYNCED',
      user: userData
    }, () => {
      void chrome.runtime.lastError;
    });
  } catch (error) {
    dbgLog('Could not notify extension pages of auth sync:', error);
  }

  try {
    chrome.tabs.query({}, (tabs) => {
      if (chrome.runtime.lastError) {
        dbgLog('Could not query tabs for auth sync:', chrome.runtime.lastError);
        return;
      }
      for (const tab of tabs || []) {
        if (tab.id == null) continue;
        chrome.tabs.sendMessage(tab.id, {
          type: 'WEBAPP_AUTH_SYNCED',
          user: userData
        }, () => {
          void chrome.runtime.lastError;
        });
      }
    });
  } catch (error) {
    dbgLog('Could not notify tabs of auth sync:', error);
  }
}

/**
 * Handle webapp auth state changes
 * SECURITY: Verifies sender origin before processing
 */
async function handleWebappAuthChanged(message, sender, sendResponse) {
  try {
    // SECURITY: Verify sender is from webapp domain
    if (!sender.url) {
      dbgWarn('Webapp auth message missing sender URL');
      sendResponse({ success: false, error: 'Invalid sender' });
      return;
    }
    
    const senderUrl = new URL(sender.url);
    
    // Use shared origin validation utility to prevent spoofing
    if (!isValidOrigin(senderUrl.hostname)) {
      dbgWarn('Webapp auth message from unauthorized origin:', senderUrl.hostname);
      sendResponse({ success: false, error: 'Unauthorized origin' });
      return;
    }
    
    // SECURITY: Validate user data structure
    if (!message.userData || !message.userData.email || !message.userData.uid) {
      dbgWarn('Webapp auth message missing required user data');
      sendResponse({ success: false, error: 'Invalid user data' });
      return;
    }
    
    // SECURITY: Check timestamp freshness (optional, but recommended)
    const MAX_AUTH_AGE = 5 * 60 * 1000; // 5 minutes
    if (message.timestamp && (Date.now() - message.timestamp > MAX_AUTH_AGE)) {
      dbgWarn('Webapp auth data is stale, ignoring');
      sendResponse({ success: false, error: 'Stale auth data' });
      return;
    }
    
    dbgLog('Processing webapp auth change for user:', message.userData.email);

    const extensionAuthToken =
      typeof message.userData.extensionAuthToken === 'string'
        ? message.userData.extensionAuthToken
        : null;

    // Persist the new token before any cloud call. Otherwise sync uses the previous
    // token, gets a 401, and that 401 wipes the session the review needs.
    if (extensionAuthToken) {
      await chrome.storage.local.set({ [EXTENSION_AUTH_TOKEN_KEY]: extensionAuthToken });
    }
    
    // Sync user data with CloudService to get full user profile
    try {
      const syncedUser = await CloudService.syncUserData(message.userData);
      // The sync can take seconds. If the token was replaced or rejected meanwhile,
      // saving this session would bring back a token the server no longer accepts.
      if (extensionAuthToken && !(await isCurrentExtensionToken(extensionAuthToken))) {
        dbgLog('Ignoring sign-in: its token is no longer current');
        sendResponse({ success: false, error: 'Sign-in was replaced' });
        return;
      }
      const userData = syncedUser.data && syncedUser.data.currentUser ? 
        syncedUser.data.currentUser : syncedUser;
      
      const storagePayload = {
        [AUTH_USER_KEY]: userData,
        user: JSON.stringify(userData),
        userData: userData,
        authSource: 'webapp',
        lastSynced: Date.now()
      };
      await chrome.storage.local.set(storagePayload);
      
      dbgLog('Webapp auth synced successfully');

      notifyWebappAuthSynced(userData);
      
      sendResponse({ success: true, user: userData });
    } catch (syncError) {
      dbgWarn('Failed to sync with CloudService, using basic user info:', syncError);
      
      const fallbackPayload = {
        [AUTH_USER_KEY]: message.userData,
        user: JSON.stringify(message.userData),
        userData: message.userData,
        authSource: 'webapp',
        lastSynced: Date.now()
      };
      await chrome.storage.local.set(fallbackPayload);

      notifyWebappAuthSynced(message.userData);
      
      sendResponse({ success: true, user: message.userData });
    }
  } catch (error) {
    dbgWarn('Error handling webapp auth change:', error);
    sendResponse({ success: false, error: error.message });
  }
}

// Dynamic Content Script Registration for Custom Domains
const updateContentScripts = createContentScriptRecovery(chrome, reconcileContentScripts, dbgWarn);

chrome.runtime.onStartup.addListener(updateContentScripts);
chrome.permissions.onAdded.addListener(updateContentScripts);
chrome.permissions.onRemoved.addListener(updateContentScripts);
// A page load is also a recovery opportunity if an earlier registration failed.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'complete') updateContentScripts.recoverIfNeeded();
});
chrome.runtime.onInstalled.addListener(async (details) => {
  // Finish registration and activate existing tabs before opening onboarding.
  await updateContentScripts();
  
  // Open onboarding page on first install
  if (details.reason === 'install') {
    chrome.tabs.create({ url: 'https://thinkreview.dev/onboarding' });
    // Store the current version
    const manifest = chrome.runtime.getManifest();
    await chrome.storage.local.set({
      lastInstalledVersion: manifest.version,
      ga_awaiting_first_open: true
    });
    trackUserActionSafe('extension_installed', { version: manifest.version });
  }
  
  // On update, just track version change in storage (no auto-opening release notes tab)
  if (details.reason === 'update') {
    const manifest = chrome.runtime.getManifest();
    const currentVersion = manifest.version;
    
    // Get the previous version from storage
    const result = await chrome.storage.local.get(['lastInstalledVersion']);
    const previousVersion = result.lastInstalledVersion;
    
    // Only log if this is a version change (not just a reload)
    if (previousVersion && previousVersion !== currentVersion) {
      dbgLog(`Extension updated from ${previousVersion} to ${currentVersion}, release notes not auto-opened`);
    }

    trackUserActionSafe('extension_updated', {
      version: currentVersion,
      previous_version: previousVersion || 'unknown'
    });
    
    // Update stored version
    await chrome.storage.local.set({ lastInstalledVersion: currentVersion });
  }
});

// Listen for manual content script update requests
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'UPDATE_CONTENT_SCRIPTS') {
    updateContentScripts().then(sendResponse);
    return true;
  }
});

// Listen for domain changes
chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace === 'local' && (
    changes.gitlabDomains ||
    changes.azureDevOpsDomains ||
    changes.githubEnterpriseDomains ||
    changes.bitbucketAllowed ||
    changes.bitbucketDataCenterDomains
  )) {
    dbgLog('Domains changed, updating content scripts');
    updateContentScripts();
  }
});

async function reconcileContentScripts() {
  // Keep activation of built-in sites independent of the dynamic scripting API.
  // Existing tabs still need explicit injection after an installation or update.
  const builtInConfigs = chrome.runtime.getManifest().content_scripts
    .filter(script => script.js?.includes('content.js'))
    .map(script => ({ matches: script.matches, js: script.js, runAt: script.run_at }));
  const builtInMatches = new Set(builtInConfigs.flatMap(script => script.matches));
  const activeConfigs = [...builtInConfigs];
  const failures = [];
  try {
    const result = await chrome.storage.local.get([
      'gitlabDomains', 'azureDevOpsDomains', 'githubEnterpriseDomains',
      'bitbucketAllowed', 'bitbucketDataCenterDomains'
    ]);
    // Bitbucket remains opt-in, with the existing optional host permission.
    const allDomains = [
      result.gitlabDomains, result.azureDevOpsDomains, result.githubEnterpriseDomains,
      result.bitbucketAllowed === true ? ['https://bitbucket.org'] : [],
      result.bitbucketDataCenterDomains
    ].flatMap(domains => Array.isArray(domains)
      ? domains.filter(domain => typeof domain === 'string').map(domain => domain.trim()).filter(Boolean)
      : []);
    const registeredScripts = await chrome.scripting.getRegisteredContentScripts();
    const existingScriptIds = new Set(registeredScripts.map(script => script.id));
    const targetScriptIds = new Set();
    const dynamicConfigs = [];
    const seenPatterns = new Set();

    for (const domain of new Set(allDomains)) {
      let matchPattern;
      try {
        const normalized = /^https?:\/\//i.test(domain) ? domain : `https://${domain}`;
        // URL accepts wildcard hostnames; preserve the wildcard match pattern.
        const url = new URL(normalized);
        if (!['http:', 'https:'].includes(url.protocol) || !url.host) continue;
        matchPattern = `${url.protocol}//${url.host}/*`;
      } catch (error) {
        // Invalid saved configuration cannot be repaired by retrying browser APIs.
        dbgWarn('Ignoring invalid saved review domain:', domain, error);
        continue;
      }
      try {
        if (seenPatterns.has(matchPattern)) continue;
        seenPatterns.add(matchPattern);
        // Remove legacy dynamic registrations for sites now covered by the manifest.
        if (builtInMatches.has(matchPattern)) continue;
        if (!await chrome.permissions.contains({ origins: [matchPattern] })) continue;

        // Encode every ASCII character of the normalized URL without losing
        // separators: dots and hyphens must identify distinct origins.
        const scriptId = `code-review-${Array.from(matchPattern, char =>
          char.charCodeAt(0).toString(16).padStart(2, '0')).join('')}`;
        targetScriptIds.add(scriptId);
        // Include repository pages to detect SPA navigation into PRs/MRs.
        const scriptConfig = {
          id: scriptId,
          matches: [matchPattern],
          js: ['vendor/honeybadger.ext.min.js', 'content.js', 'vendor/diff.min.js', 'components/integrated-review.js'],
          runAt: 'document_end',
          persistAcrossSessions: true
        };
        if (existingScriptIds.has(scriptId)) {
          await chrome.scripting.updateContentScripts([scriptConfig]);
        } else {
          await chrome.scripting.registerContentScripts([scriptConfig]);
        }
        dynamicConfigs.push(scriptConfig);
        activeConfigs.push(scriptConfig);
      } catch (error) {
        // Keep a working legacy registration if migrating its ID failed.
        for (const script of registeredScripts) {
          if (script.matches?.includes(matchPattern)) targetScriptIds.add(script.id);
        }
        failures.push(`${domain}: ${error.message}`);
        dbgWarn(`Failed to register content script for domain ${domain}:`, error);
      }
    }

    const scriptsToRemove = registeredScripts.filter(script =>
      (script.id.startsWith('gitlab-mr-reviews-') || script.id.startsWith('code-review-'))
      && !targetScriptIds.has(script.id)
    ).map(script => script.id);
    if (scriptsToRemove.length) {
      await chrome.scripting.unregisterContentScripts({ ids: scriptsToRemove });
    }
    const verified = await chrome.scripting.getRegisteredContentScripts();
    for (const config of dynamicConfigs) {
      const actual = verified.find(script => script.id === config.id);
      if (!actual || JSON.stringify(actual.matches) !== JSON.stringify(config.matches)
        || JSON.stringify(actual.js) !== JSON.stringify(config.js) || actual.runAt !== config.runAt) {
        failures.push(`Registration verification failed: ${config.id}`);
      }
    }
    return { success: failures.length === 0, errors: failures, configs: activeConfigs };
  } catch (error) {
    dbgWarn('Error updating custom content scripts:', error);
    return { success: false, errors: [error.message], configs: activeConfigs };
  }
}

// Installation, startup, permission changes, and the first completed tab after a
// worker wake provide recovery without adding permissions or a persistent timer.
