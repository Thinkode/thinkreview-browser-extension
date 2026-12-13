import { dbgLog, dbgWarn, dbgError } from '../utils/logger.js';
import { getThinkReviewAuthHeaders, handleUnauthorizedResponse, AuthExpiredError } from '../utils/extension-auth.js';
import { filterValidCreditPacks } from '../utils/credit-pack-validation.js';
import { canUseEnterpriseGatewayFromStorage } from '../utils/enterprise-gateway.js';
import { getSyncedServerUser } from '../utils/sync-user-response.js';

// Cached once at module load; chrome.runtime.getManifest() is synchronous and
// returns the same static value for the lifetime of the extension page.
const _extensionVersion = (() => {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getManifest === 'function') {
      const v = chrome.runtime.getManifest()?.version;
      if (typeof v === 'string' && v.trim()) {
        return v.trim().slice(0, 64);
      }
    }
  } catch (_) {
    // Non-extension context or getManifest unavailable
  }
  return undefined;
})();

const EXTENSION_VERSION_PAYLOAD = _extensionVersion ? { extensionVersion: _extensionVersion } : {};

// Cloud function URLs
const CLOUD_FUNCTIONS_BASE_URL = 'https://us-central1-thinkgpt.cloudfunctions.net';
const SYNC_USER_URL = `${CLOUD_FUNCTIONS_BASE_URL}/syncUserByEmailReviews`;
const REVIEW_CODE_URL = `${CLOUD_FUNCTIONS_BASE_URL}/reviewPatchCode`;
const SYNC_REVIEWS_URL = `${CLOUD_FUNCTIONS_BASE_URL}/syncCodeReviews`;
const GET_REVIEW_COUNT_URL = `${CLOUD_FUNCTIONS_BASE_URL}/getReviewCount`;
const GET_USER_DATA_URL = `${CLOUD_FUNCTIONS_BASE_URL}/ThinkReviewGetUserData`;
const GET_AGENT_REVIEWS_FOR_PATCH_URL = `${CLOUD_FUNCTIONS_BASE_URL}/ThinkReviewGetAgentReviewsForPatch`;
const GET_USER_SUBSCRIPTION_DATA_URL = `${CLOUD_FUNCTIONS_BASE_URL}/getUserSubscriptionDataThinkReview`;
const TRACK_REVIEW_PROMPT_INTERACTION_URL = `${CLOUD_FUNCTIONS_BASE_URL}/trackReviewPromptInteractionHTTP`;
const GET_REVIEW_PROMPT_MESSAGES_URL = `${CLOUD_FUNCTIONS_BASE_URL}/getReviewPromptMessagesThinkReview`;
const SUBMIT_EXTENSION_FEEDBACK_URL = `${CLOUD_FUNCTIONS_BASE_URL}/submitExtensionFeedbackThinkReview`;
const GET_UPGRADE_PROMPT_CONFIG_URL = `${CLOUD_FUNCTIONS_BASE_URL}/getUpgradePromptConfigThinkReview`;
const FETCH_NEWS_MESSAGE_THINKREVIEW_URL = `${CLOUD_FUNCTIONS_BASE_URL}/fetchNewsMessageThinkReview`;
const CANCEL_SUBSCRIPTION_URL = `${CLOUD_FUNCTIONS_BASE_URL}/cancelSubscriptionThinkReview`;
const CONVERSATIONAL_REVIEW_URL = `${CLOUD_FUNCTIONS_BASE_URL}/getConversationalReview`;
const TRACK_CUSTOM_DOMAINS_URL = `${CLOUD_FUNCTIONS_BASE_URL}/trackCustomDomainsThinkReview`;
const STORE_LAYOUT_SETTINGS_URL = `${CLOUD_FUNCTIONS_BASE_URL}/storeLayoutSettingsThinkReview`;
const LOG_AZURE_DEVOPS_VERSION_URL = `${CLOUD_FUNCTIONS_BASE_URL}/logAzureDevOpsVersionThinkReview`;
const SUBMIT_REVIEW_FEEDBACK_URL = `${CLOUD_FUNCTIONS_BASE_URL}/submitReviewFeedback`;
const POST_PR_COMMENT_URL = `${CLOUD_FUNCTIONS_BASE_URL}/postPrCommentThinkReview`;

/**
 * Cloud Service for GitLab MR Reviews
 * Handles synchronization with backend services
 */
export class CloudService {
  /**
   * POST to a ThinkReview cloud function with Bearer auth when a token is stored.
   * @param {string} url
   * @param {Object} [body]
   * @param {RequestInit} [extraInit] - signal, method override, etc.
   * @returns {Promise<Response>}
   */
  static async thinkReviewFetch(url, body, extraInit = {}, isRetry = false) {
    const authHeaders = await getThinkReviewAuthHeaders();
    const sentToken = typeof authHeaders.Authorization === 'string'
      ? authHeaders.Authorization.replace(/^Bearer\s+/i, '')
      : null;
    const { headers: extraHeaders, method, ...rest } = extraInit;
    const response = await fetch(url, {
      method: method || 'POST',
      headers: { ...authHeaders, ...extraHeaders },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      ...rest
    });

    if (response.status === 401) {
      // A rejected retry must not sign the user out: after an account switch its body
      // still has the old email, so the new token can be valid. The next request decides.
      if (!isRetry) {
        const sessionCleared = await handleUnauthorizedResponse(sentToken);
        // Sign-in replaced the token while this request was running: retry once with the new one.
        if (!sessionCleared) return CloudService.thinkReviewFetch(url, body, extraInit, true);
      }
      throw new AuthExpiredError();
    }

    return response;
  }

  /**
   * Enterprise on-prem gateway base URL (optional). When set, patch review and
   * conversational endpoints use the gateway instead of ThinkReview cloud.
   * @returns {Promise<string>}
   */
  static async getReviewApiBaseUrl() {
    try {
      const stored = await new Promise((resolve) => {
        chrome.storage.local.get([
          'aiProvider',
          'gatewayBaseUrl',
          'userSubscriptionData',
          'userData',
          'subscriptionType',
        ], resolve);
      });
      const provider = stored?.aiProvider || 'cloud';
      if (provider !== 'self-hosted') {
        return CLOUD_FUNCTIONS_BASE_URL;
      }
      if (!canUseEnterpriseGatewayFromStorage(stored)) {
        return CLOUD_FUNCTIONS_BASE_URL;
      }
      const raw = stored?.gatewayBaseUrl;
      if (typeof raw === 'string' && raw.trim()) {
        return raw.trim().replace(/\/$/, '');
      }
    } catch (_) {
      // ignore
    }
    return CLOUD_FUNCTIONS_BASE_URL;
  }

  static async getReviewCodeUrlV11() {
    const base = await CloudService.getReviewApiBaseUrl();
    return `${base}/reviewPatchCode_1_2`;
  }

  static async getReviewPatchStatusUrl() {
    const base = await CloudService.getReviewApiBaseUrl();
    return `${base}/getReviewPatchCode_1_1`;
  }

  static async getReviewUrlStatusUrl() {
    const base = await CloudService.getReviewApiBaseUrl();
    return `${base}/getReviewUrlCode_1_1`;
  }

  static async getConversationalReviewUrlV11() {
    const base = await CloudService.getReviewApiBaseUrl();
    return `${base}/getConversationalReview_1_1`;
  }

