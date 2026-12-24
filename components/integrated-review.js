(() => {
const panelVersion = chrome.runtime.getManifest().version;
if (globalThis.__thinkReviewPanelVersion === panelVersion) return;
// integrated-review.js
// Component for displaying code review results directly in GitLab MR page
// Debug toggle: set to false to disable console logs in production
// Check if DEBUG already exists to avoid conflicts
if (typeof DEBUG === 'undefined') {
  var DEBUG = false;
}

// Show a "still running in the cloud" note after typical small reviews should have finished.
const LOADER_LONG_WAIT_MS = 2 * 60 * 1000;
// PRs this size or larger often take minutes; set expectations before the cloud call.
const LOADER_LARGE_PATCH_BYTES = 100 * 1024;
// Cycle fetching → analyzing → generating so the loader is not static.
const LOADER_STAGE_INTERVAL_MS = 2 * 1000;

// Logger functions - loaded dynamically to avoid module import issues in content scripts
// Provide fallback functions immediately, then upgrade when logger loads
// Check if variables already exist to avoid redeclaration errors
if (typeof dbgLog === 'undefined') {
  var dbgLog = (...args) => { if (DEBUG) console.log('[IntegratedReview]', ...args); };
}
if (typeof dbgWarn === 'undefined') {
  var dbgWarn = (...args) => { if (DEBUG) console.warn('[IntegratedReview]', ...args); };
}
if (typeof dbgError === 'undefined') {
  var dbgError = (...args) => { if (DEBUG) console.error('[IntegratedReview]', ...args); };
}

if (typeof isAzureDevOpsServicesHost === 'undefined') {
  var isAzureDevOpsServicesHost = (hostname) => {
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    return host === 'dev.azure.com'
      || host.endsWith('.dev.azure.com')
      || host === 'visualstudio.com'
      || host.endsWith('.visualstudio.com');
  };
}

// Initialize logger functions with dynamic import
(async () => {
  try {
    // Use chrome.runtime.getURL for content scripts (same pattern as other dynamic imports)
    const loggerModule = await import(chrome.runtime.getURL('utils/logger.js'));
    // Upgrade to use the real logger functions
    dbgLog = loggerModule.dbgLog;
    dbgWarn = loggerModule.dbgWarn;
    dbgError = loggerModule.dbgError;
    const hostsModule = await import(chrome.runtime.getURL('utils/azure-devops-hosts.js'));
    isAzureDevOpsServicesHost = hostsModule.isAzureDevOpsServicesHost;
  } catch (error) {
    // Keep using fallback functions if logger fails to load
    dbgWarn('Failed to load logger module, using console fallback:', error);
  }
})();

let ollamaBrowserExtensionCorsMessageModulePromise = null;
let ollamaCorsHelpModuleVersionLoaded = null;
function getOllamaBrowserExtensionCorsMessageModule() {
  const ver =
    (typeof chrome !== 'undefined' && chrome.runtime?.getManifest?.()?.version) || '0';
  if (ollamaCorsHelpModuleVersionLoaded !== ver) {
    ollamaBrowserExtensionCorsMessageModulePromise = null;
    ollamaCorsHelpModuleVersionLoaded = ver;
  }
  const url = `${chrome.runtime.getURL('components/ollama-browser-extension-cors-message.js')}?v=${encodeURIComponent(ver)}`;
  return (ollamaBrowserExtensionCorsMessageModulePromise ??= import(url));
}

// Import the CSS for the integrated review panel
const cssURL = chrome.runtime.getURL('components/integrated-review.css');
const linkElement = document.createElement('link');
linkElement.rel = 'stylesheet';
linkElement.href = cssURL;
document.head.appendChild(linkElement);

// Import review prompt CSS
const reviewPromptCssURL = chrome.runtime.getURL('components/review-prompt/review-prompt.css');
const reviewPromptLinkElement = document.createElement('link');
reviewPromptLinkElement.rel = 'stylesheet';
reviewPromptLinkElement.href = reviewPromptCssURL;
document.head.appendChild(reviewPromptLinkElement);

// Import item copy button CSS
const itemCopyButtonCssURL = chrome.runtime.getURL('components/utils/item-copy-button.css');
const itemCopyButtonLinkElement = document.createElement('link');
itemCopyButtonLinkElement.rel = 'stylesheet';
itemCopyButtonLinkElement.href = itemCopyButtonCssURL;
document.head.appendChild(itemCopyButtonLinkElement);

// Import post-comment button CSS
const itemPostCommentCssURL = chrome.runtime.getURL('components/utils/item-post-comment-button.css');
const itemPostCommentLinkElement = document.createElement('link');
itemPostCommentLinkElement.rel = 'stylesheet';
itemPostCommentLinkElement.href = itemPostCommentCssURL;
document.head.appendChild(itemPostCommentLinkElement);

// Formatting utils
let markdownToHtml = null;
let markdownToSummaryHtml = null;
let preprocessAIResponse = null;
let applySimpleSyntaxHighlighting = null;
let setupCopyHandler = null;

// Copy button utils
let createCopyButton = null;
let copyItemContent = null;
let attachCopyButtonToItem = null;
let attachPostCommentButtonToItem = null;

// Store current review data for copy-all functionality
let currentReviewData = null;

// Badge utils
let createNewBadge = null;
// Cache the badge module loading promise to avoid repeated imports
const badgeModulePromise = (async () => {
  try {
    const module = await import(chrome.runtime.getURL('components/utils/new-badge.js'));
    createNewBadge = module.createNewBadge;
    dbgLog('Badge utils loaded');
    return module;
  } catch (e) {
    dbgWarn('Failed to load badge utils', e);
    return null;
  }
})();

async function initFormattingUtils() {
  try {
    const module = await import(chrome.runtime.getURL('components/utils/formatting.js'));
    markdownToHtml = module.markdownToHtml;
    markdownToSummaryHtml = module.markdownToSummaryHtml;
    preprocessAIResponse = module.preprocessAIResponse;
    applySimpleSyntaxHighlighting = module.applySimpleSyntaxHighlighting;
    setupCopyHandler = module.setupCopyHandler;
    // Copy handler is attached to panel root when panel is created (avoids document-level listener and improves perf on diff pages)
    dbgLog('Formatting utils loaded');
  } catch (e) {
    dbgWarn('Failed to load formatting utils', e);
  }
}

let showCopySuccessFeedback = null;
let showCopyErrorFeedback = null;

async function initCopyButtonUtils() {
  try {
    const module = await import(chrome.runtime.getURL('components/utils/item-copy-button.js'));
    createCopyButton = module.createCopyButton;
    copyItemContent = module.copyItemContent;
    attachCopyButtonToItem = module.attachCopyButtonToItem;
    showCopySuccessFeedback = module.showCopySuccessFeedback;
    showCopyErrorFeedback = module.showCopyErrorFeedback;
    dbgLog('Copy button utils loaded');
  } catch (e) {
    dbgWarn('Failed to load copy button utils', e);
  }

  try {
    const postModule = await import(chrome.runtime.getURL('components/utils/item-post-comment-button.js'));
    attachPostCommentButtonToItem = postModule.attachPostCommentButtonToItem;
    dbgLog('Post comment button utils loaded');
  } catch (e) {
    dbgWarn('Failed to load post comment button utils', e);
  }
}

// Badge utils are initialized via cached promise above
// The promise is already being resolved, we just need to wait for it when needed

const formattingReady = initFormattingUtils();
initCopyButtonUtils();
// Badge utils loading is handled by the cached promise, no separate init needed

// Review prompt instance
let reviewPrompt = null;

// Make it accessible globally for debugging
window.reviewPrompt = null;

// Make enhanced loader functions globally accessible
window.startEnhancedLoader = startEnhancedLoader;
window.stopEnhancedLoader = stopEnhancedLoader;
window.updateLoaderStage = updateLoaderStage;
window.showLoaderLargePatchHint = showLoaderLargePatchHint;

// Initialize review prompt component
async function initReviewPromptComponent() {
  try {
    // Dynamic import to avoid module loading issues
    const module = await import(chrome.runtime.getURL('components/review-prompt/review-prompt.js'));
    reviewPrompt = new module.ReviewPrompt({
      threshold: 5, // Show prompt after 5 total reviews
      chromeStoreUrl: 'https://chromewebstore.google.com/detail/thinkreview-ai-code-revie/bpgkhgbchmlmpjjpmlaiejhnnbkdjdjn/reviews',
      firefoxStoreUrl: 'https://addons.mozilla.org/firefox/addon/thinkreview-code-review/reviews/',
      feedbackUrl: 'https://thinkreview.dev/extension-feedback.html'
    });
    reviewPrompt.init('review-prompt-container');
    window.reviewPrompt = reviewPrompt; // Make accessible globally
    dbgLog('Review prompt component initialized with total review threshold of 5');
  } catch (error) {
    dbgWarn('Failed to initialize review prompt component:', error);
  }
}

// Initialize the review prompt component
initReviewPromptComponent();

// In-flight guard so overlapping callers (e.g. the post-review timeout firing
// while toggleReviewPanel is also awaiting the same check) share one refresh
// instead of issuing duplicate REFRESH_USER_DATA_STORAGE network round-trips.
let _maybeShowReviewPromptInFlight = null;

/**
 * Refresh user data and show the store feedback prompt only when the
 * integrated panel is open and eligibility conditions are met.
 */
async function maybeShowReviewPrompt() {
  if (_maybeShowReviewPromptInFlight) {
    return _maybeShowReviewPromptInFlight;
  }

  _maybeShowReviewPromptInFlight = (async () => {
    if (!reviewPrompt) return;

    const panel = document.getElementById('gitlab-mr-integrated-review');
    if (!panel || panel.classList.contains('thinkreview-panel-minimized-to-button')) {
      return;
    }

    try {
      const refreshResponse = await chrome.runtime.sendMessage({
        type: 'REFRESH_USER_DATA_STORAGE'
      });

      if (refreshResponse.status === 'success') {
        dbgLog('User data refreshed before feedback check:', {
          hasEmail: !!refreshResponse.data?.email,
          todayReviewCount: refreshResponse.data?.todayReviewCount
        });
      } else {
        dbgWarn('Failed to refresh user data:', refreshResponse.error);
      }

      await reviewPrompt.checkAndShow();
    } catch (error) {
      dbgWarn('Error checking review prompt:', error);
    }
  })();

  try {
    await _maybeShowReviewPromptInFlight;
  } finally {
    _maybeShowReviewPromptInFlight = null;
  }
}

window.maybeShowReviewPrompt = maybeShowReviewPrompt;

function hideReviewPromptWhilePanelClosed() {
  if (reviewPrompt) {
    reviewPrompt.hideWhilePanelClosed();
  } else if (window.reviewPrompt) {
    window.reviewPrompt.hideWhilePanelClosed();
  }
}

// Conversation history
let conversationHistory = [];
let currentPatchContent = '';

/**
 * Clears stored patch content, conversation history, and review panel UI.
 * Intended when navigating from one PR/MR to another (not when leaving for a non-PR page).
 * Resets visibility so a manual ThinkReview open runs fetch for the new PR.
 */
function clearPatchContentAndHistory() {
  currentPatchContent = '';
  conversationHistory = [];
  currentReviewData = null;
  stopEnhancedLoader();

  const chatLog = document.getElementById('chat-log');
  if (chatLog) {
    chatLog.replaceChildren();
  }

  const elementsToHide = [
    'review-loading',
    'review-content',
    'review-error',
    'review-azure-token-error',
    'review-bitbucket-token-error',
    'review-login-prompt',
    'review-patch-size-banner',
  ];

  elementsToHide.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.classList.add('gl-hidden');
  });

  const reviewScrollMain = document.getElementById('review-scroll-main');
  if (reviewScrollMain) reviewScrollMain.classList.remove('gl-hidden');

  dbgLog('Cleared patch content, conversation history, and review panel state for new PR');
}

// Expose for content.js when switching to a different PR URL
window.clearPatchContentAndHistory = clearPatchContentAndHistory;

// Enhanced loader functionality
let loaderStageInterval = null;
let loaderLongWaitTimeout = null;
let loaderPatchExceedsLargeThreshold = false;
let currentLoaderStage = 0;
const loaderStages = ['fetching', 'analyzing', 'generating'];

function syncLoaderStatusNotes() {
  const notes = document.getElementById('loader-status-notes');
  if (!notes) return;
  const hasVisible = [...notes.querySelectorAll('p')].some((p) => !p.classList.contains('gl-hidden'));
  notes.classList.toggle('gl-hidden', !hasVisible);
}

function hideLoaderLongWaitMessage() {
  const el = document.getElementById('loader-long-wait-message');
  if (el) el.classList.add('gl-hidden');
  syncLoaderStatusNotes();
}

function hideLoaderLargePatchMessage() {
  const el = document.getElementById('loader-large-patch-message');
  if (el) el.classList.add('gl-hidden');
  syncLoaderStatusNotes();
}

function countPatchChangeLines(patchContent) {
  if (typeof patchContent !== 'string' || !patchContent) return 0;
  return patchContent.match(/^[+-](?![+-])/gm)?.length ?? 0;
}

function showLoaderLargePatchHint(patchContent) {
  const el = document.getElementById('loader-large-patch-message');
  const patchLength = typeof patchContent === 'string' ? patchContent.length : Number(patchContent);
  if (!el || !Number.isFinite(patchLength) || patchLength < LOADER_LARGE_PATCH_BYTES) {
    loaderPatchExceedsLargeThreshold = false;
    hideLoaderLargePatchMessage();
    return;
  }
  loaderPatchExceedsLargeThreshold = true;
  const sizeKb = Math.max(1, Math.round(patchLength / 1024));
  const changeLines = typeof patchContent === 'string' ? countPatchChangeLines(patchContent) : 0;
  const sizeLabel = changeLines > 0
    ? `${sizeKb} KB, about ${changeLines.toLocaleString()} changed lines`
    : `${sizeKb} KB`;
  el.textContent = `This pull request is quite large (${sizeLabel}), so the review may take a little longer.`;
  el.classList.remove('gl-hidden');
  syncLoaderStatusNotes();
}

/**
 * Starts the enhanced loader with progressive stages
 */
function startEnhancedLoader() {
  const loader = document.getElementById('review-loading');
  if (!loader || !loader.classList.contains('enhanced-loader')) return;
  
  // Reset to first stage
  currentLoaderStage = 0;
  updateLoaderStage('fetching');

  if (loaderStageInterval) {
    clearInterval(loaderStageInterval);
    loaderStageInterval = null;
  }
  if (loaderLongWaitTimeout) {
    clearTimeout(loaderLongWaitTimeout);
    loaderLongWaitTimeout = null;
  }
  hideLoaderLongWaitMessage();
  hideLoaderLargePatchMessage();
  loaderPatchExceedsLargeThreshold = false;
  loaderLongWaitTimeout = setTimeout(() => {
    loaderLongWaitTimeout = null;
    if (loaderPatchExceedsLargeThreshold) return;
    const messageEl = document.getElementById('loader-long-wait-message');
    if (messageEl) messageEl.classList.remove('gl-hidden');
    syncLoaderStatusNotes();
  }, LOADER_LONG_WAIT_MS);
  
  // Start progressive stage updates
  loaderStageInterval = setInterval(() => {
    if (currentLoaderStage < loaderStages.length - 1) {
      currentLoaderStage++;
      updateLoaderStage(loaderStages[currentLoaderStage]);
    }
  }, LOADER_STAGE_INTERVAL_MS);
}

/**
 * Updates the loader to show a specific stage
 * @param {string} stage - The stage to show ('fetching', 'analyzing', 'generating')
 */
function updateLoaderStage(stage) {
  const stages = document.querySelectorAll('.loader-stage');
  const progressText = document.querySelector('.progress-text');
  
  stages.forEach((stageElement, index) => {
    const stageName = stageElement.dataset.stage;
    
    // Remove all active/completed classes
    stageElement.classList.remove('active', 'completed');
    
    if (stageName === stage) {
      stageElement.classList.add('active');
    } else if (loaderStages.indexOf(stageName) < loaderStages.indexOf(stage)) {
      stageElement.classList.add('completed');
    }
  });
  
  // Update progress text based on stage
  const progressTexts = {
    'fetching': 'Retrieving PR code changes...',
    'analyzing': 'Analyzing code structure and patterns...',
    'generating': 'Generating comprehensive review feedback...'
  };
  
  if (progressText && progressTexts[stage]) {
    progressText.textContent = progressTexts[stage];
  }
}

/**
 * Stops the enhanced loader and cleans up intervals
 */
function stopEnhancedLoader() {
  if (loaderStageInterval) {
    clearInterval(loaderStageInterval);
    loaderStageInterval = null;
  }
  if (loaderLongWaitTimeout) {
    clearTimeout(loaderLongWaitTimeout);
    loaderLongWaitTimeout = null;
  }
  hideLoaderLongWaitMessage();
  hideLoaderLargePatchMessage();
}

/**
 * Preprocesses AI responses to clean up common formatting issues
 * @param {string} response - Raw AI response text
 * @returns {string} - Cleaned response text
 */
// moved to utils/formatting.js

/**
 * Simple Markdown to HTML converter for basic formatting
 * @param {string} markdown - Markdown text to convert
 * @returns {string} - HTML string
 */
// moved to utils/formatting.js

// copy handler moved to utils/formatting.js and initialized in initFormattingUtils()

// applySimpleSyntaxHighlighting is provided by utils/formatting.js via dynamic import

// Toggle button removed as per user request - using only the arrow down button and ThinkReview button

/**
 * Creates and injects the integrated review panel into the GitLab MR page
 * @param {string} patchUrl - URL to the patch file
 * @returns {Promise<HTMLElement>} - The injected review panel element
 */