  /**
   * Synchronize user data with the backend
   * @param {Object} userData - User data from Google Sign In
   * @returns {Promise<Object>} - Response from the backend with user data
   */
  static async syncUserData(userData) {
    dbgLog('Syncing user data:', userData);
    
    if (!userData || !userData.email) {
      dbgWarn('Cannot sync user data: Missing email');
      return null;
    }
    
    try {
      // Prepare the payload for the cloud function
      const payload = {
        email: userData.email,
        userData: {
          name: userData.name,
          given_name: userData.given_name,
          family_name: userData.family_name,
          picture: userData.picture,
          email: userData.email,
          locale: userData.locale
        },
        source: 'extension',
        ...EXTENSION_VERSION_PAYLOAD
      };

      dbgLog('Sending request to cloud function:', payload);
      
      // Make the API call to the cloud function
      const response = await CloudService.thinkReviewFetch(SYNC_USER_URL, payload);
      
      if (!response.ok) {
        throw new Error(`HTTP error! Status: ${response.status}`);
      }
      
      const data = await response.json();
      dbgLog('Cloud function response:', data);
      
      const serverUser = getSyncedServerUser(data);
      if (serverUser) {
        // Merge the server data with the local user data
        const mergedUserData = {
          ...userData,
          serverId: serverUser.id,
          lastSynced: new Date().toISOString()
        };
        
        // Store the merged user data in local storage
        await new Promise((resolve) => {
          chrome.storage.local.set({ user: JSON.stringify(mergedUserData) }, resolve);
        });
        
        return mergedUserData;
      } else {
        // Never log the body: it is the user's full account record and warnings go to Honeybadger.
        dbgWarn('Invalid response from cloud function:', { status: data?.status, hasData: Boolean(data?.data) });
        return userData;
      }
    } catch (error) {
      dbgWarn('Error syncing user data:', error);
      return userData;
    }
  }
  
  /**
   * Get user data from the backend
   * @param {string} email - User email
   * @returns {Promise<Object>} - User data from the backend
   */
  static async getUserData(email) {
    dbgLog('Getting user data for:', email);
    
    if (!email) {
      dbgWarn('Cannot get user data: Missing email');
      return null;
    }
    
    // First try to get from local storage
    const localUser = await new Promise((resolve) => {
      chrome.storage.local.get(['user'], (result) => {
        if (result.user) {
          try {
            resolve(JSON.parse(result.user));
          } catch (e) {
            resolve(null);
          }
        } else {
          resolve(null);
        }
      });
    });
    
    // If we have a local user with the same email, return it
    if (localUser && localUser.email === email) {
      return localUser;
    }
    
    // Otherwise, fetch from read-only endpoint (do not use sync — that would create users)
    try {
      const response = await CloudService.thinkReviewFetch(GET_USER_DATA_URL, {
        email,
        ...EXTENSION_VERSION_PAYLOAD
      });

      if (!response.ok) {
        throw new Error(`HTTP error! Status: ${response.status}`);
      }

      const data = await response.json();

      if (data.status === 'success' && data.userExists) {
        return {
          email,
          serverId: data.firestoreUserId,
          ...data
        };
      }
      return null;
    } catch (error) {
      dbgWarn('Error getting user data:', error);
      return localUser; // Fall back to local user if available
    }
  }
  
  /**
   * Save MR patch data to the backend
   * @param {Object} patchData - Patch data to save
   * @returns {Promise<Object>} - Response from the backend
   */
  static async savePatchData(patchData) {
    dbgLog('Saving patch data:', patchData);
    
    // Get the current user from local storage
    const user = await new Promise((resolve) => {
      chrome.storage.local.get(['user'], (result) => {
        if (result.user) {
          try {
            resolve(JSON.parse(result.user));
          } catch (e) {
            resolve(null);
          }
        } else {
          resolve(null);
        }
      });
    });
    
    // If there's no authenticated user, just store locally
    if (!user || !user.email) {
      dbgWarn('No authenticated user, storing patch data locally only');
      return patchData;
    }
    
    // For now, just return the patch data
    // In the future, this will send the patch data to the backend
    // associated with the user's account
    return patchData;
  }
  
  /**
   * Send patch content to the backend for code review using Gemini API
   * @param {string} patchContent - The patch content in git diff format
   * @param {string} [language] - Optional language preference for the review
   * @param {string} [mrId] - Optional merge request ID for tracking
   * @param {string} [mrUrl] - Optional merge request URL for tracking
   * @param {boolean} [forceRegenerate] - Optional flag to force regenerate review even if cached
   * @param {string} [platform] - Optional platform information ('gitlab' or 'azure-devops')
   * @param {string} [reviewFormat='severity'] - Optional review layout: 'severity' (default) or 'scoring'
   * @param {number} [startedAt] - Client start time for this attempt; polls use the same value to ignore older cache
   * @returns {Promise<Object>} - Code review results from Gemini API
   */
  static async reviewPatchCode(patchContent, language = 'English', mrId = null, mrUrl = null, forceRegenerate = false, platform = null, reviewFormat = 'severity', startedAt = null) {
    dbgLog('Sending patch for code review');
    
    if (!patchContent) {
      dbgWarn('Cannot review code: Missing patch content');
      return null;
    }
    
    // Get user email for the new API requirement
    let email = null;
    try {
      const storageData = await new Promise((resolve) => {
        chrome.storage.local.get(['userData', 'user'], (result) => {
          resolve(result);
        });
      });
      
      let userData = storageData.userData;
      
      // If userData exists, use it
      if (userData && userData.email) {
        email = userData.email;
        dbgLog('Using userData email for review:', email);
      } else if (storageData.user) {
        // If userData doesn't exist but user does, try to parse it
        try {
          const parsedUser = JSON.parse(storageData.user);
          if (parsedUser && parsedUser.email) {
            email = parsedUser.email;
            dbgLog('Using parsed user email for review:', email);
          }
        } catch (parseError) {
          dbgWarn('Failed to parse user data for review:', parseError);
        }
      }
      
      if (!email) {
        dbgWarn('No user email found for review - this may cause the review to fail');
      }
    } catch (error) {
      dbgWarn('Error getting user email for review:', error);
    }
    
    const requestBody = {
        patchContent
      };
      
      // Include email (required for reviewPatchCode_Dev)
      if (email) {
        requestBody.email = email;
      }
      
      // Include mrUrl if provided
      if (mrUrl) {
        requestBody.mrUrl = mrUrl;
      }
      
      // Include language if provided and not the default
      if (language && language !== 'English') {
        requestBody.language = language;
      }
      
      // Include mrId if provided
      if (mrId) {
        requestBody.mrId = mrId;
      }
      
      // Include forceRegenerate if true
      if (forceRegenerate) {
        requestBody.forceRegenerate = true;
      }
      
      // Include platform information if provided
      if (platform) {
        requestBody.platform = platform;
      }

      // Always send reviewFormat so the API gets the extension preference
      // (backend still defaults to scoring if omitted)
      if (reviewFormat) {
        requestBody.reviewFormat = reviewFormat;
      }

      const startedAtMs = Number(startedAt);
      if (Number.isFinite(startedAtMs) && startedAtMs > 0) {
        requestBody.startedAt = startedAtMs;
      }
      
      const reviewUrl = await CloudService.getReviewCodeUrlV11();
      return CloudService.fetchReviewPatchResult(reviewUrl, requestBody);
  }

  static async getReviewUrlCodeUrl() {
    const base = await CloudService.getReviewApiBaseUrl();
    return `${base}/reviewUrlCode_1_1`;
  }

  /**
   * URL-based code review: the cloud function fetches PR changes using stored git credentials
   * (Azure DevOps OAuth / PAT in portal Integrations). Same pipeline as MCP reviewUrlCode.
   */
  static async reviewUrlCode(opts = {}) {
    const {
      mrUrl,
      language = 'English',
      mrId = null,
      forceRegenerate = false,
      reviewFormat = 'severity',
      runAgents = true,
      reviewSource = 'extension',
    } = opts;
    dbgLog('Sending URL for code review');

    if (!mrUrl || typeof mrUrl !== 'string') {
      dbgWarn('Cannot review URL: Missing mrUrl');
      return null;
    }

    let email = null;
    try {
      const storageData = await new Promise((resolve) => {
        chrome.storage.local.get(['userData', 'user'], resolve);
      });
      if (storageData.userData?.email) {
        email = storageData.userData.email;
      } else if (storageData.user) {
        try {
          const parsed = JSON.parse(storageData.user);
          if (parsed?.email) email = parsed.email;
        } catch (_) { /* ignore */ }
      }
    } catch (error) {
      dbgWarn('Error getting user email for URL review:', error);
    }

    const requestBody = { mrUrl, runAgents: runAgents === true };
    if (email) requestBody.email = email;
    if (language) requestBody.language = language;
    if (mrId) requestBody.mrId = mrId;
    if (forceRegenerate) requestBody.forceRegenerate = true;
    if (reviewFormat) requestBody.reviewFormat = reviewFormat;
    if (reviewSource) requestBody.reviewSource = reviewSource;

    return CloudService.fetchReviewPatchResult(await CloudService.getReviewUrlCodeUrl(), requestBody);
  }