async function createIntegratedReviewPanel(patchUrl) {
  // Load refresh icon from centralized icons.js (use extension URL for content script context)
  const iconsModule = await import(chrome.runtime.getURL('assets/icons.js'));
  const refreshIconSvg = iconsModule.REFRESH_ICON_SVG;
  const settingsIconSvg = iconsModule.SETTINGS_ICON_SVG;
  const githubIconSvg = iconsModule.GITHUB_ICON_SVG;
  const starIconSvg = iconsModule.STAR_ICON_SVG;
  // Get logo URL
  const logoUrl = chrome.runtime.getURL('images/icon128.png');
  // Create the container for the review panel
  const container = document.createElement('div');
  container.id = 'gitlab-mr-integrated-review';
  container.className = 'thinkreview-panel-container thinkreview-panel-minimized-to-button';
  
  // Create the panel with unique styling classes to prevent theme conflicts
  container.innerHTML = `
    <div class="thinkreview-card gl-border-1 gl-border-gray-100">
      <div class="thinkreview-card-header gl-display-flex gl-justify-content-space-between gl-align-items-center">
        <div class="thinkreview-card-title">
          <div class="thinkreview-card-title-row">
            <img src="${logoUrl}" alt="ThinkReview" class="thinkreview-header-logo">
            <div class="thinkreview-brand-block">
              <span class="gl-font-weight-bold">ThinkReview</span>
              <span id="review-subscription-label" class="thinkreview-header-subscription" aria-label="Current plan"></span>
            </div>
            <span class="thinkreview-version-stack">
              <a id="extension-version-link" class="thinkreview-version-link" href="https://thinkreview.dev/release-notes" target="_blank" title="View release notes">v<span id="extension-version-text">...</span></a>
              <a
                id="thinkreview-github-link"
                class="thinkreview-github-btn"
                href="https://github.com/Thinkode/thinkreview-browser-extension"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Star ThinkReview on GitHub"
                title="Star us on GitHub"
              >
                ${githubIconSvg}
                ${starIconSvg}
                <span class="thinkreview-github-label">Star</span>
              </a>
            </span>
          </div>
        </div>
        <div class="thinkreview-header-actions">
          <span class="thinkreview-regenerate-btn-wrapper">
            <button id="regenerate-review-btn" class="thinkreview-regenerate-btn" aria-label="Regenerate review">
              ${refreshIconSvg}
            </button>
            <span class="thinkreview-regenerate-tooltip" aria-hidden="true">Regenerate review</span>
          </span>
          <span class="thinkreview-text-size-controls" aria-label="Text size">
            <button type="button" id="thinkreview-text-size-decrease" class="thinkreview-text-size-btn" aria-label="Decrease text size" title="Decrease text size">−</button>
            <button type="button" id="thinkreview-text-size-increase" class="thinkreview-text-size-btn" aria-label="Increase text size" title="Increase text size">+</button>
          </span>
          <select id="language-selector" class="thinkreview-language-dropdown" title="Select review language">
            <option value="English">English</option>
            <option value="Spanish">Español</option>
            <option value="French">Français</option>
            <option value="German">Deutsch</option>
            <option value="Chinese">中文</option>
            <option value="Japanese">日本語</option>
            <option value="Portuguese">Português</option>
            <option value="Russian">Русский</option>
            <option value="Arabic">العربية</option>
            <option value="Hindi">हिन्दी</option>
            <option value="Polish">Polski</option>
            <option value="Czech">Čeština</option>
            <option value="Dutch">Dutch</option>
            <option value="Vietnamese">Tiếng Việt</option>
            <option value="Indonesian">Indonesia</option>
            <option value="Romanian">Română</option>
            <option value="Italian">Italiano</option>
          </select>
          <span class="thinkreview-settings-btn-wrapper">
            <button id="thinkreview-settings-btn" class="thinkreview-settings-btn" aria-label="Open extension settings" title="Settings">
              ${settingsIconSvg}
            </button>
            <span class="thinkreview-settings-tooltip" aria-hidden="true">Settings</span>
          </span>
        </div>
      </div>
      <div class="thinkreview-card-body">
        <div id="review-loading" class="enhanced-loader">
          <div class="loader-container">
            <div class="loader-animation">
              <div class="loader-circle">
                <div class="loader-dot"></div>
                <div class="loader-dot"></div>
                <div class="loader-dot"></div>
              </div>
            </div>
            <div class="loader-content">
              <div class="loader-title">AI Code Review in Progress</div>
              <div class="loader-stages">
                <div class="loader-stage" data-stage="fetching">
                  <div class="stage-icon">📥</div>
                  <div class="stage-text">
                    <div class="stage-title">Fetching Patch Data</div>
                    <div class="stage-description">Retrieving code changes</div>
                  </div>
                </div>
                <div class="loader-stage" data-stage="analyzing">
                  <div class="stage-icon">🔍</div>
                  <div class="stage-text">
                    <div class="stage-title">Analyzing Code</div>
                    <div class="stage-description">Examining structure and patterns</div>
                  </div>
                </div>
                <div class="loader-stage" data-stage="generating">
                  <div class="stage-icon">✨</div>
                  <div class="stage-text">
                    <div class="stage-title">Generating Review</div>
                    <div class="stage-description">Creating comprehensive feedback</div>
                  </div>
                </div>
              </div>
              <div class="loader-progress">
                <div class="progress-bar">
                  <div class="progress-fill"></div>
                </div>
                <div class="progress-text">Retrieving patch data...</div>
              </div>
              <p class="loader-close-hint">Feel free to close this panel and return in a few seconds; your review will keep running in the cloud.</p>
              <div id="loader-status-notes" class="loader-status-notes gl-hidden">
                <p id="loader-large-patch-message" class="loader-large-patch-message gl-hidden"></p>
                <p id="loader-long-wait-message" class="loader-long-wait-message gl-hidden">This is taking longer than expected, but the review is still running in the cloud.</p>
              </div>
            </div>
          </div>
        </div>
        <div id="review-content" class="gl-hidden">
          <div class="thinkreview-tabs-wrapper">
            <div class="thinkreview-tab-buttons" id="review-tab-buttons">
              <button type="button" class="thinkreview-tab-btn active" data-tab="review">Review</button>
              <button type="button" class="thinkreview-tab-btn gl-hidden" data-tab="code-suggestions" id="tab-btn-code-suggestions">Code Suggestions</button>
            </div>
            <div class="thinkreview-tab-panels">
              <div class="thinkreview-tab-panel active" id="tab-panel-review" data-tab="review">
          <div id="review-scroll-container">
            <div id="review-error" class="gl-hidden">
              <div class="thinkreview-error-container">
                <div class="thinkreview-error-icon">⚠️</div>
                <div class="thinkreview-error-content">
                  <div id="review-error-message" class="thinkreview-error-message">Failed to load code review.</div>
                </div>
              </div>
            </div>
            <div id="review-scroll-main">
            <div id="review-prompt-container"></div>
            <div id="review-news-banner" class="thinkreview-news-banner gl-hidden gl-mb-4" role="region" aria-label="ThinkReview announcement"></div>
            <div id="review-upgrade-line" class="thinkreview-upgrade-line gl-hidden gl-mb-4" role="region" aria-label="Your ThinkReview plan"></div>
            <div id="review-patch-size-banner" class="gl-mb-4 gl-hidden"></div>
            <div id="review-metrics-container" class="gl-mb-4"></div>
            <div id="review-severity-container" class="gl-mb-4 gl-hidden"></div>
            <div id="review-summary-container" class="gl-mb-4">
              <div class="thinkreview-section-header-row">
                <h5 class="gl-font-weight-bold thinkreview-section-title">Summary</h5>
                <button type="button" id="generate-pr-description-btn" class="thinkreview-generate-pr-desc-btn" title="Generate a PR/MR description from this review">Generate PR description</button>
              </div>
              <div class="thinkreview-item-wrapper">
                <p id="review-summary" class="thinkreview-section-content"></p>
              </div>
            </div>
            <div id="review-suggestions-container" class="gl-mb-4">
              <h5 class="gl-font-weight-bold thinkreview-section-title">Suggestions</h5>
              <ul id="review-suggestions" class="gl-pl-5 thinkreview-section-list"></ul>
            </div>
            <div id="review-security-container" class="gl-mb-4">
              <h5 class="gl-font-weight-bold thinkreview-section-title">Security Issues</h5>
              <ul id="review-security" class="gl-pl-5 thinkreview-section-list"></ul>
            </div>
            <div id="review-practices-container" class="gl-mb-4">
              <h5 class="gl-font-weight-bold thinkreview-section-title">Best Practices</h5>
              <ul id="review-practices" class="gl-pl-5 thinkreview-section-list"></ul>
            </div>
            <div id="suggested-questions-container" class="gl-mb-4">
              <h5 class="gl-font-weight-bold thinkreview-section-title">Suggested Follow-up Questions</h5>
              <div id="suggested-questions" class="thinkreview-suggested-questions-list"></div>
            </div>
            <div id="initial-review-feedback-container" class="thinkreview-feedback-container gl-mb-4 gl-hidden">
              <div id="severity-feedback-actions" class="thinkreview-severity-feedback-actions gl-hidden">
                <a id="severity-custom-rules-btn"
                   href="https://portal.thinkreview.dev/scoring-metrics"
                   target="_blank"
                   rel="noopener noreferrer"
                   class="thinkreview-severity-action-btn"
                   aria-label="Open Custom Rules">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>
                  </svg>
                  <span>Custom Rules</span>
                </a>
                <a id="severity-add-agent-btn"
                   href="https://portal.thinkreview.dev/agents"
                   target="_blank"
                   rel="noopener noreferrer"
                   class="thinkreview-severity-action-btn"
                   aria-label="Add an Agent">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M8.4 18.2c.38.5.6 1.12.6 1.8 0 1.66-1.34 3-3 3s-3-1.34-3-3 1.34-3 3-3c.44 0 .85.09 1.23.26l1.41-1.77c-.92-1.03-1.29-2.39-1.09-3.69l-2.03-.68c-.54.83-1.46 1.38-2.52 1.38-1.66 0-3-1.34-3-3s1.34-3 3-3 3 1.34 3 3c0 .07 0 .14-.01.21l2.03.68c.64-1.21 1.82-2.09 3.22-2.32V5.91C9.96 5.57 9 4.4 9 3c0-1.66 1.34-3 3-3s3 1.34 3 3c0 1.4-.96 2.57-2.25 2.91v2.16c1.4.23 2.58 1.11 3.22 2.32L18 9.71V9.5c0-1.66 1.34-3 3-3s3 1.34 3 3-1.34 3-3 3c-1.06 0-1.98-.55-2.52-1.37l-2.03.68c.2 1.29-.16 2.65-1.09 3.69l1.41 1.77Q17.34 17 18 17c1.66 0 3 1.34 3 3s-1.34 3-3 3-3-1.34-3-3c0-.68.22-1.3.6-1.8l-1.41-1.77c-1.35.75-3.01.76-4.37 0z"/>
                  </svg>
                  <span>Add an Agent</span>
                </a>
              </div>
              <div class="thinkreview-feedback-helpful">
                <div class="thinkreview-feedback-label">Was this review helpful?</div>
                <div class="thinkreview-feedback-buttons">
                  <button class="thinkreview-feedback-btn thinkreview-thumbs-up-btn" data-rating="thumbs_up" title="Helpful">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path d="M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z" fill="currentColor"/>
                    </svg>
                  </button>
                  <button class="thinkreview-feedback-btn thinkreview-thumbs-down-btn" data-rating="thumbs_down" title="Not helpful">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path d="M15 3H6c-.83 0-1.54.5-1.84 1.22l-3.02 7.05c-.09.23-.14.47-.14.73v2c0 1.1.9 2 2 2h6.31l-.95 4.57-.03.32c0 .41.17.79.44 1.06L9.83 23l6.59-6.59c.36-.36.58-.86.58-1.41V5c0-1.1-.9-2-2-2zm4 0v12h4V3h-4z" fill="currentColor"/>
                    </svg>
                  </button>
                </div>
              </div>
            </div>
            <div id="chat-log" class="thinkreview-chat-log"></div>
            </div>
          </div>
              </div>
              <div class="thinkreview-tab-panel" id="tab-panel-code-suggestions" data-tab="code-suggestions">
                <div id="review-code-suggestions-inner" class="thinkreview-code-suggestions-scroll"></div>
              </div>
            </div>
          </div>
          <div id="chat-input-container" class="thinkreview-chat-input-container">
            <textarea id="chat-input" class="thinkreview-chat-input" placeholder="Ask a follow-up question..." maxlength="2000"></textarea>
            <div id="char-counter" class="thinkreview-char-counter">0/2000</div>
            <button id="chat-send-btn" class="thinkreview-chat-send-btn">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" class="bi bi-send-fill" viewBox="0 0 16 16">
                <path d="M15.964.686a.5.5 0 0 0-.65-.65L.767 5.855H.766l-.452.18a.5.5 0 0 0-.082.887l.41.26.001.002 4.995 3.178 3.178 4.995.002.002.26.41a.5.5 0 0 0 .886-.083l6-15Zm-1.833 1.89L6.637 10.07l-4.995-3.178 11.13-6.483Z"/>
              </svg>
            </button>
          </div>
        </div>
      </div>
    </div>
    <div class="thinkreview-resize-handle" title="Drag to resize"></div>
  `;
  
  // Add the panel to the page
  document.body.appendChild(container);
  
  // Set extension version in the header
  try {
    const manifest = chrome.runtime.getManifest();
    const versionText = container.querySelector('#extension-version-text');
    if (versionText && manifest.version) {
      versionText.textContent = manifest.version;
    }
    
    // Add tracking to version link click
    const versionLink = container.querySelector('#extension-version-link');
    if (versionLink) {
      versionLink.addEventListener('click', async (e) => {
        // Track version link click
        try {
          const analyticsModule = await import(chrome.runtime.getURL('utils/analytics-service.js'));
          analyticsModule.trackUserAction('version_link_clicked', {
            context: 'header',
            location: 'integrated_panel',
            version: manifest.version || 'unknown'
          }).catch(() => {}); // Silently fail
        } catch (error) {
          // Silently fail - analytics shouldn't break the extension
        }
      });
    }
  } catch (error) {
    dbgWarn('Failed to get extension version:', error);
    const versionText = container.querySelector('#extension-version-text');
    if (versionText) {
      versionText.textContent = '';
      const versionLink = container.querySelector('#extension-version-link');
      if (versionLink) {
        versionLink.style.display = 'none';
      }
    }
  }
  
  // Apply platform-specific styling
  applyPlatformSpecificStyling(container);
  
  // Initialize resize functionality
  initializeResizeHandle(container);

  // Layout + Implement via live under the settings gear menu (no standalone header buttons)
  if (!document.documentElement.dataset.thinkreviewIdeAssistSyncBound) {
    document.documentElement.dataset.thinkreviewIdeAssistSyncBound = '1';
    document.addEventListener('thinkreview:ideassistchanged', async () => {
      const panelEl = document.getElementById('gitlab-mr-integrated-review');
      const opts = panelEl?.thinkreviewIntegrationOpts ?? null;
      if (!opts) return;
      try {
        const syncUrl = chrome.runtime.getURL('utils/ide-integration/ide-assist-row-sync.js');
        const syncMod = await import(syncUrl);
        await syncMod.syncIdeAssistRows(opts, { warn: dbgWarn });
      } catch (e) {
        dbgWarn('Failed to sync IDE assist buttons after preference change', e);
      }
    });
  }

  // Delegate copy handler to panel only (avoids document-level listener; improves perf when interacting with GitLab diff)
  await formattingReady;
  if (setupCopyHandler) setupCopyHandler(container);

  // Add event listener for minimizing the panel
  const cardHeader = container.querySelector('.thinkreview-card-header');
  if (cardHeader) {
    cardHeader.addEventListener('click', async () => {
      // Only minimize to the button, don't toggle
      container.classList.remove('thinkreview-panel-minimized', 'thinkreview-panel-hidden');
      container.classList.add('thinkreview-panel-minimized-to-button');

      // Feedback prompt must not linger while the panel is closed
      hideReviewPromptWhilePanelClosed();

      // Notify content.js to remove docked body margin
      document.dispatchEvent(new CustomEvent('thinkreview:panelminimized'));
      
      // Show score popup when panel is minimized
      try {
        const scorePopupModule = await import(chrome.runtime.getURL('components/popup-modules/score-popup.js'));
        scorePopupModule.showScorePopupIfMinimized();
      } catch (error) {
        // Silently fail if module not available
      }
      
      // Show loading indicator if review is in progress (check by seeing if loading element is visible)
      try {
        const reviewLoading = document.getElementById('review-loading');
        const isLoading = reviewLoading && !reviewLoading.classList.contains('gl-hidden');
        if (isLoading) {
          const loadingModule = await import(chrome.runtime.getURL('components/popup-modules/button-loading-indicator.js'));
          loadingModule.showButtonLoadingIndicator();
        }
      } catch (error) {
        // Silently fail if module not available
      }
      
      // Update the button arrow if it exists
      const reviewBtn = document.getElementById('code-review-btn');
      if (reviewBtn) {
        const arrowSpan = reviewBtn.querySelector('span:last-child');
        if (arrowSpan) {
          arrowSpan.textContent = '▲';
        }
      }
      
      // Save the state to extension storage
      chrome.storage.local.set({ 'gitlab-mr-review-minimized-to-button': 'true' });
    });
  }
  
  // Tab switching for Review | Code Suggestions
  const tabButtonsContainer = document.getElementById('review-tab-buttons');
  if (tabButtonsContainer) {
    tabButtonsContainer.addEventListener('click', (e) => {
      const btn = e.target.closest('.thinkreview-tab-btn');
      if (!btn || btn.classList.contains('gl-hidden')) return;
      const tab = btn.getAttribute('data-tab');
      if (!tab) return;
      const panel = document.getElementById('tab-panel-' + tab.replace(/_/g, '-'));
      if (!panel) return;
      tabButtonsContainer.querySelectorAll('.thinkreview-tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.thinkreview-tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      panel.classList.add('active');

      if (tab === 'code-suggestions') {
        (async () => {
          try {
            const analyticsModule = await import(chrome.runtime.getURL('utils/analytics-service.js'));
            analyticsModule.trackUserAction('code_suggestions_tab_clicked', {
              context: 'integrated_panel',
              location: 'tab_switch'
            }).catch(() => {});
          } catch (e) {
            dbgWarn('Failed to load analytics module:', e);
          }
        })();
      } else if (btn.hasAttribute('data-thinkreview-agent-tab')) {
        (async () => {
          try {
            const analyticsModule = await import(chrome.runtime.getURL('utils/analytics-service.js'));
            analyticsModule.trackUserAction('agent_tab_clicked', {
              context: 'integrated_panel',
              location: 'tab_switch',
              tab_id: tab
            }).catch(() => {});
          } catch (e) {
            dbgWarn('Failed to load analytics module:', e);
          }
        })();
      }
    });
  }

  // Add event listener for the refresh button
  const refreshButton = document.getElementById('refresh-review-btn');
  if (refreshButton) {
    refreshButton.addEventListener('click', (e) => {
      e.stopPropagation(); // Prevent triggering the header click event
      const reviewLoading = document.getElementById('review-loading');
      const reviewContent = document.getElementById('review-content');
      const reviewError = document.getElementById('review-error');
      
      // Clear previous review data so Copy All can't use stale content
      currentReviewData = null;

      // Show loading indicator
      reviewLoading.classList.remove('gl-hidden');
      reviewContent.classList.add('gl-hidden');
      reviewError.classList.add('gl-hidden');
      
      // Fetch and display the code review
      fetchAndDisplayCodeReview(patchUrl);
    });
  }
  
  // Set initial state based on extension storage (async)
  const panelState = await chrome.storage.local.get([
    'gitlab-mr-review-minimized',
    'gitlab-mr-review-hidden',
    'gitlab-mr-review-minimized-to-button'
  ]);
  const isMinimized = panelState['gitlab-mr-review-minimized'] === 'true';
  if (isMinimized) {
    container.classList.remove('thinkreview-panel-minimized-to-button');
    container.classList.add('thinkreview-panel-minimized');
  }

  const isHidden = panelState['gitlab-mr-review-hidden'] === 'true';
  if (isHidden) {
    container.classList.remove('thinkreview-panel-minimized-to-button');
    container.classList.add('thinkreview-panel-hidden');
  }

  const isMinimizedToButton = panelState['gitlab-mr-review-minimized-to-button'] === 'true';
  if (isMinimizedToButton) {
    // Already has thinkreview-panel-minimized-to-button class from initial creation
    
    // Update the button arrow if it exists
    const reviewBtn = document.getElementById('gitlab-mr-review-btn');
    if (reviewBtn) {
      const arrowSpan = reviewBtn.querySelector('span:last-child');
      if (arrowSpan) {
        arrowSpan.textContent = '▲';
      }
    }
    
    // No need to update the toggle icon in the header - it stays as a down arrow
  }
  
  // GitHub link under version — don't minimize panel when opening the repo
  const githubLink = container.querySelector('#thinkreview-github-link');
  if (githubLink) {
    githubLink.addEventListener('click', (e) => {
      e.stopPropagation();
    });
  }
  const versionLinkEl = container.querySelector('#extension-version-link');
  if (versionLinkEl) {
    versionLinkEl.addEventListener('click', (e) => {
      e.stopPropagation();
    });
  }

  // Settings gear → inclusive dropdown (Layout + Implement via submenus + all settings)
  const settingsButton = container.querySelector('#thinkreview-settings-btn');
  if (settingsButton) {
    const settingsWrapper = container.querySelector('.thinkreview-settings-btn-wrapper');
    let settingsTooltipTimeout;
    const settingsTooltipEl = settingsWrapper?.querySelector('.thinkreview-settings-tooltip');
    if (settingsWrapper && settingsTooltipEl) {
      settingsWrapper.addEventListener('mouseenter', () => {
        settingsTooltipTimeout = setTimeout(() => settingsTooltipEl.classList.add('thinkreview-tooltip-visible'), 200);
      });
      settingsWrapper.addEventListener('mouseleave', () => {
        clearTimeout(settingsTooltipTimeout);
        settingsTooltipEl.classList.remove('thinkreview-tooltip-visible');
      });
    }
    try {
      const settingsMenuUrl = chrome.runtime.getURL('components/popup-modules/panel-settings-menu-widget.js');
      const { mountPanelSettingsMenu } = await import(settingsMenuUrl);
      await mountPanelSettingsMenu(settingsButton, { settingsWrapper });
    } catch (error) {
      dbgWarn('Failed to mount panel settings menu:', error);
      // Fallback: open full extension settings
      settingsButton.addEventListener('click', (e) => {
        e.stopPropagation();
        chrome.runtime.sendMessage({ type: 'OPEN_EXTENSION_POPUP' });
      });
    }
  }

  // Fast tooltip for regenerate button (short delay vs native title)
  const regenerateWrapper = container.querySelector('.thinkreview-regenerate-btn-wrapper');
  if (regenerateWrapper) {
    let tooltipTimeout;
    const tooltipEl = regenerateWrapper.querySelector('.thinkreview-regenerate-tooltip');
    regenerateWrapper.addEventListener('mouseenter', () => {
      tooltipTimeout = setTimeout(() => {
        if (tooltipEl) tooltipEl.classList.add('thinkreview-tooltip-visible');
      }, 200);
    });
    regenerateWrapper.addEventListener('mouseleave', () => {
      clearTimeout(tooltipTimeout);
      if (tooltipEl) tooltipEl.classList.remove('thinkreview-tooltip-visible');
    });
  }

  // Add event listener for the regenerate review button
  const regenerateButton = document.getElementById('regenerate-review-btn');
  if (regenerateButton) {
    regenerateButton.addEventListener('click', async (e) => {
      e.stopPropagation(); // Prevent triggering the header click event
      dbgLog('Regenerate review button clicked');
      
      // Track refresh action
      try {
        const analyticsModule = await import(chrome.runtime.getURL('utils/analytics-service.js'));
        analyticsModule.trackUserAction('refresh_review', {
          context: 'regenerate_button',
          location: 'integrated_panel'
        }).catch(() => {}); // Silently fail
      } catch (error) {
        // Silently fail - analytics shouldn't break the extension
      }
      
      // Show loading state
      const reviewLoading = document.getElementById('review-loading');
      const reviewContent = document.getElementById('review-content');
      const reviewError = document.getElementById('review-error');
      
      // Clear previous review data so Copy All can't use stale content
      currentReviewData = null;

      if (reviewLoading) reviewLoading.classList.remove('gl-hidden');
      if (reviewContent) reviewContent.classList.add('gl-hidden');
      if (reviewError) reviewError.classList.add('gl-hidden');
      
      // Start the enhanced loader animation
      startEnhancedLoader();
      
      // Trigger the review with forceRegenerate=true
      if (typeof fetchAndDisplayCodeReview === 'function') {
        await fetchAndDisplayCodeReview(true); // Pass true to force regeneration
      } else {
        console.error('fetchAndDisplayCodeReview function not found');
      }
    });
  }

  // Block events from header-actions to prevent panel minimization
  // But allow clicks on the regenerate button and language selector to pass through
  const headerActions = container.querySelector('.thinkreview-header-actions');
  if (headerActions) {
    const blockEvent = (e) => {
      // Allow clicks on regenerate, copy-all, language selector, review format trigger,
      // and settings trigger to pass through. Their dropdowns/submenus are appended to
      // document.body (not descendants of headerActions), so clicks on those never reach
      // this capture-phase listener in the first place — no allowlist entry needed for them.
      if (e.target.id === 'regenerate-review-btn' ||
          e.target.closest('#regenerate-review-btn') ||
          e.target.id === 'copy-all-review-btn' ||
          e.target.closest('#copy-all-review-btn') ||
          e.target.id === 'language-selector' ||
          e.target.closest('#language-selector') ||
          e.target.id === 'thinkreview-review-format-btn' ||
          e.target.closest('#thinkreview-review-format-btn') ||
          e.target.id === 'thinkreview-text-size-decrease' ||
          e.target.closest('#thinkreview-text-size-decrease') ||
          e.target.id === 'thinkreview-text-size-increase' ||
          e.target.closest('#thinkreview-text-size-increase') ||
          e.target.id === 'thinkreview-settings-btn' ||
          e.target.closest('#thinkreview-settings-btn')) {
        return; // Don't block these events
      }
      e.stopPropagation();
    };
    
    // Block mouse and pointer events on the entire header-actions container
    headerActions.addEventListener('click', blockEvent, true);
    headerActions.addEventListener('mousedown', blockEvent, true);
    headerActions.addEventListener('mouseup', blockEvent, true);
  }

  // Add event listener for the language selector
  const languageSelector = container.querySelector('#language-selector');
  if (languageSelector) {
    // Load saved language preference from extension storage
    const savedLanguage = await getLanguagePreference();
    languageSelector.value = savedLanguage;
    
    // Comprehensive event blocking to prevent panel minimization
    const blockEvent = (e) => {
      e.stopPropagation(); // Prevent triggering the header click event
      e.stopImmediatePropagation(); // Stop other handlers on this element
    };
    
    // Block all mouse and pointer events
    languageSelector.addEventListener('click', blockEvent, true);
    languageSelector.addEventListener('mousedown', blockEvent, true);
    languageSelector.addEventListener('mouseup', blockEvent, true);
    languageSelector.addEventListener('pointerdown', blockEvent, true);
    languageSelector.addEventListener('pointerup', blockEvent, true);
    languageSelector.addEventListener('touchstart', blockEvent, true);
    languageSelector.addEventListener('touchend', blockEvent, true);
    
    // Save language preference when changed
    languageSelector.addEventListener('change', async (e) => {
      e.stopPropagation(); // Prevent triggering the header click event
      const selectedLanguage = e.target.value;
      
      // Track language change
      try {
        const analyticsModule = await import(chrome.runtime.getURL('utils/analytics-service.js'));
        analyticsModule.trackUserAction('language_changed', {
          context: 'integrated_review_panel',
          language: selectedLanguage
        }).catch(() => {});
      } catch (error) { /* silent */ }
      
      setLanguagePreference(selectedLanguage);
      dbgLog('Language preference updated to:', selectedLanguage);
    });
  }

  // Mount visual review-format picker (scoring | severity) — cloud-only for now
  try {
    const providerSettings = await chrome.storage.local.get(['aiProvider']);
    const aiProvider = providerSettings.aiProvider || 'cloud';
    const isLocalProvider = aiProvider === 'ollama' || aiProvider === 'openrouter';

    if (!isLocalProvider) {
      const formatWidgetUrl = chrome.runtime.getURL('components/popup-modules/review-format-preference-widget.js');
      const { mountReviewFormatPreferenceWidget } = await import(formatWidgetUrl);
      const headerActionsEl = container.querySelector('.thinkreview-header-actions');
      const settingsWrapper = headerActionsEl?.querySelector('.thinkreview-settings-btn-wrapper');

      await mountReviewFormatPreferenceWidget(headerActionsEl, {
        insertBeforeEl: settingsWrapper || null,
        onFormatChange: async (selectedFormat) => {
          dbgLog('Review format preference updated to:', selectedFormat);

          // Fetch review for the new format (cache is segmented server-side by format)
          const reviewLoading = document.getElementById('review-loading');
          const reviewContent = document.getElementById('review-content');
          const reviewError = document.getElementById('review-error');
          currentReviewData = null;
          if (reviewLoading) reviewLoading.classList.remove('gl-hidden');
          if (reviewContent) reviewContent.classList.add('gl-hidden');
          if (reviewError) reviewError.classList.add('gl-hidden');
          startEnhancedLoader();

          if (typeof fetchAndDisplayCodeReview === 'function') {
            // forceRegenerate=false so a previously cached review for this format can be reused
            await fetchAndDisplayCodeReview(false);
          } else {
            console.error('fetchAndDisplayCodeReview function not found');
          }
        }
      });
    }
  } catch (error) {
    dbgWarn('Failed to mount review format preference widget:', error);
  }

  getOllamaBrowserExtensionCorsMessageModule().catch(() => {});

  try {
    const textSizeUrl = chrome.runtime.getURL('components/popup-modules/panel-text-size-widget.js');
    const { getPanelTextSize, applyPanelTextSize, mountTextSizeStepControls } = await import(textSizeUrl);
    const textSize = await getPanelTextSize();
    applyPanelTextSize(container, textSize);
    mountTextSizeStepControls(container);
  } catch (error) {
    dbgWarn('Failed to apply panel text size preference:', error);
  }

  // First-open interactive tour of panel settings (runs once when the panel is expanded)
  try {
    const tourUrl = chrome.runtime.getURL('components/popup-modules/panel-settings-tour.js');
    const { maybeStartPanelSettingsTour } = await import(tourUrl);
    maybeStartPanelSettingsTour(container).catch(() => {});
  } catch (error) {
    dbgWarn('Failed to start panel settings tour:', error);
  }

  return container;
}

// Expose for other scripts that may call it
window.createIntegratedReviewPanel = createIntegratedReviewPanel;

/**
 * Applies platform-specific styling based on the current platform and theme
 * @param {HTMLElement} container - The review panel container
 */
function applyPlatformSpecificStyling(container) {
  // Use the already-initialised platformDetector (which has custom on-prem domains loaded from
  // storage) so the check is consistent with the one that gates panel injection.
  // Fall back to hostname-only checks when the detector is not yet available.
  const hostname = window.location.hostname;
  const isAzureDevOps =
    (typeof platformDetector !== 'undefined' && platformDetector !== null)
      ? platformDetector.isAzureDevOpsSite()
      : isAzureDevOpsServicesHost(hostname);

  if (isAzureDevOps) {
    dbgLog('Detected Azure DevOps platform, applying Azure DevOps styling');
    
    // Detect Azure DevOps theme
    const theme = detectAzureDevOpsTheme();
    dbgLog('Detected Azure DevOps theme:', theme);
    
    // Apply theme-specific styling
    const cardBody = container.querySelector('.thinkreview-card-body');
    if (cardBody) {
      switch (theme) {
        case 'dark':
          cardBody.style.backgroundColor = '#1e1e1e';
          cardBody.style.color = '#ffffff';
          break;
        case 'high-contrast':
          cardBody.style.backgroundColor = '#000000';
          cardBody.style.color = '#ffffff';
          break;
        case 'light':
        default:
          // Default to dark theme for better readability
          cardBody.style.backgroundColor = '#1e1e1e';
          cardBody.style.color = '#ffffff';
          break;
      }
      
      // Apply text color to child elements for better contrast
      const textElements = cardBody.querySelectorAll('h5, p, li');
      // Use CSS variable for consistency with stylesheet
      const textColor = getComputedStyle(document.documentElement).getPropertyValue('--thinkreview-text-secondary').trim() || '#e0e0e0';
      textElements.forEach(element => {
        // Default to dark theme colors for better readability
        element.style.color = textColor;
      });
    }
    
    // Add Azure DevOps specific class for additional styling
    container.classList.add('azure-devops-platform');
    
    // Add theme-specific class for CSS targeting
    container.classList.add(`${theme}-theme`);
    container.setAttribute('data-theme', theme);
  } else {
    dbgLog('Detected GitLab platform, using GitLab styling');
    container.classList.add('gitlab-platform');
  }
}

/**
 * Detects the current Azure DevOps theme
 * @returns {string} The detected theme ('light', 'dark', 'high-contrast')
 */
function detectAzureDevOpsTheme() {
  // Check for data-theme attribute on body
  const bodyTheme = document.body.getAttribute('data-theme');
  if (bodyTheme) {
    return bodyTheme;
  }
  
  // Check for theme-related classes on body or html
  const bodyClasses = document.body.className;
  const htmlClasses = document.documentElement.className;
  
  if (bodyClasses.includes('dark') || htmlClasses.includes('dark')) {
    return 'dark';
  }
  
  if (bodyClasses.includes('high-contrast') || htmlClasses.includes('high-contrast')) {
    return 'high-contrast';
  }
  
  // Check for Azure DevOps specific theme indicators
  const themeIndicator = document.querySelector('[data-theme], [class*="theme"], [class*="dark"], [class*="light"]');
  if (themeIndicator) {
    const classes = themeIndicator.className;
    if (classes.includes('dark')) return 'dark';
    if (classes.includes('high-contrast')) return 'high-contrast';
    if (classes.includes('light')) return 'light';
  }
  
  // Check computed styles for dark theme indicators
  const bodyStyles = getComputedStyle(document.body);
  const backgroundColor = bodyStyles.backgroundColor;
  
  // If background is very dark, assume dark theme
  if (backgroundColor && backgroundColor.includes('rgb(30, 30, 30)') || backgroundColor.includes('rgb(0, 0, 0)')) {
    return 'dark';
  }
  
  // Default to light theme
  return 'light';
}

// Wide enough for regenerate + text size + language + review format + settings in the header
const INTEGRATED_REVIEW_PANEL_RESIZE_MIN_WIDTH_PX = 560;
const INTEGRATED_REVIEW_PANEL_RESIZE_MAX_WIDTH_PX = 800;

/**
 * Initializes the resize handle functionality for the review panel
 * @param {HTMLElement} container - The review panel container
 */
function initializeResizeHandle(container) {
  const resizeHandle = container.querySelector('.thinkreview-resize-handle');
  if (!resizeHandle) return;

  let isResizing = false;
  let startX = 0;
  let startWidth = 0;
  
  // Load saved width from extension storage (only if not minimized)
  chrome.storage.local.get(['gitlab-mr-review-width'], (result) => {
    const savedWidth = result['gitlab-mr-review-width'];
    if (savedWidth != null && savedWidth !== '' && !container.classList.contains('minimized')) {
      const parsed = typeof savedWidth === 'number' ? savedWidth : parseInt(savedWidth, 10);
      if (!isNaN(parsed)) {
        const clamped = Math.max(
          INTEGRATED_REVIEW_PANEL_RESIZE_MIN_WIDTH_PX,
          Math.min(INTEGRATED_REVIEW_PANEL_RESIZE_MAX_WIDTH_PX, parsed)
        );
        const widthPx = `${clamped}px`;
        container.style.width = widthPx;
        if (container.classList.contains('thinkreview-panel-docked')) {
          document.documentElement.style.setProperty('--thinkreview-panel-width', widthPx);
        }
        // Persist if an older narrow width was upgraded to the new minimum
        if (clamped !== parsed) {
          chrome.storage.local.set({ 'gitlab-mr-review-width': clamped });
        }
      }
    }
  });
  
  const doResize = (e) => {
    const isLeftLayout = container.classList.contains('thinkreview-panel-docked-left') ||
                         container.classList.contains('thinkreview-panel-overlay-left');
    const deltaX = isLeftLayout ? e.clientX - startX : startX - e.clientX;
    const newWidth = Math.max(
      INTEGRATED_REVIEW_PANEL_RESIZE_MIN_WIDTH_PX,
      Math.min(INTEGRATED_REVIEW_PANEL_RESIZE_MAX_WIDTH_PX, startWidth + deltaX)
    );
    container.style.width = newWidth + 'px';

    // Sync body margin with panel width so page content isn't obscured or gapped
    if (container.classList.contains('thinkreview-panel-docked')) {
      document.documentElement.style.setProperty('--thinkreview-panel-width', newWidth + 'px');
    }
  };

  const stopResize = () => {
    if (!isResizing) return;
    isResizing = false;
    document.removeEventListener('mousemove', doResize);
    document.removeEventListener('mouseup', stopResize);
    container.classList.remove('resizing');
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    const currentWidth = parseInt(getComputedStyle(container).width, 10);
    chrome.storage.local.set({ 'gitlab-mr-review-width': currentWidth });
  };

  const startResize = (e) => {
    if (container.classList.contains('minimized') || container.classList.contains('minimized-to-button')) {
      return;
    }
    isResizing = true;
    startX = e.clientX;
    startWidth = parseInt(getComputedStyle(container).width, 10);
    container.classList.add('resizing');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'ew-resize';
    document.addEventListener('mousemove', doResize);
    document.addEventListener('mouseup', stopResize);
    e.preventDefault();
  };

  resizeHandle.addEventListener('mousedown', startResize);
  resizeHandle.addEventListener('dragstart', (e) => e.preventDefault());
}

/**
 * Displays code review results in the integrated panel
 * @param {Object} review - The review results from the API
 */
/**
 * Appends a message to the chat log.
 * @param {string} sender - 'user' or 'ai'.
 * @param {string} message - The message content (can be HTML or Markdown).
 * @param {string} [aiResponseText] - Optional raw AI response text for feedback tracking (conversations only).
 * @param {boolean} [isTypingIndicator=false] - If true, treat as typing indicator (no copy button). Use instead of parsing content.
 */
function appendToChatLog(sender, message, aiResponseText = null, isTypingIndicator = false) {
  const chatLog = document.getElementById('chat-log');
  if (!chatLog) return;

  const messageWrapper = document.createElement('div');
  messageWrapper.className = `chat-message-wrapper gl-display-flex ${sender === 'user' ? 'user-message' : 'ai-message'}`;
  
  // Store aiResponse text in data attribute for feedback tracking
  if (aiResponseText && sender === 'ai') {
    messageWrapper.setAttribute('data-ai-response', aiResponseText);
  }

  // Create wrapper for message bubble to support copy button
  const messageBubbleWrapper = document.createElement('div');
  messageBubbleWrapper.className = 'thinkreview-item-wrapper chat-message-bubble-wrapper';

  const messageBubble = document.createElement('div');
  messageBubble.className = `chat-message ${sender === 'user' ? 'user-message' : 'ai-message'}`;

  // Convert Markdown to HTML for AI messages, keep user messages as plain text
  const formattedMessage = sender === 'ai' ? markdownToHtml(preprocessAIResponse(message)) : message;
  messageBubble.innerHTML = formattedMessage;

  messageBubbleWrapper.appendChild(messageBubble);
  
  // Add copy button to message (skip for typing indicators)
  if (!isTypingIndicator && attachCopyButtonToItem) {
    attachCopyButtonToItem(messageBubble, messageBubbleWrapper);
  }

  // Post-as-PR-comment sits next to the copy button on AI replies only
  if (sender === 'ai' && !isTypingIndicator && attachPostCommentButtonToItem) {
    const sourceText = typeof aiResponseText === 'string' && aiResponseText.trim()
      ? aiResponseText
      : (typeof message === 'string' ? message : '');
    attachPostCommentButtonToItem(
      messageBubbleWrapper,
      () => sourceText.trim(),
      { location: 'chat_message' }
    );
  }

  messageWrapper.appendChild(messageBubbleWrapper);
  
  // Add feedback buttons for AI messages (Gemini-style, small and subtle)
  if (sender === 'ai' && aiResponseText) {
    const feedbackContainer = document.createElement('div');
    feedbackContainer.className = 'thinkreview-feedback-container thinkreview-conversation-feedback';
    feedbackContainer.innerHTML = `
      <div class="thinkreview-feedback-buttons">
        <button class="thinkreview-feedback-btn thinkreview-thumbs-up-btn" data-rating="thumbs_up" title="Helpful">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z" fill="currentColor"/>
          </svg>
        </button>
        <button class="thinkreview-feedback-btn thinkreview-thumbs-down-btn" data-rating="thumbs_down" title="Not helpful">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M15 3H6c-.83 0-1.54.5-1.84 1.22l-3.02 7.05c-.09.23-.14.47-.14.73v2c0 1.1.9 2 2 2h6.31l-.95 4.57-.03.32c0 .41.17.79.44 1.06L9.83 23l6.59-6.59c.36-.36.58-.86.58-1.41V5c0-1.1-.9-2-2-2zm4 0v12h4V3h-4z" fill="currentColor"/>
          </svg>
        </button>
      </div>
    `;
    messageWrapper.appendChild(feedbackContainer);
    
    // Setup feedback button handlers for this message
    setupFeedbackButtons(feedbackContainer, aiResponseText, null);
  }
  
  chatLog.appendChild(messageWrapper);

  // Apply syntax highlighting within this message
  applySimpleSyntaxHighlighting(messageBubble);

  // Auto-scroll the main review scroll container to the bottom
  const reviewScrollContainer = document.getElementById('review-scroll-container');
  if (reviewScrollContainer) {
    reviewScrollContainer.scrollTo({
      top: reviewScrollContainer.scrollHeight,
      behavior: 'smooth'
    });
  }
}


/**
 * Creates and shows feedback popup for thumbs down
 * @param {string} aiResponse - AI response text (null for initial review)
 * @param {string} mrUrl - MR URL for querying code review (null for conversations)
 * @param {Function} onSubmit - Callback when feedback is submitted
 */
function showFeedbackPopup(aiResponse, mrUrl, onSubmit) {
  // Remove existing popup if any
  const existingPopup = document.getElementById('thinkreview-feedback-popup');
  if (existingPopup) {
    existingPopup.remove();
  }

  // Create popup overlay
  const overlay = document.createElement('div');
  overlay.id = 'thinkreview-feedback-popup-overlay';
  overlay.className = 'thinkreview-feedback-popup-overlay';
  
  // Create popup container
  const popup = document.createElement('div');
  popup.id = 'thinkreview-feedback-popup';
  popup.className = 'thinkreview-feedback-popup';
  
  popup.innerHTML = `
    <div class="thinkreview-feedback-popup-header">
      <h3>Help us improve</h3>
      <button class="thinkreview-feedback-popup-close" title="Close">×</button>
    </div>
    <div class="thinkreview-feedback-popup-body">
      <p>Please let us know what we can improve:</p>
      <textarea 
        id="thinkreview-feedback-textarea" 
        class="thinkreview-feedback-textarea" 
        placeholder="Your feedback helps us improve the quality of our reviews..."
        maxlength="1000"
      ></textarea>
      <div class="thinkreview-feedback-char-count">0/1000</div>
    </div>
    <div class="thinkreview-feedback-popup-footer">
      <button class="thinkreview-feedback-cancel-btn">Cancel</button>
      <button class="thinkreview-feedback-submit-btn">Submit</button>
    </div>
  `;
  
  overlay.appendChild(popup);
  document.body.appendChild(overlay);
  
  // Setup character counter
  const textarea = popup.querySelector('#thinkreview-feedback-textarea');
  const charCount = popup.querySelector('.thinkreview-feedback-char-count');
  
  const updateCharCount = () => {
    const length = textarea.value.length;
    charCount.textContent = `${length}/1000`;
    if (length > 900) {
      charCount.style.color = '#dc3545';
    } else if (length > 700) {
      charCount.style.color = '#ffc107';
    } else {
      charCount.style.color = '#6c757d';
    }
  };
  
  textarea.addEventListener('input', updateCharCount);
  
  // Close handlers
  const closePopup = () => {
    overlay.remove();
  };
  
  popup.querySelector('.thinkreview-feedback-popup-close').addEventListener('click', closePopup);
  popup.querySelector('.thinkreview-feedback-cancel-btn').addEventListener('click', closePopup);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) {
      closePopup();
    }
  });
  
  // Submit handler
  popup.querySelector('.thinkreview-feedback-submit-btn').addEventListener('click', () => {
    const feedbackText = textarea.value.trim();
    onSubmit(feedbackText);
    closePopup();
  });
  
  // Focus textarea
  setTimeout(() => textarea.focus(), 100);
}

/**
 * Sets up feedback button handlers
 * @param {HTMLElement} container - Container element with feedback buttons
 * @param {string} aiResponse - AI response text for querying conversation (null for initial review)
 * @param {string} mrUrl - MR URL for querying code review (null for conversations)
 */
function setupFeedbackButtons(container, aiResponse, mrUrl = null) {
  const thumbsUpBtn = container.querySelector('.thinkreview-thumbs-up-btn');
  const thumbsDownBtn = container.querySelector('.thinkreview-thumbs-down-btn');
  
  const setButtonSelected = (selectedBtn) => {
    // Remove selected state from both buttons
    thumbsUpBtn?.classList.remove('selected');
    thumbsDownBtn?.classList.remove('selected');
    
    // Add selected state to clicked button
    selectedBtn.classList.add('selected');
  };
  
  const handleFeedback = async (rating, clickedBtn) => {
    // Mark button as selected immediately for visual feedback
    setButtonSelected(clickedBtn);
    
    // Track feedback button click
    try {
      const analyticsModule = await import(chrome.runtime.getURL('utils/analytics-service.js'));
      const feedbackType = mrUrl ? 'codereview' : 'conversation';
      analyticsModule.trackUserAction(rating === 'thumbs_up' ? 'thumbs_up_clicked' : 'thumbs_down_clicked', {
        context: feedbackType,
        location: 'integrated_panel'
      }).catch(() => {}); // Silently fail
    } catch (error) {
      // Silently fail - analytics shouldn't break the extension
    }
    
    // Get user email (fire-and-forget, don't block UI)
    chrome.storage.local.get(['userData'], (result) => {
      const userData = result.userData;
      
      if (!userData || !userData.email) {
        dbgWarn('User not logged in, cannot submit feedback');
        // Remove selection if user not logged in
        clickedBtn.classList.remove('selected');
        return;
      }
      
      let additionalFeedback = null;
      
      // Determine feedback type based on which parameter is provided
      const feedbackType = mrUrl ? 'codereview' : 'conversation';
      
      // If thumbs down, show popup for additional feedback
      if (rating === 'thumbs_down') {
        showFeedbackPopup(aiResponse, mrUrl, (feedbackText) => {
          additionalFeedback = feedbackText || null;
          // Fire-and-forget: submit feedback without blocking
          submitFeedback(userData.email, feedbackType, aiResponse, mrUrl, rating, additionalFeedback);
        });
      } else {
        // Thumbs up - submit directly (fire-and-forget)
        submitFeedback(userData.email, feedbackType, aiResponse, mrUrl, rating, additionalFeedback);
      }
    });
  };
  
  if (thumbsUpBtn) {
    thumbsUpBtn.addEventListener('click', () => {
      handleFeedback('thumbs_up', thumbsUpBtn);
    });
  }
  
  if (thumbsDownBtn) {
    thumbsDownBtn.addEventListener('click', () => {
      handleFeedback('thumbs_down', thumbsDownBtn);
    });
  }
}