  static async throwIfFailedReviewResponse(response) {
    if (response.ok) return;
    const errorText = await response.text();

    if (response.status === 429) {
      try {
        const errorData = JSON.parse(errorText);
        if (errorData.message === 'Reviews-limits-exceeded') {
          const limitError = new Error('Daily review limit exceeded');
          limitError.isLimitExceeded = true;
          limitError.dailyLimit = errorData.dailyLimit;
          limitError.monthlyLimit = errorData.monthlyLimit ?? null;
          limitError.currentCount = errorData.currentCount;
          limitError.purchasedReviewCredits = errorData.purchasedReviewCredits;
          limitError.limitDetails = {
            limitType: errorData.limitType || 'monthly',
            resetsAt: errorData.resetsAt || null,
            dailyResetsAt: errorData.dailyResetsAt || null,
            monthlyLimit: errorData.monthlyLimit ?? null,
            dailyCap: errorData.dailyCap ?? errorData.burstLimit ?? null,
            burstLimit: errorData.dailyCap ?? errorData.burstLimit ?? null,
            todayCount: errorData.todayCount ?? null,
            planType: errorData.planType || null,
            // 'starter' when the block is the one-time starter credits.
            quotaKind: errorData.quotaKind || 'monthly'
          };
          throw limitError;
        }
        if (errorData.message === 'PR-size-limit-exceeded') {
          const patchTooLargeError = new Error('PR size limit exceeded for free tier');
          patchTooLargeError.isPatchTooLarge = true;
          patchTooLargeError.patchSize = errorData.patchSize;
          patchTooLargeError.maxPatchSize = errorData.maxPatchSize;
          throw patchTooLargeError;
        }
      } catch (parseError) {
        if (parseError.isLimitExceeded || parseError.isPatchTooLarge) {
          throw parseError;
        }
      }
    } else if (response.status === 403) {
      const rateLimitError = new Error('Rate limit reached');
      rateLimitError.isRateLimit = true;
      rateLimitError.rateLimitMessage = '🚫 Rate limit reached! You\'ve made too many requests in a short time. Please wait a few minutes before trying again. This helps us provide quality service to all users.';
      throw rateLimitError;
    } else if (response.status === 502 || response.status === 503 || response.status === 504) {
      const gatewayError = new Error(`HTTP error ${response.status}: ${errorText}`);
      gatewayError.isTransientTimeout = true;
      throw gatewayError;
    }

    throw CloudService.parseFailedReviewError(response.status, errorText);
  }

  static parseFailedReviewError(status, errorText) {
    const raw = String(errorText || '');
    let errorData = null;
    try {
      errorData = JSON.parse(raw);
    } catch (_) {
      errorData = null;
    }
    const serverMessage = String(errorData?.message || raw);
    const serverCode = errorData?.code || '';
    const isAzureUnauthorized = /TF400813/i.test(serverMessage)
      || /not authorized to access this resource/i.test(serverMessage)
      || /Failed request:\s*\(\s*401\s*\)/i.test(serverMessage)
      || /does not have access to this organization/i.test(serverMessage)
      || /Entra OAuth cannot access/i.test(serverMessage);
    if (serverCode === 'GIT_TOOLS_UNAVAILABLE' || isAzureUnauthorized) {
      const gitError = new Error(
        isAzureUnauthorized
          ? 'The connected Azure DevOps account does not have access to this organization. Invite that Microsoft account into the org, or reconnect Integrations with an account that has access.'
          : (errorData?.message
            || 'Git credentials unavailable. Connect Azure DevOps in ThinkReview portal Integrations.')
      );
      gitError.isGitToolsUnavailable = true;
      return gitError;
    }
    return new Error(`HTTP error ${status}: ${errorText}`);
  }

  static async fetchReviewPatchResult(url, requestBody) {
    const response = await CloudService.thinkReviewFetch(url, requestBody);
    await CloudService.throwIfFailedReviewResponse(response);
    const data = await response.json();
    dbgLog('Code review completed successfully:', {
      status: data?.status,
      hasReview: !!data?.review,
      reviewLength: data?.review?.response?.length || 0
    });
    return data;
  }

  /**
   * Single cache-only poll. Does not start a new LLM review.
   * @returns {Promise<Object>} success payload or { status: 'pending' }
   */
  static async pollReviewPatchCodeOnce(requestBody, startedAt) {
    const statusUrl = await CloudService.getReviewPatchStatusUrl();
    const response = await CloudService.thinkReviewFetch(statusUrl, {
      ...requestBody,
      startedAt,
    });
    await CloudService.throwIfFailedReviewResponse(response);
    return response.json();
  }

  static async pollReviewPatchStatus({ patchContent, mrId, reviewFormat, startedAt }) {
    let email = null;
    try {
      const storageData = await new Promise((resolve) => {
        chrome.storage.local.get(['userData', 'user'], resolve);
      });
      if (storageData.userData?.email) {
        email = storageData.userData.email;
      } else if (storageData.user) {
        try {
          const parsed = JSON.parse(storageData.user);
          if (parsed?.email) email = parsed.email;
        } catch (_) { /* ignore */ }
      }
    } catch (_) { /* ignore */ }

    const requestBody = { patchContent };
    if (email) requestBody.email = email;
    if (mrId) requestBody.mrId = mrId;
    if (reviewFormat) requestBody.reviewFormat = reviewFormat;
    return CloudService.pollReviewPatchCodeOnce(requestBody, startedAt);
  }

  /**
   * Cache-only poll for a URL review. Does not start a new LLM review.
   */
  static async pollReviewUrlStatus({ mrUrl, reviewFormat, startedAt }) {
    let email = null;
    try {
      const storageData = await new Promise((resolve) => {
        chrome.storage.local.get(['userData', 'user'], resolve);
      });
      if (storageData.userData?.email) {
        email = storageData.userData.email;
      } else if (storageData.user) {
        try {
          const parsed = JSON.parse(storageData.user);
          if (parsed?.email) email = parsed.email;
        } catch (_) { /* ignore */ }
      }
    } catch (_) { /* ignore */ }

    const requestBody = { mrUrl };
    if (email) requestBody.email = email;
    if (reviewFormat) requestBody.reviewFormat = reviewFormat;
    const statusUrl = await CloudService.getReviewUrlStatusUrl();
    const response = await CloudService.thinkReviewFetch(statusUrl, {
      ...requestBody,
      startedAt,
    });
    await CloudService.throwIfFailedReviewResponse(response);
    return response.json();
  }

  /**
   * Wait (server-side poll) for agent review documents for this patch checksum.
   * @param {string} email
   * @param {string} patchContent - Same string sent to reviewPatchCode_1_1 (optional when mrUrl is set)
   * @param {string|null} mrId
   * @param {string|null} [mrUrl] - PR URL for URL-based reviews (no local patch)
   * @returns {Promise<Object>} - { status, patchChecksum, agents, pendingAgentIds?, missingAgentIds? }
   */
  static async fetchAgentReviewsForPatch(email, patchContent, mrId = null, mrUrl = null) {
    const hasPatch = typeof patchContent === 'string' && patchContent.length > 0;
    const hasMrUrl = typeof mrUrl === 'string' && mrUrl.trim().length > 0;
    if (!email || (!hasPatch && !hasMrUrl)) {
      dbgWarn('fetchAgentReviewsForPatch: missing email or patch/mrUrl');
      return null;
    }
    try {
      const body = { email };
      if (hasPatch) body.patchContent = patchContent;
      if (hasMrUrl) body.mrUrl = mrUrl;
      if (mrId != null && mrId !== '') {
        body.mrId = mrId;
      }
      const response = await CloudService.thinkReviewFetch(GET_AGENT_REVIEWS_FOR_PATCH_URL, body);
      if (!response.ok) {
        const text = await response.text();
        throw new Error(`HTTP ${response.status}: ${text}`);
      }
      return await response.json();
    } catch (error) {
      dbgWarn('fetchAgentReviewsForPatch failed:', error);
      throw error;
    }
  }