/**
 * Submits feedback to cloud function (fire-and-forget)
 * @param {string} email - User email
 * @param {string} feedbackType - Document type: 'conversation' or 'codereview'
 * @param {string} aiResponse - AI response text for querying conversation (required for conversation type)
 * @param {string} mrUrl - MR URL for querying code review (required for codereview type)
 * @param {string} rating - 'thumbs_up' or 'thumbs_down'
 * @param {string} additionalFeedback - Additional feedback text (optional)
 */
function submitFeedback(email, feedbackType, aiResponse, mrUrl, rating, additionalFeedback) {
  // Log what we're sending for debugging
  dbgLog('Submitting feedback:', {
    hasEmail: !!email,
    feedbackType,
    hasAiResponse: !!aiResponse,
    hasMrUrl: !!mrUrl,
    rating
  });
  
  // Fire-and-forget: send message without waiting for response
  chrome.runtime.sendMessage(
    {
      type: 'SUBMIT_REVIEW_FEEDBACK',
      email,
      feedbackType: feedbackType,
      aiResponse,
      mrUrl,
      rating,
      additionalFeedback
    },
    (response) => {
      // Silently handle response (fire-and-forget)
      if (chrome.runtime.lastError) {
        const errorMsg = chrome.runtime.lastError.message || 
                        (typeof chrome.runtime.lastError === 'string' ? chrome.runtime.lastError : JSON.stringify(chrome.runtime.lastError));
        dbgWarn('Error submitting feedback (fire-and-forget):', errorMsg);
        return;
      }
      
      if (response && response.success) {
        dbgLog('Feedback submitted successfully (fire-and-forget)');
      } else {
        const errorMsg = response?.error || 
                        (response?.message) ||
                        (typeof response === 'string' ? response : JSON.stringify(response));
        dbgWarn('Failed to submit feedback (fire-and-forget):', errorMsg);
      }
    }
  );
}

/**
 * Switch to Review tab (where conversation is displayed)
 */
function switchToReviewTab() {
  const reviewTabBtn = document.querySelector('.thinkreview-tab-btn[data-tab="review"]');
  const reviewPanel = document.getElementById('tab-panel-review');
  if (reviewTabBtn && reviewPanel) {
    document.querySelectorAll('.thinkreview-tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.thinkreview-tab-panel').forEach((p) => p.classList.remove('active'));
    reviewTabBtn.classList.add('active');
    reviewPanel.classList.add('active');
  }
}

/**
 * Builds the full-repo vs patch-only context banner (DOM only, no innerHTML).
 * @param {string} type - 'full_repo' or anything else (treated as patch-only).
 * @returns {HTMLDivElement}
 */
function createContextBanner(type) {
  const banner = document.createElement('div');
  const icon = document.createElement('span');
  const label = document.createElement('span');

  icon.className = 'thinkreview-context-icon';
  label.className = 'thinkreview-context-label';

  if (type === 'full_repo') {
    banner.className = 'thinkreview-context-banner context-full';
    icon.textContent = '✓';
    label.textContent = 'Full repository context active — ThinkReview can read files across your codebase for deeper, more accurate answers.';
    banner.append(icon, label);
  } else {
    banner.className = 'thinkreview-context-banner context-patch';
    icon.textContent = 'ℹ';
    label.textContent = 'This review uses patch-only context. Give ThinkReview access to your full repository for significantly better review quality.';

    const upgradeBtn = document.createElement('a');
    upgradeBtn.href = 'https://portal.thinkreview.dev/integrations';
    upgradeBtn.target = '_blank';
    upgradeBtn.rel = 'noopener noreferrer';
    upgradeBtn.className = 'thinkreview-context-upgrade-btn';
    upgradeBtn.textContent = 'Try full context →';

    banner.append(icon, label, upgradeBtn);
  }

  return banner;
}

/**
 * Handles sending a user message.
 * @param {string} messageText - The text of the user's message.
 */
async function handleSendMessage(messageText) {
  switchToReviewTab();
  appendToChatLog('user', messageText);
  conversationHistory.push({ role: 'user', content: messageText });

  const chatInput = document.getElementById('chat-input');
  const sendButton = document.getElementById('chat-send-btn');
  chatInput.disabled = true;
  sendButton.disabled = true;

  // Random thinking messages for better UX
  const thinkingMessages = [
    '🤔 Thinking about your question...',
    '💭 Analyzing the code context...',
    '✨ Crafting a helpful response...',
    '🔍 Reviewing the relevant details...',
    '🧠 Processing your request...',
    '⚡ Working on your answer...'
  ];
  const randomMessage = thinkingMessages[Math.floor(Math.random() * thinkingMessages.length)];
  
  appendToChatLog('ai', `<span class="gl-spinner gl-spinner-sm"></span> ${randomMessage}`, null, true);

  try {
    // Get the user's language preference from extension storage
    const language = await getLanguagePreference();
    
    // The `getAIResponse` function will be exposed by content.js
    const aiResponse = await window.getAIResponse(currentPatchContent, conversationHistory, language);

    // Remove typing indicator
    const chatLog = document.getElementById('chat-log');
    const spinner = chatLog.querySelector('.gl-spinner');
    if (spinner) {
      // Find the chat-message-wrapper by traversing up the DOM tree
      let messageWrapper = spinner.closest('.chat-message-wrapper');
      if (messageWrapper && messageWrapper.parentNode === chatLog) {
        chatLog.removeChild(messageWrapper);
      } else if (messageWrapper) {
        // Fallback: if found but not direct child, try remove() which is safer
        messageWrapper.remove();
      }
    }

    // Extract the response text with fallback handling
    // Handle the nested response structure: { status: "success", review: { response: "..." } }
    const responseText = aiResponse.review?.response || aiResponse.response || aiResponse.content || aiResponse;
    // Log only metadata, not the actual response text
    dbgLog('Response text extracted:', {
      hasResponse: !!responseText,
      responseLength: responseText?.length || 0
    });
    
    // Store raw response text for feedback querying (use original response before markdown processing)
    const rawResponseText = responseText;

    // Ensure copy and post buttons are loaded so the response has both (e.g. Generate PR description)
    if (!attachCopyButtonToItem || !attachPostCommentButtonToItem) {
      await initCopyButtonUtils();
    }
    appendToChatLog('ai', responseText, rawResponseText);
    conversationHistory.push({ role: 'model', content: responseText });

    // Append context banner once, right after the first AI message (cloud only — Ollama has no full-repo tool context)
    if (
      chatLog &&
      !chatLog.querySelector('.thinkreview-context-banner') &&
      aiResponse.provider !== 'ollama' &&
      aiResponse.provider !== 'openrouter'
    ) {
      const contextType = aiResponse.contextType || 'patch_only';
      chatLog.appendChild(createContextBanner(contextType));
    }

  } catch (error) {
    // Log error details for debugging, but don't show the full error to users
    // if (error.isRateLimit) {
    //   console.warn('Rate limit reached for conversational review:', {
    //     message: error.rateLimitMessage,
    //     retryAfter: error.retryAfter,
    //     minutes: Math.ceil((error.retryAfter || 900) / 60)
    //   });
    // } else {
    //   console.error('Error getting AI response:', error.message);
    // }
    
    // Remove typing indicator
    const chatLog = document.getElementById('chat-log');
    const spinner = chatLog.querySelector('.gl-spinner');
    if (spinner) {
      // Find the chat-message-wrapper by traversing up the DOM tree
      let messageWrapper = spinner.closest('.chat-message-wrapper');
      if (messageWrapper && messageWrapper.parentNode === chatLog) {
        chatLog.removeChild(messageWrapper);
      } else if (messageWrapper) {
        // Fallback: if found but not direct child, try remove() which is safer
        messageWrapper.remove();
      }
    }
    
    if (error.isLimitExceeded && typeof window.showUpgradeMessage === 'function') {
      await window.showUpgradeMessage(
        error.currentCount || error.limitDetails?.monthlyLimit || error.monthlyLimit || error.dailyLimit || 30,
        error.limitDetails?.monthlyLimit ?? error.monthlyLimit ?? error.dailyLimit ?? 30,
        null,
        error.purchasedReviewCredits ?? null,
        { skipLoader: true, limitDetails: error.limitDetails || null }
      );
      return;
    }

    // Check if this is a rate limit error
    let errorMessage = 'Sorry, something went wrong. Please try again.';
    if (error.isRateLimit) {
      errorMessage = '🚫 Rate limit reached! You\'ve made too many requests in a short time. Please wait a few minutes before trying again. This helps us provide quality service to all users.';
    } else if (error.message && error.message.includes('Ollama')) {
      try {
        const mod = await getOllamaBrowserExtensionCorsMessageModule();
        errorMessage = mod.getOllamaCorsHelpMarkdown();
      } catch {
        /* keep default errorMessage */
      }
    }
    if (errorMessage === 'Sorry, something went wrong. Please try again.' && error.message && (error.message.includes('429') || error.message.includes('403'))) {
      // Fallback for errors that might not have the proper error properties
      if (error.message.includes('403')) {
        errorMessage = '🚫 Rate limit reached! You\'ve made too many requests in a short time. Please wait a few minutes before trying again. This helps us provide quality service to all users.';
      } else {
        errorMessage = 'Daily review limit exceeded. Please upgrade to continue.';
      }
    }
    
    appendToChatLog('ai', errorMessage);
  } finally {
    chatInput.disabled = false;
    sendButton.disabled = false;
    chatInput.focus();
  }
}

const THINKREVIEW_NEWS_BANNER_DISMISSED_KEY = 'thinkreview-news-banner-dismissed-version';

/** Cached dynamic import so repeated reviews do not pay import() microtask churn. */
let thinkReviewNewsBannerCloudModulePromise = null;
function getThinkReviewNewsBannerCloudModule() {
  return (thinkReviewNewsBannerCloudModulePromise ??= import(
    chrome.runtime.getURL('services/cloud-service.js')
  ));
}

/**
 * Remote-config news banner above the metadata bar; dismiss persists per news `version`.
 * Non-blocking: callers must not await this so review UI is not delayed by the news HTTP call.
 */
function trackUpgradePath(eventName, params) {
  import(chrome.runtime.getURL('utils/analytics-service.js'))
    .then((analyticsModule) => analyticsModule.trackUserAction(eventName, {
      context: 'integrated_panel',
      ...params
    }))
    .catch(() => {});
}

let upgradePathStorageWatched = false;

/** Re-render the plan badge and upgrade line when fresh account data reaches storage. */
function watchUpgradePathStorage() {
  if (upgradePathStorageWatched) return;
  upgradePathStorageWatched = true;
  import(chrome.runtime.getURL('components/utils/upgrade-paths.js'))
    .then(({ UPGRADE_PATH_STORAGE_KEYS }) => {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (UPGRADE_PATH_STORAGE_KEYS.some((key) => key in changes)) void refreshUpgradePaths();
      });
    })
    .catch((error) => {
      upgradePathStorageWatched = false;
      dbgWarn('Could not watch account data for the upgrade line:', error);
    });
}

let upgradeLineImpressionKey = null;

/**
 * Plan badge in the header, and one line under the news banner that says where the account
 * can go next (starter credits left and the first-month offer, or the next plan up).
 * Non-blocking: callers must not await this, it may fetch the offer from the server.
 */