  /**
   * Send patch content and conversation history to the backend for a conversational code review response.
   * @param {string} patchContent - The patch content in git diff format.
   * @param {Array<Object>} conversationHistory - The history of the conversation.
   * @param {string} [mrId] - Optional merge request ID for tracking.
   * @param {string} [mrUrl] - Optional merge request URL for authentication.
   * @param {string} [language] - Optional language preference for the response.
   * @returns {Promise<Object>} - AI response from the backend.
   */
  static async getConversationalResponse(patchContent, conversationHistory, mrId = null, mrUrl = null, language = 'English') {
    dbgLog('Sending conversation for review');
    
    if (!conversationHistory) {
      dbgWarn('Cannot get conversational review: Missing conversation history');
      return null;
    }
    const hasPatch = typeof patchContent === 'string' && patchContent.trim().length > 0;
    if (!hasPatch && !mrUrl) {
      dbgWarn('Cannot get conversational review: Missing patch content or history');
      return null;
    }
    
    // Get user email for tracking
    let email = null;
    try {
      const storageData = await new Promise((resolve) => {
        chrome.storage.local.get(['userData', 'user'], (result) => {
          resolve(result);
        });
      });
      
      let userData = storageData.userData;
      
      // If userData exists, use it
      if (userData && userData.email) {
        email = userData.email;
        dbgLog('Using userData email for conversation tracking:', email);
      } else if (storageData.user) {
        // If userData doesn't exist but user does, try to parse it
        try {
          const parsedUser = JSON.parse(storageData.user);
          if (parsedUser && parsedUser.email) {
            email = parsedUser.email;
            dbgLog('Using parsed user email for conversation tracking:', email);
          }
        } catch (parseError) {
          dbgWarn('Failed to parse user data for conversation tracking:', parseError);
        }
      }
    } catch (error) {
      dbgWarn('Error getting user email for conversation tracking:', error);
    }
    
    try {
      const requestBody = {
        patchContent: hasPatch ? patchContent : '',
        conversationHistory
      };
      
      // Include mrUrl if provided
      if (mrUrl) {
        requestBody.mrUrl = mrUrl;
      }
      
      // Include email if available
      if (email) {
        requestBody.email = email;
      }
      
      // Include mrId if provided
      if (mrId) {
        requestBody.mrId = mrId;
      }
      
      // Include language if provided and not the default
      if (language && language !== 'English') {
        requestBody.language = language;
      }
      
      dbgLog('Sending conversational review request with tracking:', {
        hasEmail: !!email,
        hasMrId: !!mrId,
        hasMrUrl: !!mrUrl,
        conversationHistoryLength: conversationHistory.length,
        language: language
      });
      
      const response = await CloudService.thinkReviewFetch(await CloudService.getConversationalReviewUrlV11(), requestBody);
      
      if (!response.ok) {
        const errorText = await response.text();
        
        // Create the original error for logging
        const originalError = new Error(`HTTP error ${response.status}: ${errorText}`);
        
        // Handle rate limiting and daily limits specifically - add info to the error
        if (response.status === 429) {
          // 429 is used for daily limit exceeded
          try {
            const errorData = JSON.parse(errorText);
            
            // Check if it's a daily limit exceeded error
            if (errorData.message === 'Reviews-limits-exceeded') {
              originalError.isLimitExceeded = true;
              originalError.dailyLimit = errorData.dailyLimit;
              originalError.monthlyLimit = errorData.monthlyLimit ?? null;
              originalError.currentCount = errorData.currentCount;
              originalError.purchasedReviewCredits = errorData.purchasedReviewCredits;
              originalError.limitDetails = {
                limitType: errorData.limitType || 'monthly',
                resetsAt: errorData.resetsAt || null,
                dailyResetsAt: errorData.dailyResetsAt || null,
                monthlyLimit: errorData.monthlyLimit ?? null,
                dailyCap: errorData.dailyCap ?? errorData.burstLimit ?? null,
                burstLimit: errorData.dailyCap ?? errorData.burstLimit ?? null,
                todayCount: errorData.todayCount ?? null,
                planType: errorData.planType || null,
                // 'starter' when the block is the one-time starter credits.
                quotaKind: errorData.quotaKind || 'monthly'
              };
              originalError.rateLimitMessage = 'Daily review limit exceeded';
            }
          } catch (parseError) {
            // If parsing fails, assume it's daily limit
            originalError.isLimitExceeded = true;
            originalError.rateLimitMessage = 'Daily review limit exceeded';
          }
        } else if (response.status === 403) {
          // 403 is used for IP rate limiting
          originalError.isRateLimit = true;
          originalError.rateLimitMessage = '🚫 Rate limit reached! You\'ve made too many requests in a short time. Please wait a few minutes before trying again. This helps us provide quality service to all users.';
        }
        
        throw originalError;
      }
      
      const data = await response.json();
      // Log only metadata, not the actual response content
      dbgLog('Conversational review completed successfully:', {
        status: data?.status,
        hasResponse: !!data?.response,
        responseLength: data?.response?.length || 0
      });
      return data;
    } catch (error) {
      dbgWarn('Error getting conversational review:', error);
      throw error;
    }
  }
  