async function refreshUpgradePaths() {
  const line = document.getElementById('review-upgrade-line');
  const label = document.getElementById('review-subscription-label');
  try {
    const paths = await import(chrome.runtime.getURL('components/utils/upgrade-paths.js'));
    const [{ badge, path }, dismissed] = await Promise.all([
      paths.readUpgradeState(),
      paths.readUpgradeLineDismissals()
    ]);

    if (label) {
      label.replaceChildren();
      label.className = 'thinkreview-header-subscription thinkreview-header-subscription-' + badge.slug;
      // Accounts without a plan get the offer as the badge itself.
      if (badge.plan === 'free' && path) {
        const chip = document.createElement('a');
        chip.href = path.url;
        chip.target = '_blank';
        chip.rel = 'noopener noreferrer';
        chip.className = 'thinkreview-header-upgrade-chip';
        chip.textContent = path.cta;
        chip.setAttribute('aria-label', `${path.cta}. You are on the free plan.`);
        chip.addEventListener('click', (event) => {
          event.stopPropagation();
          trackUpgradePath('upgrade_button_clicked', { surface: 'header_chip', screen_variant: path.kind, url: path.url });
        });
        label.classList.add('thinkreview-header-subscription-offer');
        label.appendChild(chip);
      } else {
        label.textContent = badge.label;
      }
    }

    if (!line) return;
    line.replaceChildren();
    line.classList.add('gl-hidden');
    if (!paths.shouldShowUpgradeLine(path, dismissed)) return;

    const inner = document.createElement('div');
    inner.className = 'thinkreview-upgrade-line-inner';
    if (path.urgent) inner.classList.add('is-urgent');

    const text = document.createElement('div');
    text.className = 'thinkreview-upgrade-line-text';
    text.textContent = path.message;

    const cta = document.createElement('a');
    cta.href = path.url;
    cta.target = '_blank';
    cta.rel = 'noopener noreferrer';
    cta.className = 'thinkreview-upgrade-line-cta';
    cta.textContent = path.cta;
    cta.addEventListener('click', () => {
      trackUpgradePath('upgrade_button_clicked', { surface: 'post_review', screen_variant: path.kind, url: path.url });
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'thinkreview-upgrade-line-close';
    closeBtn.setAttribute('aria-label', 'Hide this for a few days');
    closeBtn.textContent = '\u00d7';
    closeBtn.addEventListener('click', () => {
      line.replaceChildren();
      line.classList.add('gl-hidden');
      void paths.dismissUpgradeLine(path.kind);
      trackUpgradePath('upgrade_line_dismissed', { surface: 'post_review', screen_variant: path.kind });
    });

    inner.append(text, cta, closeBtn);
    line.appendChild(inner);
    line.classList.remove('gl-hidden');

    // One impression per kind and message, not one per storage change.
    const impressionKey = `${path.kind}|${path.message}`;
    if (upgradeLineImpressionKey !== impressionKey) {
      upgradeLineImpressionKey = impressionKey;
      trackUpgradePath('upgrade_impression', { surface: 'post_review', screen_variant: path.kind });
    }
  } catch (error) {
    dbgWarn('Upgrade line failed:', error);
  }
}

async function refreshThinkReviewNewsBanner() {
  const el = document.getElementById('review-news-banner');
  if (!el) return;

  el.replaceChildren();
  el.classList.add('gl-hidden');

  try {
    const cloudModule = await getThinkReviewNewsBannerCloudModule();
    const [storage, news] = await Promise.all([
      chrome.storage.local.get([THINKREVIEW_NEWS_BANNER_DISMISSED_KEY]),
      cloudModule.CloudService.fetchNewsMessageThinkReview()
    ]);

    if (!news || !news.message || !news.version) {
      return;
    }

    const dismissed = storage[THINKREVIEW_NEWS_BANNER_DISMISSED_KEY];
    if (dismissed != null && String(dismissed) === String(news.version)) {
      return;
    }

    const inner = document.createElement('div');
    inner.className = 'thinkreview-news-banner-inner';

    const body = document.createElement('div');
    body.className = 'thinkreview-news-banner-body';

    const textWrap = document.createElement('div');
    textWrap.className = 'thinkreview-news-banner-text';
    textWrap.textContent = news.message;

    body.appendChild(textWrap);

    const ctaUrl = typeof news.ctaUrl === 'string' && news.ctaUrl.trim() ? news.ctaUrl.trim() : null;
    const ctaTitle =
      typeof news.ctaTitle === 'string' && news.ctaTitle.trim() ? news.ctaTitle.trim() : null;
    if (ctaUrl && ctaTitle) {
      const cta = document.createElement('a');
      cta.href = ctaUrl;
      cta.target = '_blank';
      cta.rel = 'noopener noreferrer';
      cta.className = 'thinkreview-news-banner-cta';
      cta.textContent = ctaTitle;
      body.appendChild(cta);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'thinkreview-news-banner-close';
    closeBtn.setAttribute('aria-label', 'Dismiss announcement');
    closeBtn.textContent = '\u00d7';
    closeBtn.addEventListener('click', async () => {
      try {
        await chrome.storage.local.set({
          [THINKREVIEW_NEWS_BANNER_DISMISSED_KEY]: news.version
        });
      } catch (storeErr) {
        dbgWarn('Failed to persist news banner dismissal:', storeErr);
      }
      el.replaceChildren();
      el.classList.add('gl-hidden');
    });

    inner.appendChild(body);
    inner.appendChild(closeBtn);
    el.appendChild(inner);
    el.classList.remove('gl-hidden');
  } catch (error) {
    dbgWarn('ThinkReview news banner failed:', error);
  }
}

/**
 * Score popup, notification dot, shake, and completion bubble when panel is minimized.
 * @param {Object} review
 * @param {boolean} isSeverityFormat
 * @param {boolean} [isPartial] - Only part of the changes was reviewed
 */
async function runReviewCompletionEffects(review, isSeverityFormat, isPartial = false) {
  const panel = document.getElementById('gitlab-mr-integrated-review');
  if (!panel || !panel.classList.contains('thinkreview-panel-minimized-to-button')) {
    return;
  }

  if (!isSeverityFormat && review.metrics) {
    try {
      const scorePopupModule = await import(chrome.runtime.getURL('components/popup-modules/score-popup.js'));
      scorePopupModule.showScorePopupOnButton(review.metrics.overallScore);
    } catch (error) {
      dbgWarn('Failed to load score popup module:', error);
    }
  }

  try {
    const notificationModule = await import(chrome.runtime.getURL('components/popup-modules/button-notification.js'));
    notificationModule.showButtonNotification();
  } catch (error) {
    dbgWarn('Failed to load button notification module:', error);
  }

  try {
    const triggerResolver = await import(chrome.runtime.getURL('components/popup-modules/trigger-resolver.js'));
    const triggerEl = triggerResolver.getActiveTriggerElement();
    if (triggerEl) {
      const effectsModule = await import(chrome.runtime.getURL('components/popup-modules/completion-effects.js'));
      effectsModule.runTriggerShake(triggerEl);
    }
    const bubbleModule = await import(chrome.runtime.getURL('components/popup-modules/completion-message-bubble.js'));
    const text = bubbleModule.getCompletionBubbleText(review, isSeverityFormat, { isPartial });
    if (text && triggerEl) {
      bubbleModule.showBubble(triggerEl, text, 5000, bubbleModule.getCompletionBubbleIcon(review, isSeverityFormat));
    }
  } catch (error) {
    dbgWarn('Failed to run completion effects (shake/bubble):', error);
  }
}

/**
 * Populate the shared suggested follow-up questions list (1 static + up to 3 AI-generated).
 * Used by both scoring and severity layouts.
 * @param {{suggestedQuestions?: string[]}|null|undefined} review
 */
function populateSuggestedQuestions(review) {
  const suggestedQuestionsContainer = document.getElementById('suggested-questions');
  const suggestedQuestionsOuter = document.getElementById('suggested-questions-container');
  if (!suggestedQuestionsContainer || !suggestedQuestionsOuter) return;

  suggestedQuestionsContainer.replaceChildren();

  const fullMRCommentPrompt = "Act as a senior software engineer reviewing this Pull Request. Provide a professional response ready to post. Address the author by name if it is available in the patch. Mention critical issues or actionable suggestions only if they are present; otherwise, provide a standard approval. Provide the comment text only, without preamble, emojis, or explanations.";
  const shortDisplayText = "Generate a comment I can post on this MR";

  const staticQuestionButton = document.createElement('button');
  staticQuestionButton.className = 'thinkreview-suggested-question-btn static-question';
  staticQuestionButton.setAttribute('data-question', fullMRCommentPrompt);
  staticQuestionButton.setAttribute('title', 'Click to generate a comment ready to post on this Merge Request');

  const buttonContent = document.createElement('span');
  buttonContent.className = 'thinkreview-button-content';
  buttonContent.textContent = shortDisplayText;
  staticQuestionButton.appendChild(buttonContent);
  suggestedQuestionsContainer.appendChild(staticQuestionButton);

  const suggestedQuestions = Array.isArray(review?.suggestedQuestions) ? review.suggestedQuestions : [];
  if (suggestedQuestions.length > 0) {
    const questionsToShow = suggestedQuestions.slice(0, 3);
    questionsToShow.forEach((question) => {
      const questionButton = document.createElement('button');
      questionButton.className = 'thinkreview-suggested-question-btn';
      const label = document.createElement('span');
      label.className = 'thinkreview-button-content';
      label.textContent = question;
      questionButton.appendChild(label);
      questionButton.setAttribute('data-question', question);
      questionButton.setAttribute('title', 'Click to ask this question');
      suggestedQuestionsContainer.appendChild(questionButton);
    });
  }

  suggestedQuestionsOuter.classList.remove('gl-hidden');
}

/**
 * Render severity-layout review sections (PR description + issues).
 * Hides scoring-layout containers.
 * @param {Object} review
 * @param {Object} containers
 * @param {HTMLElement|null} containers.reviewMetricsContainer
 * @param {HTMLElement|null} containers.severityContainer
 * @param {HTMLElement|null} containers.summaryContainer
 * @param {HTMLElement|null} containers.suggestionsContainer
 * @param {HTMLElement|null} containers.securityContainer
 * @param {HTMLElement|null} containers.practicesContainer
 * @param {boolean} [isPartial] - Only part of the changes was reviewed
 */
async function renderSeverityReviewSections(review, containers, isPartial = false) {
  const {
    reviewMetricsContainer,
    severityContainer,
    summaryContainer,
    suggestionsContainer,
    securityContainer,
    practicesContainer
  } = containers;

  // Hide scoring-layout sections
  if (reviewMetricsContainer) {
    const previousScorecard = reviewMetricsContainer.querySelector('.thinkreview-quality-scorecard');
    if (previousScorecard && typeof previousScorecard._cleanupMetricListeners === 'function') {
      previousScorecard._cleanupMetricListeners();
    }
    reviewMetricsContainer.replaceChildren();
    reviewMetricsContainer.classList.add('gl-hidden');
  }
  if (summaryContainer) summaryContainer.classList.add('gl-hidden');
  if (suggestionsContainer) suggestionsContainer.classList.add('gl-hidden');
  if (securityContainer) securityContainer.classList.add('gl-hidden');
  if (practicesContainer) practicesContainer.classList.add('gl-hidden');

  // Render severity layout
  if (severityContainer) {
    try {
      const severityModule = await import(chrome.runtime.getURL('components/severity-review-layout.js'));
      severityModule.renderSeverityLayout(severityContainer, review, {
        markdownToHtml,
        preprocessAIResponse,
        attachCopyButtonToItem,
        attachPostCommentButtonToItem,
        applySimpleSyntaxHighlighting,
        isPartial,
        onVerdictAction: (event, details = {}) => {
          import(chrome.runtime.getURL('utils/analytics-service.js'))
            .then((analyticsModule) => analyticsModule.trackUserAction(`review_verdict_${event}`, {
              context: 'integrated_review_panel',
              ...details
            }))
            .catch(() => {});
          // Same request as the first suggested question, so both buttons give the same comment.
          if (event === 'approval_comment') {
            document.querySelector('#suggested-questions .static-question')?.click();
          }
        },
        onIssueClick: (plainText, severity) => {
          const severityLabel = severity === 'critical' ? 'critical issue'
            : severity === 'high' ? 'high issue'
            : 'low issue';
          const query = `Can you provide more details about this ${severityLabel}? ${plainText}`;
          import(chrome.runtime.getURL('utils/analytics-service.js'))
            .then((analyticsModule) => {
              analyticsModule.trackUserAction('review_item_clicked', {
                context: 'integrated_review_panel',
                category: `severity_${severity || 'unknown'}`,
                source: 'issue_click'
              }).catch(() => {});
              analyticsModule.trackUserAction('chat_message_sent', {
                context: 'integrated_review_panel',
                source: 'issue_click',
                message_length: (plainText || '').length
              }).catch(() => {});
            })
            .catch(() => {});
          handleSendMessage(query);
        }
      });
    } catch (error) {
      dbgWarn('Failed to load severity review layout:', error);
      severityContainer.classList.add('gl-hidden');
    }
  }
}

/**
 * Render scoring-layout review sections (metrics, summary, lists).
 * Hides severity-layout containers.
 * @param {Object} review
 * @param {Object} containers
 * @param {HTMLElement|null} containers.reviewMetricsContainer
 * @param {HTMLElement|null} containers.severityContainer
 * @param {HTMLElement|null} containers.summaryContainer
 * @param {HTMLElement|null} containers.reviewSummary
 * @param {HTMLElement|null} containers.reviewSuggestions
 * @param {HTMLElement|null} containers.reviewSecurity
 * @param {HTMLElement|null} containers.reviewPractices
 * @param {Object|null} integrationOpts
 */
async function renderScoringReviewLayout(review, containers, integrationOpts = null) {
  const {
    reviewMetricsContainer,
    severityContainer,
    summaryContainer,
    reviewSummary,
    reviewSuggestions,
    reviewSecurity,
    reviewPractices
  } = containers;

  // Scoring layout — hide severity container and show scoring sections
  if (severityContainer) {
    severityContainer.replaceChildren();
    severityContainer.classList.add('gl-hidden');
  }
  if (summaryContainer) summaryContainer.classList.remove('gl-hidden');
  // suggestions/security/practices visibility is controlled by populateList below

  // Render quality scorecard if metrics are available
  if (reviewMetricsContainer) {
    // Clean up previous scorecard event listeners before clearing
    const previousScorecard = reviewMetricsContainer.querySelector('.thinkreview-quality-scorecard');
    if (previousScorecard && typeof previousScorecard._cleanupMetricListeners === 'function') {
      previousScorecard._cleanupMetricListeners();
    }
    
    reviewMetricsContainer.replaceChildren(); // Clear previous content
    if (review.metrics) {
      try {
        const scorecardModule = await import(chrome.runtime.getURL('components/quality-scorecard.js'));
        
        // Define metric click handler
        const handleMetricClick = (metricName, score) => {
          // Map metric names to user-friendly labels
          const metricLabels = {
            'overall': 'Overall',
            'codeQuality': 'Code Quality',
            'security': 'Security',
            'bestPractices': 'Best Practices'
          };
          
          const metricLabel = metricLabels[metricName] || metricName;
          
          // Format the query asking about the score
          const query = `Why was the ${metricLabel} score ${score}? Can you explain what factors contributed to this score and provide specific recommendations on how to achieve a higher score?`;
          
          // Send the message to conversational review (scrolling is handled automatically by appendToChatLog)
          handleSendMessage(query);
        };
        
        const scorecardElement = scorecardModule.renderQualityScorecard(review.metrics, handleMetricClick);
        if (scorecardElement) {
          reviewMetricsContainer.appendChild(scorecardElement);
          reviewMetricsContainer.classList.remove('gl-hidden');
        } else {
          reviewMetricsContainer.classList.add('gl-hidden');
        }
      } catch (error) {
        dbgWarn('Failed to load quality scorecard component:', error);
        reviewMetricsContainer.classList.add('gl-hidden');
      }
    } else {
      reviewMetricsContainer.classList.add('gl-hidden');
    }
  }

  // Setup copy-all review button in the quality scorecard header (rendered above)
  const copyAllButton = document.getElementById('copy-all-review-btn');
  if (copyAllButton && !copyAllButton.dataset.copyBound) {
    copyAllButton.dataset.copyBound = '1';
    copyAllButton.addEventListener('click', async (e) => {
      e.stopPropagation();

      if (!currentReviewData) return;

      let markdown = '';
      try {
        const module = await import(chrome.runtime.getURL('components/utils/review-markdown.js'));
        markdown = module.buildReviewMarkdown(currentReviewData);
      } catch (error) {
        dbgWarn('Failed to load review markdown utils:', error);
        return;
      }
      if (!markdown.trim()) return;

      try {
        await navigator.clipboard.writeText(markdown);

        // Show success feedback (green checkmark)
        const originalHTML = copyAllButton.innerHTML;
        copyAllButton.innerHTML = `
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17z" fill="currentColor"/>
          </svg>
        `;
        copyAllButton.style.color = '#4ade80';
        setTimeout(() => {
          copyAllButton.innerHTML = originalHTML;
          copyAllButton.style.color = '';
        }, 2000);

        // Track copy-all action
        try {
          const analyticsModule = await import(chrome.runtime.getURL('utils/analytics-service.js'));
          analyticsModule.trackUserAction('copy_button', {
            context: 'integrated_review_panel',
            copy_kind: 'copy_all'
          }).catch(() => {});
        } catch (error) { /* silent */ }
      } catch (error) {
        dbgWarn('Failed to copy all review content:', error);

        // Show error feedback
        const originalHTML = copyAllButton.innerHTML;
        copyAllButton.innerHTML = `
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z" fill="currentColor"/>
          </svg>
        `;
        copyAllButton.style.color = '#ef4444';
        setTimeout(() => {
          copyAllButton.innerHTML = originalHTML;
          copyAllButton.style.color = '';
        }, 2000);
      }
    });
  }

  /**
   * Helper function to extract plain text from HTML content
   * @param {string} html - HTML string to extract text from
   * @returns {string} Plain text content
   */
  const extractPlainText = (html) => {
    const tempDiv = document.createElement('div');
    tempDiv.innerHTML = html;
    return tempDiv.textContent || tempDiv.innerText || '';
  };

  // Populate static review content
  const summaryHtml = markdownToSummaryHtml
    ? markdownToSummaryHtml(review.summary || 'No summary provided.')
    : markdownToHtml(preprocessAIResponse(review.summary || 'No summary provided.'));
  reviewSummary.innerHTML = summaryHtml;
  // Highlight code in summary
  applySimpleSyntaxHighlighting(reviewSummary);

  // Make the summary clickable
  reviewSummary.classList.add('thinkreview-clickable-item');
  reviewSummary.style.cursor = 'pointer';
  
  // Prevent clicks on nested links from triggering the summary click handler
  const summaryLinks = reviewSummary.querySelectorAll('a');
  summaryLinks.forEach(link => {
    link.addEventListener('click', (e) => {
      e.stopPropagation(); // Prevent the summary click handler from triggering
    });
  });
  
  // Add click handler for the summary
  reviewSummary.addEventListener('click', () => {
    // Extract plain text from the summary
    const summaryText = extractPlainText(summaryHtml).trim();
    
    // Format the query to ask for more details about the PR
    const query = `Can you provide more details about this PR Summary? ${summaryText}`;
    
    // Send the message to conversational review (scrolling is handled automatically by appendToChatLog)
    handleSendMessage(query);
  });

  // Add copy button to summary
  const summaryWrapper = reviewSummary.parentElement;
  if (summaryWrapper && summaryWrapper.classList.contains('thinkreview-item-wrapper') && attachCopyButtonToItem) {
    attachCopyButtonToItem(reviewSummary, summaryWrapper);
    if (attachPostCommentButtonToItem) {
      attachPostCommentButtonToItem(summaryWrapper, () => extractPlainText(summaryHtml).trim());
    }
  }

  // Generate PR description button: send a dedicated prompt and show result in chat (attach once)
  const generatePrDescBtn = document.getElementById('generate-pr-description-btn');
  if (generatePrDescBtn && !generatePrDescBtn.dataset.prDescBound) {
    generatePrDescBtn.dataset.prDescBound = '1';
    generatePrDescBtn.addEventListener('click', async () => {
      // Track PR description generation
      try {
        const analyticsModule = await import(chrome.runtime.getURL('utils/analytics-service.js'));
        analyticsModule.trackUserAction('generate_pr_description_clicked', {
          context: 'integrated_review_panel'
        }).catch(() => {});
      } catch (error) { /* silent */ }
      
      handleSendMessage('Write a concise PR/MR description suitable for the merge request description field. Output only the description text, ready to paste.');
    });
  }

  /** Appended when clicking a suggestion on the main Review tab (Suggestions list). */
  const promptAskSuggestedCodeWithLines =
    'Please include a concrete suggested code change with file path and line numbers in the file so I can copy and apply it.';

  let ideAssistIntegration = null;
  try {
    const prefMod = await import(chrome.runtime.getURL('utils/ide-integration/ide-assist-preference.js'));
    const factoryMod = await import(chrome.runtime.getURL('utils/ide-integration/ide-assist-integration-factory.js'));
    const ideAssistTarget = await prefMod.getIdeAssistTarget();
    ideAssistIntegration = await factoryMod.createIdeAssistIntegrationForTarget(ideAssistTarget, integrationOpts, {
      warn: dbgWarn
    });
  } catch (error) {
    dbgWarn('Failed to initialize IDE assist integration for review list', error);
  }

  const populateList = (element, items, category) => {
    element.replaceChildren(); // Clear previous items
    if (items && items.length > 0) {
      items.forEach(item => {
        const li = document.createElement('li');
        li.className = 'thinkreview-list-item';
        
        // Create wrapper for content and copy button
        const itemWrapper = document.createElement('div');
        itemWrapper.className = 'thinkreview-item-wrapper';
        
        // Create content div
        const contentDiv = document.createElement('div');
        contentDiv.className = 'thinkreview-item-content';
        // Parse markdown so code fences become <pre><code> blocks
        const itemHtml = markdownToHtml(preprocessAIResponse(String(item || '')));
        contentDiv.innerHTML = itemHtml;
        
        // Make the content clickable
        contentDiv.classList.add('thinkreview-clickable-item');
        contentDiv.style.cursor = 'pointer';
        
        // Add click handler for content
        contentDiv.addEventListener('click', async () => {
          // Track review item click
          try {
            const analyticsModule = await import(chrome.runtime.getURL('utils/analytics-service.js'));
            analyticsModule.trackUserAction('review_item_clicked', {
              context: 'integrated_review_panel',
              category: category
            }).catch(() => {});
            analyticsModule.trackUserAction('chat_message_sent', {
              context: 'integrated_review_panel',
              source: 'finding_click',
              category,
              message_length: extractPlainText(itemHtml).trim().length
            }).catch(() => {});
          } catch (error) { /* silent */ }
          
          // Extract plain text from the item
          const itemText = extractPlainText(itemHtml).trim();
          
          // Format the query based on category
          let query = '';
          if (category === 'suggestion') {
            query = `Can you provide more details about this suggestion? ${promptAskSuggestedCodeWithLines} ${itemText}`;
          } else if (category === 'security') {
            query = `Can you provide more details about this security issue? ${itemText}`;
          } else if (category === 'practice') {
            query = `Can you provide more details about this best practice? ${itemText}`;
          } else {
            query = `Can you provide more details about this? ${itemText}`;
          }
          
          // Send the message to conversational review (scrolling is handled automatically by appendToChatLog)
          handleSendMessage(query);
        });
        
        // Append content to wrapper
        itemWrapper.appendChild(contentDiv);
        
        // Attach copy button to the wrapper
        if (attachCopyButtonToItem) {
          attachCopyButtonToItem(contentDiv, itemWrapper);
        }

        if (attachPostCommentButtonToItem) {
          attachPostCommentButtonToItem(itemWrapper, () => extractPlainText(itemHtml).trim());
        }

        if (
          (category === 'suggestion' || category === 'practice' || category === 'security') &&
          ideAssistIntegration
        ) {
          ideAssistIntegration.attachToReviewListRow({
            itemWrapper,
            itemPlainText: extractPlainText(itemHtml).trim(),
            listCategory: category
          });
        }

        // Append wrapper to list item
        li.appendChild(itemWrapper);
        element.appendChild(li);
      });
      element.closest('.gl-mb-4').classList.remove('gl-hidden');
    } else {
      element.closest('.gl-mb-4').classList.add('gl-hidden');
    }
  };

  populateList(reviewSuggestions, review.suggestions, 'suggestion');
  populateList(reviewSecurity, review.securityIssues, 'security');
  populateList(reviewPractices, review.bestPractices, 'practice');
  // Highlight code within lists and entire scroll container
  const scrollContainer = document.getElementById('review-scroll-container');
  applySimpleSyntaxHighlighting(scrollContainer);
}

async function displayIntegratedReview(
  review,
  patchContent,
  patchSize = null,
  subscriptionType = null,
  modelUsed = null,
  isCached = false,
  provider = null,
  ollamaMeta = null,
  openrouterMeta = null,
  integrationOpts = null
) {
  // Store review data for copy-all functionality
  currentReviewData = review;

  const integratedPanelEl = document.getElementById('gitlab-mr-integrated-review');
  if (integratedPanelEl) {
    integratedPanelEl.thinkreviewIntegrationOpts = integrationOpts;
  }

  // Ensure copy + post button utils are loaded
  if (!attachCopyButtonToItem || !attachPostCommentButtonToItem) {
    await initCopyButtonUtils();
  }

  // Check if there was a JSON parsing error (safety check)
  if (review.parsingError === true) {
    dbgWarn('JSON parsing error detected in review object');
    const errorMessage = review.errorMessage 
      ? `Unable to parse AI response: ${review.errorMessage}. Please try regenerating the review.`
      : 'The AI generated a response that could not be parsed. Please try regenerating the review or report this issue at https://thinkreview.dev/bug-report';
    await showIntegratedReviewError(errorMessage);
    return;
  }
  
  // Stop the enhanced loader
  stopEnhancedLoader();

  // Ensure the Review tab is active (panel may have been on a different tab when the loader started)
  switchToReviewTab();
  
  // Hide loading indicator on button when review completes
  try {
    const loadingModule = await import(chrome.runtime.getURL('components/popup-modules/button-loading-indicator.js'));
    loadingModule.hideButtonLoadingIndicator();
  } catch (error) {
    // Silently fail if module not available
    dbgWarn('Failed to hide loading indicator:', error);
  }

  const reviewLoading = document.getElementById('review-loading');
  const reviewContent = document.getElementById('review-content');
  const reviewError = document.getElementById('review-error');
  const tokenError = document.getElementById('review-azure-token-error');
  const loginPrompt = document.getElementById('review-login-prompt');

  if (!reviewLoading || !reviewContent || !reviewError) {
    dbgWarn('Review panel elements not found (panel may have been closed or navigated away)');
    showPanelRecoveryMessage();
    return;
  }

  // Static review elements
  const reviewSummary = document.getElementById('review-summary');
  const reviewSuggestions = document.getElementById('review-suggestions');
  const reviewSecurity = document.getElementById('review-security');
  const reviewPractices = document.getElementById('review-practices');
  const reviewMetricsContainer = document.getElementById('review-metrics-container');
  const patchSizeBanner = document.getElementById('review-patch-size-banner');

  // Hide loading indicator and other states, show the main content area
  reviewLoading.classList.add('gl-hidden');
  reviewError.classList.add('gl-hidden');
  const reviewScrollMain = document.getElementById('review-scroll-main');
  if (reviewScrollMain) reviewScrollMain.classList.remove('gl-hidden');
  if (tokenError) tokenError.classList.add('gl-hidden');
  if (loginPrompt) loginPrompt.classList.add('gl-hidden');
  reviewContent.classList.remove('gl-hidden');

  // Clean up any previously shown upgrade/limit message so the review UI is
  // fully restored when the API returns a success (e.g. after daily count resets).
  clearUpgradeMessage(reviewContent);

  // Update subscription type in header (Free, Lite, Premium, Teams)
  // Always read from storage (getUserSubscriptionDataThinkReview) - stored by background via REFRESH_USER_DATA_STORAGE / GET_USER_DATA_WITH_SUBSCRIPTION
  const storage = await chrome.storage.local.get(['userSubscriptionData']);
  const subscriptionTypeForDisplay = storage.userSubscriptionData?.userSubscriptionType || 'Free';

  const subscriptionLabel = document.getElementById('review-subscription-label');
  if (subscriptionLabel) {
    // Shown at once from what is stored; refreshUpgradePaths() then adds the offer, if any.
    const raw = (subscriptionTypeForDisplay ?? '').toString().trim().toLowerCase();
    const known = { basic: 'Basic', lite: 'Lite', teams: 'Teams', professional: 'Professional', premium: 'Professional' };
    const displayName = known[raw] || 'Free';
    subscriptionLabel.textContent = displayName;
    subscriptionLabel.className = 'thinkreview-header-subscription thinkreview-header-subscription-' + displayName.toLowerCase();
  }

  void refreshThinkReviewNewsBanner();
  void refreshUpgradePaths();
  watchUpgradePathStorage();

  // Render patch size / metadata banner (Ollama-specific bar vs cloud bar)
  if (patchSizeBanner) {
    try {
      const metadataModule = await import(chrome.runtime.getURL('components/review-metadata-bar.js'));
      const reviewRequestLabel = metadataModule.formatReviewRequestLabel(
        integrationOpts?.platform ?? null,
        integrationOpts?.mrId ?? null
      );
      if (provider === 'ollama' && ollamaMeta) {
        metadataModule.renderOllamaMetadataBar(
          patchSizeBanner,
          ollamaMeta,
          {
            onSwitchToCloud() {
              document.dispatchEvent(new CustomEvent('thinkreview-switch-to-cloud'));
            },
            getModels() {
              return new Promise((resolve) => {
                chrome.runtime.sendMessage({ type: 'GET_OLLAMA_MODELS' }, (response) => {
                  if (chrome.runtime.lastError || !response) {
                    resolve([]);
                    return;
                  }
                  resolve(response.models || []);
                });
              });
            },
            onModelChange(modelName) {
              document.dispatchEvent(new CustomEvent('thinkreview-ollama-model-changed', { detail: { model: modelName } }));
            }
          },
          reviewRequestLabel
        );
      } else if (provider === 'openrouter' && openrouterMeta) {
        metadataModule.renderOpenRouterMetadataBar(
          patchSizeBanner,
          openrouterMeta,
          {
            onSwitchToCloud() {
              document.dispatchEvent(new CustomEvent('thinkreview-switch-to-cloud'));
            }
          },
          reviewRequestLabel
        );
      } else {
        metadataModule.renderReviewMetadataBar(
          patchSizeBanner,
          patchSize,
          subscriptionTypeForDisplay,
          modelUsed,
          isCached,
          reviewRequestLabel,
          { isGateway: provider === 'self-hosted' }
        );
      }
    } catch (error) {
      dbgWarn('Failed to load review metadata bar:', error);
      patchSizeBanner.classList.add('gl-hidden');
    }
  }

  // Determine if the patch was forcibly truncated due to free-tier limits
  const wasForcedTruncated = !!(patchSize && patchSize.wasForcedTruncated);

  const isSeverityFormat = review.reviewFormat === 'severity';
  const severityContainer = document.getElementById('review-severity-container');
  const summaryContainer = document.getElementById('review-summary-container');
  const suggestionsContainer = document.getElementById('review-suggestions-container');
  const securityContainer = document.getElementById('review-security-container');
  const practicesContainer = document.getElementById('review-practices-container');
  if (isSeverityFormat) {
    await renderSeverityReviewSections(review, {
      reviewMetricsContainer,
      severityContainer,
      summaryContainer,
      suggestionsContainer,
      securityContainer,
      practicesContainer
    }, wasForcedTruncated);
  } else {
    await renderScoringReviewLayout(review, {
      reviewMetricsContainer,
      severityContainer,
      summaryContainer,
      reviewSummary,
      reviewSuggestions,
      reviewSecurity,
      reviewPractices
    }, integrationOpts);
  }

  populateSuggestedQuestions(review);

  await runReviewCompletionEffects(review, isSeverityFormat, wasForcedTruncated);

  // Show initial review feedback buttons
  // Use mrUrl to query the review document
  const initialFeedbackContainer = document.getElementById('initial-review-feedback-container');
  if (initialFeedbackContainer) {
    // Get the full MR/PR URL
    const mrUrl = window.location.href;
    
    if (mrUrl) {
      initialFeedbackContainer.classList.remove('gl-hidden');
      // Pass mrUrl as the identifier (null for aiResponse)
      setupFeedbackButtons(initialFeedbackContainer, null, mrUrl);
    } else {
      dbgWarn('Cannot get mrUrl');
      initialFeedbackContainer.classList.add('gl-hidden');
    }
  }

  // Left actions (Custom Rules + Add an Agent) for both scoring and severity layouts
  const severityFeedbackActions = document.getElementById('severity-feedback-actions');
  const severityCustomRulesBtn = document.getElementById('severity-custom-rules-btn');
  const severityAddAgentBtn = document.getElementById('severity-add-agent-btn');
  if (severityFeedbackActions) {
    severityFeedbackActions.classList.remove('gl-hidden');
    initialFeedbackContainer?.classList.add('thinkreview-feedback-container--split');

    if (severityCustomRulesBtn && !severityCustomRulesBtn.dataset.analyticsBound) {
      severityCustomRulesBtn.dataset.analyticsBound = '1';
      severityCustomRulesBtn.addEventListener('click', async () => {
        try {
          const analyticsModule = await import(chrome.runtime.getURL('utils/analytics-service.js'));
          analyticsModule.trackUserAction('custom_rules_opened', {
            context: isSeverityFormat ? 'severity_review_layout' : 'scoring_review_layout',
            location: 'feedback_row'
          }).catch(() => {});
        } catch (_) { /* silent */ }
      });
    }

    if (severityAddAgentBtn && !severityAddAgentBtn.dataset.analyticsBound) {
      severityAddAgentBtn.dataset.analyticsBound = '1';
      severityAddAgentBtn.addEventListener('click', async () => {
        try {
          const analyticsModule = await import(chrome.runtime.getURL('utils/analytics-service.js'));
          analyticsModule.trackUserAction('add_agent_opened', {
            context: isSeverityFormat ? 'severity_review_layout' : 'scoring_review_layout',
            location: 'feedback_row'
          }).catch(() => {});
        } catch (_) { /* silent */ }
      });
    }
  }

  // Store patch content and initialize conversation history
  currentPatchContent = patchContent;
  const initialPrompt = isSeverityFormat
    ? `This is an AI code review (severity layout). The PR description is: "${(review.prDescription || '').slice(0, 500)}". I can answer questions about the critical, high, and low issues mentioned in the review. What would you like to know?`
    : `This is an AI code review. The summary is: "${review.summary}". I can answer questions about the suggestions, security issues, and best practices mentioned in the review. What would you like to know?`;
  
  // Initialize conversation history without the patch content
  // The patch is sent separately as patchContent, so we don't need it in the conversation history
  conversationHistory = [
    { role: 'user', content: 'Please perform a code review on the patch.' },
    { role: 'model', content: JSON.stringify(review) } // Store full review for context
  ];

  // Setup chat input
  let sendButton = document.getElementById('chat-send-btn');
  let chatInput = document.getElementById('chat-input');

  // Clone and replace nodes to clear any previous event listeners
  const newSendButton = sendButton.cloneNode(true);
  sendButton.parentNode.replaceChild(newSendButton, sendButton);
  sendButton = newSendButton;

  const newChatInput = chatInput.cloneNode(true);
  chatInput.parentNode.replaceChild(newChatInput, chatInput);
  chatInput = newChatInput;

  const sendMessage = async () => {
    const messageText = chatInput.value.trim();
    if (messageText !== '' && messageText.length <= 2000) {
      // Track chat message sent
      try {
        const analyticsModule = await import(chrome.runtime.getURL('utils/analytics-service.js'));
        analyticsModule.trackUserAction('chat_message_sent', {
          context: 'integrated_review_panel',
          source: 'composer',
          message_length: messageText.length
        }).catch(() => {});
      } catch (error) { /* silent */ }
      
      handleSendMessage(messageText);
      chatInput.value = '';
    } else if (messageText.length > 2000) {
      // Show a brief warning if message is too long
      const charCounter = document.getElementById('char-counter');
      const originalColor = charCounter.style.color;
      charCounter.style.color = '#dc3545';
      charCounter.textContent = 'Message too long!';
      setTimeout(() => {
        charCounter.style.color = originalColor;
        updateCharCounter();
      }, 2000);
    }
  };

  sendButton.addEventListener('click', sendMessage);
  chatInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  });

  // Character counter functionality
  const charCounter = document.getElementById('char-counter');
  const updateCharCounter = () => {
    const currentLength = chatInput.value.length;
    const maxLength = 2000;
    charCounter.textContent = `${currentLength}/${maxLength}`;
    
    // Change color based on character count
    if (currentLength > maxLength * 0.9) {
      charCounter.style.color = '#dc3545'; // Red when close to limit
    } else if (currentLength > maxLength * 0.7) {
      charCounter.style.color = '#ffc107'; // Yellow when getting close
    } else {
      charCounter.style.color = '#6c757d'; // Gray for normal
    }
  };

  // Debounce function to limit how often updateCharCounter runs
  // This prevents performance issues when typing quickly
  let charCounterTimeout = null;
  const debouncedUpdateCharCounter = () => {
    // Clear existing timeout
    if (charCounterTimeout) {
      clearTimeout(charCounterTimeout);
    }
    // Set new timeout - update after 150ms of no typing
    charCounterTimeout = setTimeout(updateCharCounter, 150);
  };

  // Update counter on input with debouncing for better performance
  chatInput.addEventListener('input', debouncedUpdateCharCounter);
  
  // Initial counter update
  updateCharCounter();

  // Add click handlers for suggested questions
  const suggestedQuestionButtons = document.querySelectorAll('.thinkreview-suggested-question-btn');
  suggestedQuestionButtons.forEach(button => {
    button.addEventListener('click', async () => {
      const question = button.getAttribute('data-question');
      if (question) {
        // Track suggested question click
        try {
          const analyticsModule = await import(chrome.runtime.getURL('utils/analytics-service.js'));
          const isStaticQuestion = button.classList.contains('static-question');
          analyticsModule.trackUserAction('suggested_question_clicked', {
            context: 'integrated_review_panel',
            question_type: isStaticQuestion ? 'static' : 'dynamic',
            review_format: isSeverityFormat ? 'severity' : 'scoring'
          }).catch(() => {});
          analyticsModule.trackUserAction('chat_message_sent', {
            context: 'integrated_review_panel',
            source: 'suggested_question',
            message_length: question.length
          }).catch(() => {});
        } catch (error) { /* silent */ }
        
        // Set the question in the input field
        chatInput.value = question;
        updateCharCounter();
        
        // Automatically send the message (scrolling is handled automatically by appendToChatLog)
        sendMessage();
        
        // Optional: Remove the button after clicking to avoid duplicate questions
        button.style.opacity = '0.5';
        button.disabled = true;
      }
    });
  });

  // Check if we should show the review prompt (only while the panel is open)
  setTimeout(() => {
    maybeShowReviewPrompt();
  }, 1000);

  // Handle code suggestions tab (modularized)
  try {
    const codeSuggestionsModule = await import(chrome.runtime.getURL('components/code-suggestions-tab.js'));
    await codeSuggestionsModule.updateCodeSuggestionsTab({
      review,
      patchContent,
      subscriptionType: subscriptionTypeForDisplay,
      wasForcedTruncated,
      patchSize,
      logger: { dbgLog, dbgWarn },
      onExplainSuggestion: (suggestion) => {
        // Build explain message with suggestion context (handleSendMessage switches to Review tab)
        const parts = ['Can you explain this code suggestion?'];
        if (suggestion.description) parts.push(suggestion.description);
        if (suggestion.filePath) {
          const range = typeof suggestion.startLine === 'number'
            ? ` lines ${suggestion.startLine}${suggestion.endLine && suggestion.endLine !== suggestion.startLine ? '–' + suggestion.endLine : ''}`
            : '';
          parts.push(`File: ${suggestion.filePath}${range}.`);
        }
        if (suggestion.suggestedCode) {
          parts.push('Suggested code:', '```', suggestion.suggestedCode, '```');
        }
        handleSendMessage(parts.join('\n'));
      }
    });
  } catch (error) {
    dbgWarn('Failed to update code suggestions tab:', error);
  }

  try {
    const enabledFromApi = integrationOpts?.enabledReviewAgents;
    let enabledReviewAgents = Array.isArray(enabledFromApi) ? enabledFromApi : null;
    if (!enabledReviewAgents || enabledReviewAgents.length === 0) {
      const st = await chrome.storage.local.get(['enabledReviewAgents']);
      if (Array.isArray(st.enabledReviewAgents) && st.enabledReviewAgents.length > 0) {
        enabledReviewAgents = st.enabledReviewAgents;
      }
    }
    const agentTabs = await import(chrome.runtime.getURL('components/agent-review-tabs.js'));
    await agentTabs.mountAgentReviewTabs({
      enabledReviewAgents: enabledReviewAgents || [],
      patchContent,
      mrId: integrationOpts?.mrId ?? null,
      mrUrl: integrationOpts?.mrUrl || window.location.href,
      provider: integrationOpts?.provider ?? provider ?? 'cloud',
      agentReviewsResultPromise: integrationOpts?.agentReviewsResultPromise,
      logger: { dbgLog, dbgWarn }
    });
  } catch (error) {
    dbgWarn('Failed to mount agent review tabs:', error);
  }
}

/**
 * Removes the upgrade/limit message UI injected by showUpgradeMessage() and
 * restores the tabs and chat input that it hid.
 * Safe to call even when no upgrade message is present.
 * @param {HTMLElement} [reviewContent] - The #review-content element. If omitted, looked up from the DOM.
 */
function clearUpgradeMessage(reviewContent) {
  if (typeof window.unmountUpgradePromptLoader === 'function') {
    window.unmountUpgradePromptLoader();
  }
  const wrapper = document.getElementById('upgrade-message-wrapper');
  if (wrapper) {
    wrapper.remove();
    dbgLog('clearUpgradeMessage: removed stale upgrade message wrapper');
  }
  const content = reviewContent || document.getElementById('review-content');
  if (content) {
    const tabsWrapper = content.querySelector('.thinkreview-tabs-wrapper');
    if (tabsWrapper) tabsWrapper.classList.remove('gl-hidden');
  }
  const chatInputContainer = document.getElementById('chat-input-container');
  if (chatInputContainer) chatInputContainer.classList.remove('gl-hidden');
}

/**
 * Shows a friendly recovery message when the review panel DOM is missing (e.g. user navigated away).
 * Injects a small banner into the page with refresh + bug-report guidance.
 */
function showPanelRecoveryMessage() {
  if (document.getElementById('thinkreview-panel-recovery-msg')) return;
  const wrap = document.createElement('div');
  wrap.id = 'thinkreview-panel-recovery-msg';
  wrap.setAttribute('style',
    'position:fixed;top:16px;right:16px;max-width:360px;z-index:2147483647;' +
    'background:#1f2937;color:#f3f4f6;border-radius:8px;padding:14px 16px;' +
    'box-shadow:0 4px 12px rgba(0,0,0,0.25);font-family:system-ui,-apple-system,sans-serif;font-size:13px;line-height:1.45;'
  );
  wrap.innerHTML =
    '<div style="margin-bottom:8px;font-weight:600;">ThinkReview</div>' +
    '<p style="margin:0 0 10px;">Something went wrong with the review panel. Please refresh the page and try again.</p>' +
    '<p style="margin:0 0 10px;">If this keeps happening, please <a href="https://thinkreview.dev/bug-report" target="_blank" rel="noopener" style="color:#60a5fa;text-decoration:underline;">report a bug</a>.</p>' +
    '<button type="button" style="background:#374151;color:#e5e7eb;border:none;border-radius:4px;padding:6px 12px;font-size:12px;cursor:pointer;">Dismiss</button>';
  document.body.appendChild(wrap);
  const btn = wrap.querySelector('button');
  const remove = () => {
    if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
  };
  btn.addEventListener('click', remove);
  setTimeout(remove, 12000);
}

/**
 * Shows an error message in the integrated review panel (inline in the Review tab scroll area).
 * @param {string} message - The error message to display
 */
async function showIntegratedReviewError(message) {
  // Hide loading indicator on button when error occurs
  (async () => {
    try {
      const loadingModule = await import(chrome.runtime.getURL('components/popup-modules/button-loading-indicator.js'));
      loadingModule.hideButtonLoadingIndicator();
    } catch (error) {
      // Silently fail if module not available
    }
  })();
  // Stop the enhanced loader
  stopEnhancedLoader();

  const reviewLoading = document.getElementById('review-loading');
  const reviewContent = document.getElementById('review-content');
  const reviewError = document.getElementById('review-error');
  const reviewErrorMessage = document.getElementById('review-error-message');
  const reviewScrollMain = document.getElementById('review-scroll-main');
  const tokenError = document.getElementById('review-azure-token-error');
  const bitbucketTokenError = document.getElementById('review-bitbucket-token-error');
  const loginPrompt = document.getElementById('review-login-prompt');

  if (!reviewLoading || !reviewContent || !reviewError || !reviewErrorMessage) {
    dbgWarn('Review panel elements not found (panel may have been closed or navigated away)');
    showPanelRecoveryMessage();
    return;
  }

  // Hide loading indicator; keep panel chrome (tabs, chat) — error lives inside the Review scroll area
  reviewLoading.classList.add('gl-hidden');
  reviewContent.classList.remove('gl-hidden');
  if (reviewScrollMain) reviewScrollMain.classList.add('gl-hidden');

  // Hide other error states
  if (tokenError) tokenError.classList.add('gl-hidden');
  if (bitbucketTokenError) bitbucketTokenError.classList.add('gl-hidden');
  if (loginPrompt) loginPrompt.classList.add('gl-hidden');

  let ollamaModule = null;
  if (message && /ollama/i.test(message)) {
    try {
      ollamaModule = await getOllamaBrowserExtensionCorsMessageModule();
    } catch (e) {
      dbgWarn('Failed to load Ollama help module:', e);
    }
  }

  const showOllamaUnifiedHelp = !!(message && ollamaModule?.isOllamaProviderFailureMessage?.(message));

  if (showOllamaUnifiedHelp && ollamaModule) {
    reviewErrorMessage.classList.add('thinkreview-error-message--rich');
    try {
      if (typeof ollamaModule.appendOllamaCorsHelp === 'function') {
        ollamaModule.appendOllamaCorsHelp(reviewErrorMessage);
        if (ollamaModule.attachOllamaCorsHelpCopyButtons) {
          ollamaModule.attachOllamaCorsHelpCopyButtons(reviewErrorMessage);
        }
        reviewErrorMessage
          .querySelector('[data-thinkreview-action="switch-to-cloud-ai"]')
          ?.addEventListener('click', () => {
            document.dispatchEvent(new CustomEvent('thinkreview-switch-to-cloud'));
          });
      } else {
        dbgWarn('Ollama help module missing appendOllamaCorsHelp; reload the page after updating the extension.');
        reviewErrorMessage.classList.remove('thinkreview-error-message--rich');
        reviewErrorMessage.textContent =
          message || 'Ollama connection issue. Reload the page if the help panel is blank after an extension update.';
      }
    } catch (e) {
      dbgWarn('appendOllamaCorsHelp failed:', e);
      reviewErrorMessage.classList.remove('thinkreview-error-message--rich');
      reviewErrorMessage.textContent = message || 'Ollama connection issue.';
    }
  } else {
    reviewErrorMessage.classList.remove('thinkreview-error-message--rich');
    reviewErrorMessage.textContent = message || 'Failed to load code review.';
  }

  reviewError.classList.remove('gl-hidden');

  switchToReviewTab();

  const scrollContainer = document.getElementById('review-scroll-container');
  if (scrollContainer) {
    scrollContainer.scrollTop = 0;
  }
}

/**
 * Get the user's language preference from extension storage
 * @returns {Promise<string>} - The language preference (defaults to "English")
 */
async function getLanguagePreference() {
  const result = await chrome.storage.local.get(['code-review-language']);
  return result['code-review-language'] || 'English';
}

/**
 * Set the user's language preference in extension storage
 * @param {string} language - The language to save
 */
function setLanguagePreference(language) {
  chrome.storage.local.set({ 'code-review-language': language });
}


// Explicit shared APIs used by content.js; all other declarations stay scoped.
window.displayIntegratedReview = displayIntegratedReview;
window.showIntegratedReviewError = showIntegratedReviewError;
globalThis.__thinkReviewPanelVersion = panelVersion;
})();