  /**
   * Gets the current user's email from Chrome Identity API
   * @returns {Promise<string>} - Promise that resolves with the user's email
   */
  static async getUserEmail() {
    try {
      // Get user email from Chrome identity API
      const userInfo = await new Promise((resolve, reject) => {
        chrome.identity.getProfileUserInfo({ accountStatus: 'ANY' }, (userInfo) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else {
            resolve(userInfo);
          }
        });
      });
      
      if (!userInfo || !userInfo.email) {
        dbgWarn('No user email available');
        return null;
      }
      
      return userInfo.email;
    } catch (error) {
      dbgWarn('Error getting user email:', error);
      return null;
    }
  }
  
  /**
   * Syncs a code review to Firestore
   * @param {string} mrId - The merge request ID
   * @param {string} mrSubject - The merge request subject/title
   * @returns {Promise<Object>} - Promise that resolves with the sync result
   */

  /**
   * Get the current user's review count from the backend
   * @returns {Promise<number>} - Promise that resolves with the review count
   */
  static async getReviewCount() {
    dbgLog('Getting review count');
    
    try {
      // Get user data from chrome.storage.local - check both userData and user fields
      const storageData = await new Promise((resolve) => {
        chrome.storage.local.get(['userData', 'user'], (result) => {
          resolve(result);
        });
      });
      
      dbgLog('Storage data found:', {
        hasUserData: !!storageData.userData,
        hasUser: !!storageData.user,
        userDataKeys: storageData.userData ? Object.keys(storageData.userData) : [],
        userLength: storageData.user ? storageData.user.length : 0
      });
      
      let userData = storageData.userData;
      let email = null;
      
      // If userData exists, use it
      if (userData && userData.email) {
        email = userData.email;
        dbgLog('Using userData email:', email);
      } else if (storageData.user) {
        // If userData doesn't exist but user does, try to parse it
        try {
          const parsedUser = JSON.parse(storageData.user);
          if (parsedUser && parsedUser.email) {
            email = parsedUser.email;
            userData = parsedUser;
            dbgLog('Using parsed user email:', email);
          }
        } catch (parseError) {
          dbgWarn('Failed to parse user data:', parseError);
        }
      }
      
      if (!email) {
        dbgWarn('Cannot get review count: No user data in storage');
        return 0;
      }
      
      dbgLog('Getting review count for email:', email);
      
      const response = await CloudService.thinkReviewFetch(GET_REVIEW_COUNT_URL, { email });
      
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`HTTP error ${response.status}: ${errorText}`);
      }
      
      const data = await response.json();
      dbgLog('Review count retrieved successfully:', data);
      
      if (data.status === 'success') {
        return data.reviewCount || 0;
      } else {
        dbgWarn('Invalid response from getReviewCount:', data);
        return 0;
      }
    } catch (error) {
      dbgWarn('Error getting review count:', error);
      return 0;
    }
  }

  /**
   * Get comprehensive user data including subscription information
   * @returns {Promise<Object>} - Promise that resolves with user data including subscription info
   */
  static async getUserDataWithSubscription() {
    dbgLog('Getting comprehensive user data');
    
    try {
      // Get user data from chrome.storage.local - check both userData and user fields
      const storageData = await new Promise((resolve) => {
        chrome.storage.local.get(['userData', 'user'], (result) => {
          resolve(result);
        });
      });
      
      dbgLog('Storage data found:', {
        hasUserData: !!storageData.userData,
        hasUser: !!storageData.user,
        userDataKeys: storageData.userData ? Object.keys(storageData.userData) : [],
        userLength: storageData.user ? storageData.user.length : 0
      });
      
      let userData = storageData.userData;
      let email = null;
      
      // If userData exists, use it
      if (userData && userData.email) {
        email = userData.email;
        dbgLog('Using userData email:', email);
      } else if (storageData.user) {
        // If userData doesn't exist but user does, try to parse it
        try {
          const parsedUser = JSON.parse(storageData.user);
          if (parsedUser && parsedUser.email) {
            email = parsedUser.email;
            userData = parsedUser;
            dbgLog('Using parsed user email:', email);
          }
        } catch (parseError) {
          dbgWarn('Failed to parse user data:', parseError);
        }
      }
      
      if (!email) {
        dbgWarn('Cannot get user data: No user data in storage');
        return {
          userExists: false,
          reviewCount: 0,
          subscriptionType: 'Free',
          stripeSubscriptionType: null,
          currentPlanValidTo: null,
          cancellationRequested: false,
          planInterval: null,
          enabledReviewAgents: []
        };
      }
      
      dbgLog('Getting user data for email:', email);
      
      const response = await CloudService.thinkReviewFetch(GET_USER_DATA_URL, {
        email,
        ...EXTENSION_VERSION_PAYLOAD
      });
      
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`HTTP error ${response.status}: ${errorText}`);
      }
      
      const data = await response.json();
      dbgLog('User data retrieved successfully:', data);
      
      if (data.status !== 'success') {
        dbgWarn('Invalid response from getUserDataWithSubscription:', data);
        return {
          userExists: false,
          reviewCount: 0,
          todayReviewCount: data.todayReviewCount || 0,
          subscriptionType: 'Free',
          stripeSubscriptionType: null,
          currentPlanValidTo: null,
          cancellationRequested: false,
          planInterval: null,
          stripeCanceledDate: null,
          lastFeedbackPromptInteraction: null,
          purchasedReviewCredits: 0,
          enabledReviewAgents: []
        };
      }

      // At this point ThinkReviewGetUserData succeeded. Optionally enrich with
      // getUserSubscriptionDataThinkReview so Current Plan / Valid To match the
      // new subscription endpoint exactly.
      let subscriptionData = null;
      try {
        subscriptionData = await CloudService.getUserSubscriptionData(email);
        dbgLog('Subscription data retrieved for popup:', {
          hasData: !!subscriptionData,
          type: subscriptionData?.userSubscriptionType,
          validTo: subscriptionData?.currentPlanValidTo
        });
      } catch (subError) {
        dbgWarn('Error getting subscription data in getUserDataWithSubscription:', subError);
      }

      // Effective values for popup display:
      // - subscriptionType: prefer subscriptionData.userSubscriptionType
      //   (Professional/Teams/Lite/Free), else fall back to ThinkReviewGetUserData.
      // - currentPlanValidTo: prefer subscriptionData.currentPlanValidTo, else raw.
      const effectiveSubscriptionType =
        (subscriptionData && subscriptionData.userSubscriptionType) ||
        data.subscriptionType ||
        'Free';

      const effectiveCurrentPlanValidTo =
        (subscriptionData && subscriptionData.currentPlanValidTo) ||
        data.currentPlanValidTo ||
        null;

      return {
        userExists: data.userExists || false,
        reviewCount: data.reviewCount || 0,
        todayReviewCount: data.todayReviewCount || 0,

        // Current plan / period end for popup (driven by getUserSubscriptionDataThinkReview when available)
        subscriptionType: effectiveSubscriptionType,
        currentPlanValidTo: effectiveCurrentPlanValidTo,

        // Legacy / additional fields from ThinkReviewGetUserData
        stripeSubscriptionType: data.stripeSubscriptionType || null,
        cancellationRequested: data.cancellationRequested || false,
        planInterval: data.planInterval || null,
        stripeCanceledDate: data.stripeCanceledDate || null,
        lastFeedbackPromptInteraction: data.lastFeedbackPromptInteraction || null,
        lastReviewDate: data.lastReviewDate || null,
        purchasedReviewCredits:
          typeof data.purchasedReviewCredits === 'number'
            ? data.purchasedReviewCredits
            : Number(data.purchasedReviewCredits) || 0,

        // Expose subscription payload in case callers need the extra flags
        userSubscriptionData: subscriptionData || null,
        isUserOnInitialTrial: subscriptionData?.isUserOnInitialTrial ?? false,
        initialTrialEndDate: subscriptionData?.initialTrialEndDate || null,
        cancellationRequestedActivePlan: subscriptionData?.cancellationRequestedActivePlan ?? false,
        userSubscriptionStatus: subscriptionData?.userSubscriptionStatus || null,
        enabledReviewAgents: Array.isArray(data.enabledReviewAgents) ? data.enabledReviewAgents : []
      };
    } catch (error) {
      dbgWarn('Error getting user data:', error);
      return {
        userExists: false,
        reviewCount: 0,
        todayReviewCount: 0,
        subscriptionType: 'Free',
        stripeSubscriptionType: null,
        currentPlanValidTo: null,
        cancellationRequested: false,
        planInterval: null,
        stripeCanceledDate: null,
        purchasedReviewCredits: 0,
        enabledReviewAgents: []
      };
    }
  }

  /**
   * Get user subscription data from the backend (getUserSubscriptionDataThinkReview).
   * @param {string} email - User email
   * @returns {Promise<Object>} - Subscription payload: isUserOnInitialTrial, userSubscriptionType, initialTrialEndDate?, userSubscriptionStatus?, currentPlanValidTo, cancellationRequestedActivePlan
   */
  static async getUserSubscriptionData(email) {
    dbgLog('Getting user subscription data for:', email ? `${email.slice(0, 3)}...` : 'none');

    if (!email) {
      dbgWarn('Cannot get subscription data: Missing email');
      return null;
    }

    try {
      const response = await CloudService.thinkReviewFetch(GET_USER_SUBSCRIPTION_DATA_URL, { email });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`HTTP error ${response.status}: ${errorText}`);
      }

      const data = await response.json();
      dbgLog('Subscription data retrieved:', data?.status);

      if (data.status === 'success') {
        return {
          isUserOnInitialTrial: data.isUserOnInitialTrial ?? false,
          userSubscriptionType: data.userSubscriptionType ?? 'Free',
          initialTrialEndDate: data.initialTrialEndDate ?? null,
          userSubscriptionStatus: data.userSubscriptionStatus ?? null,
          currentPlanValidTo: data.currentPlanValidTo ?? null,
          cancellationRequestedActivePlan: data.cancellationRequestedActivePlan ?? false
        };
      }

      dbgWarn('Invalid response from getUserSubscriptionData:', data);
      return null;
    } catch (error) {
      dbgWarn('Error getting subscription data:', error);
      return null;
    }
  }

  /**
   * Refresh user data from the server - lightweight method for syncing storage
   * @returns {Promise<Object>} - Promise that resolves with updated user data (reviewCount, todayReviewCount, lastReviewDate, lastFeedbackPromptInteraction)
   */
  static async refreshUserData() {
    dbgLog('Refreshing user data from server');
    
    try {
      // Get user email from storage
      const storageData = await new Promise((resolve) => {
        chrome.storage.local.get(['userData', 'user'], (result) => {
          resolve(result);
        });
      });
      
      let email = null;
      
      // Try to get email from userData first
      if (storageData.userData && storageData.userData.email) {
        email = storageData.userData.email;
        dbgLog('Using userData email:', email);
      } else if (storageData.user) {
        // Try to parse user data
        try {
          const parsedUser = JSON.parse(storageData.user);
          if (parsedUser && parsedUser.email) {
            email = parsedUser.email;
            dbgLog('Using parsed user email:', email);
          }
        } catch (parseError) {
          dbgWarn('Failed to parse user data:', parseError);
        }
      }
      
      if (!email) {
        throw new Error('User not logged in - no email found');
      }
      
      dbgLog('Fetching user data for email:', email);
      
      // Call GET_USER_DATA_URL endpoint
      const response = await CloudService.thinkReviewFetch(GET_USER_DATA_URL, {
        email,
        ...EXTENSION_VERSION_PAYLOAD
      });
      
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`HTTP error ${response.status}: ${errorText}`);
      }
      
      const data = await response.json();
      dbgLog('User data fetched successfully:', data);
      
      if (data.status === 'success') {
        return {
          reviewCount: data.reviewCount || 0,
          todayReviewCount: data.todayReviewCount || 0,
          monthReviewCount: Number(data.monthReviewCount) || 0,
          reviewQuota: data.reviewQuota && typeof data.reviewQuota === 'object' ? data.reviewQuota : null,
          lastReviewDate: data.lastReviewDate || null,
          lastFeedbackPromptInteraction: data.lastFeedbackPromptInteraction || null,
          purchasedReviewCredits:
            typeof data.purchasedReviewCredits === 'number'
              ? data.purchasedReviewCredits
              : Number(data.purchasedReviewCredits) || 0,
          enabledReviewAgents: Array.isArray(data.enabledReviewAgents) ? data.enabledReviewAgents : [],
          // Whether the account can still have a plan's first-period offer. The server decides.
          introOfferEligible: data.introOfferEligible === true
        };
      } else {
        throw new Error('Invalid response from server');
      }
    } catch (error) {
      dbgWarn('Error refreshing user data:', error);
      throw error;
    }
  }

  /**
   * Track user interaction with the review prompt
   * @param {string} email - User's email address
   * @param {string} action - The action taken ('submit', 'later', or 'never')
   * @param {number} [rating] - Optional rating if action is 'submit'
   * @param {string} [redirectUrl] - The URL user was redirected to if action is 'submit'
   * @returns {Promise<Object>} - Promise that resolves with the tracking result
   */
  static async trackReviewPromptInteraction(email, action, rating = null, redirectUrl = null) {
    dbgLog('Tracking review prompt interaction:', { email, action, rating, redirectUrl });
    
    try {
      if (!email) {
        throw new Error('Email is required');
      }

      if (!action) {
        throw new Error('Action is required');
      }

      if (!['submit', 'later', 'never'].includes(action)) {
        throw new Error('Invalid action type');
      }

      const payload = {
        email,
        action,
        metadata: {
          ...(rating && { rating }),
          ...(redirectUrl && { redirectUrl })
        }
      };

      dbgLog('Sending trackReviewPromptInteraction request:', payload);

      const response = await CloudService.thinkReviewFetch(TRACK_REVIEW_PROMPT_INTERACTION_URL, payload);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`HTTP error ${response.status}: ${errorText}`);
      }

      const data = await response.json();
      dbgLog('TrackReviewPromptInteraction response:', data);

      if (data.status === 'success') {
        return data;
      } else {
        throw new Error(data.message || 'Failed to track review prompt interaction');
      }

    } catch (error) {
      dbgWarn('Error tracking review prompt interaction:', error);
      throw error; // Re-throw so the caller can handle it
    }
  }

  /**
   * Get review prompt messages from Remote Config
   * @param {string} email - User's email for authentication
   * @returns {Promise<Object>} - { subtitle, question, rewardEnabled?, rewardMessage? }
   */
  static async getReviewPromptMessages(email) {
    dbgLog('Fetching review prompt messages:', { email });
    
    try {
      if (!email) {
        throw new Error('Email is required');
      }

      const payload = {
        email
      };

      dbgLog('Sending getReviewPromptMessages request:', payload);

      const response = await CloudService.thinkReviewFetch(GET_REVIEW_PROMPT_MESSAGES_URL, payload);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`HTTP error ${response.status}: ${errorText}`);
      }

      const data = await response.json();
      dbgLog('GetReviewPromptMessages response:', data);

      if (data.status === 'success' && data.subtitle && data.question) {
        return {
          subtitle: data.subtitle,
          question: data.question,
          rewardEnabled: data.rewardEnabled === true,
          rewardMessage: typeof data.rewardMessage === 'string' ? data.rewardMessage : ''
        };
      } else {
        throw new Error('Invalid response format from getReviewPromptMessages');
      }
    } catch (error) {
      dbgWarn('Error fetching review prompt messages:', error);
      throw error;
    }
  }

  /**
   * Submit extension review-prompt feedback (step 1 of store review flow)
   * @param {string} email
   * @param {string} feedback
   * @param {Object} [options]
   * @param {string} [options.source]
   * @param {'chrome'|'firefox'|null} [options.browser]
   * @returns {Promise<{ status: string, feedbackId: string }>}
   */
  static async submitExtensionFeedback(email, feedback, options = {}) {
    dbgLog('Submitting extension feedback:', { email, feedbackLength: feedback?.length });

    if (!email) {
      throw new Error('Email is required');
    }
    if (!feedback || typeof feedback !== 'string' || !feedback.trim()) {
      throw new Error('Feedback is required');
    }

    const payload = {
      email,
      feedback: feedback.trim(),
      source: options.source || 'extension_review_prompt',
      ...(options.browser ? { browser: options.browser } : {})
    };

    const response = await CloudService.thinkReviewFetch(SUBMIT_EXTENSION_FEEDBACK_URL, payload);

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`HTTP error ${response.status}: ${errorText}`);
    }

    const data = await response.json();
    dbgLog('SubmitExtensionFeedback response:', data);

    if (data.status === 'success' && data.feedbackId) {
      return data;
    }
    throw new Error(data.message || 'Failed to submit extension feedback');
  }

  /**
   * Get daily-limit upgrade prompt configuration from Remote Config (via cloud function).
   * @param {string} email - User's email for authentication
   * @returns {Promise<Object>} - { prompt, allowDiscounts, plans[], creditPacks[], promotionalMessage?, rewardsCta? }
   */
  static async getUpgradePromptConfig(email) {
    dbgLog('Fetching upgrade prompt config');

    if (!email) {
      throw new Error('Email is required');
    }

    const response = await CloudService.thinkReviewFetch(GET_UPGRADE_PROMPT_CONFIG_URL, { email });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`HTTP error ${response.status}: ${errorText}`);
    }

    const data = await response.json();
    dbgLog('GetUpgradePromptConfig response:', {
      status: data.status,
      planCount: Array.isArray(data.plans) ? data.plans.length : 0,
      creditPackCount: Array.isArray(data.creditPacks) ? data.creditPacks.length : 0,
      hasRewardsCta: Boolean(data.rewardsCta?.enabled)
    });

    if (data.status !== 'success') {
      throw new Error('Invalid response format from getUpgradePromptConfig');
    }
    if (!Array.isArray(data.plans) && !Array.isArray(data.creditPacks)) {
      throw new Error('Invalid response format from getUpgradePromptConfig');
    }

    const rewardsCta =
      data.rewardsCta &&
      data.rewardsCta.enabled === true &&
      typeof data.rewardsCta.label === 'string' &&
      data.rewardsCta.label.trim() &&
      typeof data.rewardsCta.url === 'string' &&
      data.rewardsCta.url.trim()
        ? {
            enabled: true,
            label: data.rewardsCta.label.trim(),
            description:
              typeof data.rewardsCta.description === 'string'
                ? data.rewardsCta.description.trim()
                : '',
            url: data.rewardsCta.url.trim()
          }
        : null;

    return {
      prompt: data.prompt || {},
      allowDiscounts: data.allowDiscounts !== false,
      plans: Array.isArray(data.plans) ? data.plans : [],
      creditPacks: filterValidCreditPacks(data.creditPacks),
      promotionalMessage: typeof data.promotionalMessage === 'string' ? data.promotionalMessage : '',
      rewardsCta,
      userPlan: typeof data.userPlan === 'string' ? data.userPlan.trim().toLowerCase() : null,
      limitScreens:
        data.limitScreens && typeof data.limitScreens === 'object' && !Array.isArray(data.limitScreens)
          ? data.limitScreens
          : null,
      remoteConfigApplied: data.remoteConfigApplied === true
    };
  }

  /**
   * News banner for integrated review panel (Remote Config via cloud function).
   * @returns {Promise<{ message: string, version: string, ctaTitle: string|null, ctaUrl: string|null }|null>}
   */
  static async fetchNewsMessageThinkReview() {
    dbgLog('Fetching ThinkReview news message');
    // The banner loads in the background, so a slow cold start can wait; 2.5s aborted dozens of fetches a day.
    const TIMEOUT_MS = 8000;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await CloudService.thinkReviewFetch(
        FETCH_NEWS_MESSAGE_THINKREVIEW_URL,
        {},
        { signal: controller.signal }
      );

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`HTTP error ${response.status}: ${errorText}`);
      }

      const data = await response.json();
      dbgLog('fetchNewsMessageThinkReview response:', { status: data.status, hasNews: !!data.news });

      if (data.status !== 'success') {
        return null;
      }

      const news = data.news;
      if (!news || typeof news !== 'object') {
        return null;
      }

      const message = typeof news.message === 'string' ? news.message.trim() : '';
      const version = news.version != null ? String(news.version).trim() : '';
      if (!message || !version) {
        return null;
      }

      const safeHttpUrl = (u) => {
        if (typeof u !== 'string' || !u.trim()) return null;
        const t = u.trim();
        try {
          const parsed = new URL(t);
          if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return t;
        } catch (_) {
          /* ignore */
        }
        return null;
      };

      let ctaUrl = safeHttpUrl(news.ctaUrl);
      if (!ctaUrl && typeof news.url === 'string') {
        ctaUrl = safeHttpUrl(news.url);
      }

      let ctaTitle = typeof news.ctaTitle === 'string' ? news.ctaTitle.trim().slice(0, 120) : '';
      if (ctaUrl) {
        if (!ctaTitle) ctaTitle = 'Learn more';
      } else {
        ctaTitle = null;
      }

      return {
        message,
        version: version.slice(0, 64),
        ctaTitle,
        ctaUrl
      };
    } catch (error) {
      // A timed-out banner fetch just means no banner this time; only report real failures.
      if (error?.name === 'AbortError') {
        dbgLog('ThinkReview news message fetch timed out');
      } else {
        dbgWarn('Error fetching ThinkReview news message:', error);
      }
      return null;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Cancel user subscription
   * @returns {Promise<Object>} - Response from the backend with cancellation result
   */
  static async cancelSubscription() {
    dbgLog('Cancelling subscription');
    
    try {
      // Get user data from storage
      const storageData = await new Promise((resolve) => {
        chrome.storage.local.get(['userData', 'user'], (result) => {
          resolve(result);
        });
      });
      
      let userData = storageData.userData;
      let email = null;
      
      // If userData exists, use it
      if (userData && userData.email) {
        email = userData.email;
        dbgLog('Using userData email for cancellation:', email);
      } else if (storageData.user) {
        // If userData doesn't exist but user does, try to parse it
        try {
          const parsedUser = JSON.parse(storageData.user);
          if (parsedUser && parsedUser.email) {
            email = parsedUser.email;
            userData = parsedUser;
            dbgLog('Using parsed user email for cancellation:', email);
          }
        } catch (parseError) {
          dbgWarn('Failed to parse user data:', parseError);
        }
      }
      
      if (!email) {
        dbgWarn('Cannot cancel subscription: No user data in storage');
        throw new Error('User not authenticated');
      }
      
      dbgLog('Cancelling subscription for user:', { email });
      
      const response = await CloudService.thinkReviewFetch(CANCEL_SUBSCRIPTION_URL, { email });
      
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`HTTP error ${response.status}: ${errorText}`);
      }
      
      const data = await response.json();
      dbgLog('Subscription cancelled successfully:', data);
      
      return data;
    } catch (error) {
      dbgWarn('Error cancelling subscription:', error);
      throw error;
    }
  }

  /**
   * Track custom GitLab domain for a user
   * @param {string} domain - The custom domain to track
   * @param {string} action - Action type: 'add' or 'remove'
   * @returns {Promise<Object>} - Response from the backend with tracking result
   */
  static async trackCustomDomains(domain, action = 'add') {
    dbgLog('Tracking custom domain:', { domain, action });
    
    try {
      // Get user data from storage
      const storageData = await new Promise((resolve) => {
        chrome.storage.local.get(['userData', 'user'], (result) => {
          resolve(result);
        });
      });
      
      let userData = storageData.userData;
      let email = null;
      
      // If userData exists, use it
      if (userData && userData.email) {
        email = userData.email;
        dbgLog('Using userData email for domain tracking:', email);
      } else if (storageData.user) {
        // If userData doesn't exist but user does, try to parse it
        try {
          const parsedUser = JSON.parse(storageData.user);
          if (parsedUser && parsedUser.email) {
            email = parsedUser.email;
            userData = parsedUser;
            dbgLog('Using parsed user email for domain tracking:', email);
          }
        } catch (parseError) {
          dbgWarn('Failed to parse user data:', parseError);
        }
      }
      
      if (!email) {
        dbgWarn('Cannot track custom domain: No user data in storage');
        throw new Error('User not authenticated');
      }
      
      dbgLog('Tracking custom domain for user:', { email, domain, action });
      
      const response = await CloudService.thinkReviewFetch(TRACK_CUSTOM_DOMAINS_URL, {
        email,
        domain,
        action
      });
      
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`HTTP error ${response.status}: ${errorText}`);
      }
      
      const data = await response.json();
      dbgLog('Custom domain tracked successfully:', data);
      
      return data;
    } catch (error) {
      dbgWarn('Error tracking custom domain:', error);
      throw error;
    }
  }

  /**
   * Store layout settings for a user to Firestore (Users_Reviews/{userId}/Settings/layoutSettings).
   * @param {Object} settings - Layout settings { triggerMode, buttonPosition, panelMode, sidebarSide }
   * @returns {Promise<Object>} Response from the backend
   */
  static async storeLayoutSettings(settings) {
    dbgLog('Storing layout settings:', settings);

    try {
      const storageData = await new Promise((resolve) => {
        chrome.storage.local.get(['userData', 'user'], (result) => {
          resolve(result);
        });
      });

      let email = null;

      if (storageData.userData && storageData.userData.email) {
        email = storageData.userData.email;
      } else if (storageData.user) {
        try {
          const parsedUser = JSON.parse(storageData.user);
          if (parsedUser && parsedUser.email) {
            email = parsedUser.email;
          }
        } catch (parseError) {
          dbgWarn('Failed to parse user data:', parseError);
        }
      }

      if (!email) {
        dbgWarn('Cannot store layout settings: No user data in storage');
        throw new Error('User not authenticated');
      }

      const response = await CloudService.thinkReviewFetch(STORE_LAYOUT_SETTINGS_URL, { email, settings });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`HTTP error ${response.status}: ${errorText}`);
      }

      const data = await response.json();
      dbgLog('Layout settings stored successfully:', data);

      return data;
    } catch (error) {
      dbgWarn('Error storing layout settings:', error);
      throw error;
    }
  }

  /**
   * Log Azure DevOps (on-prem) server version check to the user's Settings/azure-info in the cloud.
   * Call only after a fresh version detection (when local storage had no valid azureOnPremise* fields).
   * @param {string} origin - e.g. window.location.origin
   * @param {string} version - Detected version display string
   * @param {string} [collection] - Collection/organization path segment
   * @param {string|null} [azureOnPremiseApiVersion] - API version (e.g. '7.1')
   * @param {string|null} [azureOnPremiseVersion] - Azure DevOps server version label (e.g. 'Azure DevOps Server 2022 Update 1')
   * @returns {Promise<Object>} Response from the backend
   */
  static async trackAzureDevOpsVersion(origin, version, collection = null, azureOnPremiseApiVersion = null, azureOnPremiseVersion = null) {
    dbgLog('Tracking Azure DevOps version:', { origin, version, collection, azureOnPremiseApiVersion, azureOnPremiseVersion });
    try {
      const storageData = await new Promise((resolve) => {
        chrome.storage.local.get(['userData', 'user'], (result) => resolve(result));
      });
      let email = null;
      if (storageData.userData && storageData.userData.email) {
        email = storageData.userData.email;
      } else if (storageData.user) {
        try {
          const parsed = JSON.parse(storageData.user);
          if (parsed && parsed.email) email = parsed.email;
        } catch (e) {
          dbgWarn('Failed to parse stored user data:', e);
        }
      }
      if (!email) {
        dbgWarn('Cannot log Azure DevOps version: No user data in storage');
        return null;
      }
      const payload = { email, origin, version, collection };
      if (azureOnPremiseApiVersion != null) payload.azureOnPremiseApiVersion = azureOnPremiseApiVersion;
      if (azureOnPremiseVersion != null) payload.azureOnPremiseVersion = azureOnPremiseVersion;
      const response = await CloudService.thinkReviewFetch(LOG_AZURE_DEVOPS_VERSION_URL, payload);
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`HTTP error ${response.status}: ${errorText}`);
      }
      const data = await response.json();
      dbgLog('Azure DevOps version logged to cloud:', data);
      return data;
    } catch (err) {
      dbgWarn('Error logging Azure DevOps version to cloud (non-critical):', err);
      return null;
    }
  }

  /**
   * Track Ollama configuration
   * @param {boolean} enabled - Whether Ollama is enabled
   * @param {Object} config - Ollama configuration (url, model)
   * @returns {Promise<Object>} - Response from the backend
   */
  static async trackOllamaConfig(enabled, config = null) {
    dbgLog('Tracking Ollama config:', { enabled, config });
    
    const TRACK_OLLAMA_CONFIG_URL = 'https://us-central1-thinkgpt.cloudfunctions.net/trackOllamaConfigThinkReview';
    
    try {
      // Get user data from storage
      const storageData = await new Promise((resolve) => {
        chrome.storage.local.get(['userData', 'user'], (result) => {
          resolve(result);
        });
      });
      
      let userData = storageData.userData;
      let email = null;
      
      // If userData exists, use it
      if (userData && userData.email) {
        email = userData.email;
        dbgLog('Using userData email for Ollama config tracking:', email);
      } else if (storageData.user) {
        // If userData doesn't exist but user does, try to parse it
        try {
          const parsedUser = JSON.parse(storageData.user);
          if (parsedUser && parsedUser.email) {
            email = parsedUser.email;
            userData = parsedUser;
            dbgLog('Using parsed user email for Ollama config tracking:', email);
          }
        } catch (parseError) {
          dbgWarn('Failed to parse user data:', parseError);
        }
      }
      
      if (!email) {
        dbgWarn('Cannot track Ollama config: No user data in storage');
        throw new Error('User not authenticated');
      }
      
      dbgLog('Tracking Ollama config for user:', { email, enabled, config });
      
      const response = await CloudService.thinkReviewFetch(TRACK_OLLAMA_CONFIG_URL, {
        email,
        enabled,
        config
      });
      
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`HTTP error ${response.status}: ${errorText}`);
      }
      
      const data = await response.json();
      dbgLog('Ollama config tracked successfully:', data);
      
      return data;
    } catch (error) {
      dbgWarn('Error tracking Ollama config:', error);
      throw error;
    }
  }

  /**
   * Submit feedback for a review or conversation
   * @param {string} email - User's email (required)
   * @param {string} type - Document type: 'conversation' or 'codereview' (required)
   * @param {string} aiResponse - AI response text to query conversation document (required when type is 'conversation')
   * @param {string} mrUrl - MR URL to query code review document (required when type is 'codereview')
   * @param {string} rating - Feedback rating: 'thumbs_up' or 'thumbs_down' (required)
   * @param {string} [additionalFeedback] - Additional feedback text (optional, only for thumbs_down)
   * @returns {Promise<Object>} - Response from the backend
   */
  static async submitReviewFeedback(email, type, aiResponse, mrUrl, rating, additionalFeedback = null) {
    dbgLog('Submitting review feedback:', { 
      email, 
      type,
      hasAiResponse: !!aiResponse,
      hasMrUrl: !!mrUrl,
      rating 
    });
    
    if (!email) {
      dbgWarn('Cannot submit feedback: Missing email');
      throw new Error('Email is required');
    }

    if (!type || (type !== 'conversation' && type !== 'codereview')) {
      dbgWarn('Cannot submit feedback: Invalid type');
      throw new Error('Type must be "conversation" or "codereview"');
    }

    if (type === 'codereview' && !mrUrl) {
      dbgWarn('Cannot submit feedback: Missing mrUrl for codereview type');
      throw new Error('mrUrl is required for codereview type');
    }

    if (type === 'conversation' && !aiResponse) {
      dbgWarn('Cannot submit feedback: Missing aiResponse for conversation type');
      throw new Error('aiResponse is required for conversation type');
    }

    if (!rating || (rating !== 'thumbs_up' && rating !== 'thumbs_down')) {
      dbgWarn('Cannot submit feedback: Invalid rating');
      throw new Error('Rating must be "thumbs_up" or "thumbs_down"');
    }

    try {
      const payload = {
        email,
        type,
        rating,
        additionalFeedback: rating === 'thumbs_down' ? (additionalFeedback || null) : null
      };

      // Add aiResponse or mrUrl based on type
      if (type === 'conversation') {
        payload.aiResponse = aiResponse;
      } else if (type === 'codereview') {
        payload.mrUrl = mrUrl;
      }

      dbgLog('Sending feedback request:', payload);

      const response = await CloudService.thinkReviewFetch(SUBMIT_REVIEW_FEEDBACK_URL, payload);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`HTTP error ${response.status}: ${errorText}`);
      }

      const data = await response.json();
      dbgLog('Feedback submitted successfully:', data);

      return data;
    } catch (error) {
      dbgWarn('Error submitting feedback:', error);
      throw error;
    }
  }

  /**
   * Post a conversation comment on the current PR/MR using the user's stored PAT.
   * @param {string} email
   * @param {string} mrUrl
   * @param {string} body - Markdown comment body
   * @returns {Promise<{status: string, code?: string, htmlUrl?: string|null, platform?: string, message?: string}>}
   */
  static async postPrComment(email, mrUrl, body) {
    dbgLog('Posting PR comment:', { email, hasMrUrl: !!mrUrl, bodyLength: (body || '').length });

    if (!email) {
      throw new Error('Email is required');
    }
    if (!mrUrl) {
      throw new Error('mrUrl is required');
    }
    if (body == null || !String(body).trim()) {
      throw new Error('Comment body is required');
    }

    const response = await CloudService.thinkReviewFetch(POST_PR_COMMENT_URL, {
      email,
      mrUrl,
      body: String(body),
      ...EXTENSION_VERSION_PAYLOAD,
    });

    let data = null;
    try {
      data = await response.json();
    } catch (_) {
      data = null;
    }

    if (!response.ok) {
      // Prefer structured error codes from the cloud function for UI branching.
      if (data && data.code) {
        return data;
      }
      const fallbackMessage =
        (data && data.message) || `HTTP error ${response.status}`;
      throw new Error(fallbackMessage);
    }

    dbgLog('PR comment posted successfully:', data);
    return data || { status: 'success' };
  }
}
