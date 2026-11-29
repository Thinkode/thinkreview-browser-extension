// bitbucket-token-error.js
// Module for displaying Bitbucket API token configuration error with helpful UI
import { dbgLog, dbgWarn } from '../utils/logger.js';
import { portalConnectUrl } from '../utils/portal-connect.js';

const BITBUCKET_DOCS_URL = 'https://thinkreview.dev/docs/bitbucket-integration';

/**
 * Shows Bitbucket token configuration error with helpful UI
 * @param {Function} stopEnhancedLoader - Function to stop the enhanced loader if running
 * @param {string|null} extraInfo - Optional server error message to surface to the user
 * @param {'pat'|'integration'} [kind='pat'] - Popup token vs portal Integrations
 */
export function showBitbucketTokenError(stopEnhancedLoader = null, extraInfo = null, kind = 'pat') {
  if (typeof stopEnhancedLoader === 'function') {
    stopEnhancedLoader();
  }

  const reviewLoading = document.getElementById('review-loading');
  const reviewContent = document.getElementById('review-content');
  const reviewError = document.getElementById('review-error');

  if (reviewLoading) reviewLoading.classList.add('gl-hidden');
  if (reviewContent) reviewContent.classList.add('gl-hidden');
  if (reviewError) reviewError.classList.add('gl-hidden');

  let tokenError = document.getElementById('review-bitbucket-token-error');
  if (!tokenError) {
    tokenError = createTokenErrorElement();
    const cardBody = document.querySelector('#gitlab-mr-integrated-review .thinkreview-card-body');
    if (cardBody) {
      cardBody.appendChild(tokenError);
    }
  }

  updateTokenErrorKind(tokenError, kind === 'integration' ? 'integration' : 'pat');
  updateTokenErrorDetails(tokenError, extraInfo);
  tokenError.classList.remove('gl-hidden');
}

function createTokenErrorElement() {
  const tokenError = document.createElement('div');
  tokenError.id = 'review-bitbucket-token-error';
  tokenError.className = 'gl-p-5 gl-text-center';
  Object.assign(tokenError.style, {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    flex: '1',
    minHeight: '0',
    boxSizing: 'border-box'
  });

  const messageContainer = document.createElement('div');
  messageContainer.className = 'gl-mb-5';
  messageContainer.style.textAlign = 'center';

  const heading = document.createElement('h3');
  heading.className = 'bitbucket-token-heading';
  heading.style.textAlign = 'center';
  heading.style.marginBottom = '12px';
  heading.style.fontSize = '18px';
  heading.style.fontWeight = '600';
  heading.style.color = '#e6e6e6';
  heading.style.textShadow = '0 1px 2px rgba(0, 0, 0, 0.3)';
  heading.textContent = 'Bitbucket API token required';
  messageContainer.appendChild(heading);

  const description = document.createElement('p');
  description.className = 'bitbucket-token-description';
  description.style.textAlign = 'center';
  description.style.marginBottom = '16px';
  description.style.fontSize = '14px';
  description.style.color = '#b3b3b3';
  description.style.lineHeight = '1.4';
  description.style.textShadow = '0 1px 2px rgba(0, 0, 0, 0.2)';
  description.textContent = 'Generate a Bitbucket API token for ThinkReview. It takes about 60 seconds.';
  messageContainer.appendChild(description);

  const extraDetails = document.createElement('p');
  extraDetails.className = 'bitbucket-token-extra';
  extraDetails.style.display = 'none';
  extraDetails.style.textAlign = 'left';
  extraDetails.style.marginBottom = '16px';
  extraDetails.style.fontSize = '12px';
  extraDetails.style.color = '#ffb347';
  extraDetails.style.lineHeight = '1.5';
  extraDetails.style.background = 'rgba(255, 179, 71, 0.08)';
  extraDetails.style.border = '1px solid rgba(255, 179, 71, 0.35)';
  extraDetails.style.borderRadius = '6px';
  extraDetails.style.padding = '10px 12px';
  extraDetails.style.wordBreak = 'break-word';
  messageContainer.appendChild(extraDetails);

  tokenError.appendChild(messageContainer);

  const actionContainer = document.createElement('div');
  actionContainer.className = 'bitbucket-token-actions';
  actionContainer.style.display = 'flex';
  actionContainer.style.flexDirection = 'column';
  actionContainer.style.gap = '12px';
  actionContainer.style.alignItems = 'center';

  const settingsButton = document.createElement('button');
  settingsButton.className = 'bitbucket-token-settings-button';
  Object.assign(settingsButton.style, {
    backgroundColor: '#0052CC',
    color: 'white',
    border: 'none',
    padding: '12px 20px',
    borderRadius: '6px',
    cursor: 'pointer',
    fontSize: '14px',
    fontWeight: '500',
    boxShadow: '0 2px 4px rgba(0, 0, 0, 0.2)'
  });
  settingsButton.textContent = 'Open Extension Settings';
  settingsButton.addEventListener('click', () => {
    dbgLog('[Content] Requesting background to open extension popup for Bitbucket token');
    chrome.runtime.sendMessage({ type: 'OPEN_EXTENSION_POPUP' }, (response) => {
      if (chrome.runtime.lastError) {
        dbgWarn('[Content] Error opening extension popup:', chrome.runtime.lastError);
      }
    });
  });
  actionContainer.appendChild(settingsButton);

  const learnLink = document.createElement('a');
  learnLink.href = BITBUCKET_DOCS_URL;
  learnLink.target = '_blank';
  learnLink.rel = 'noopener noreferrer';
  learnLink.className = 'bitbucket-token-learn-link';
  Object.assign(learnLink.style, {
    color: '#4da6ff',
    textDecoration: 'none',
    fontSize: '14px'
  });
  learnLink.textContent = 'How to generate Bitbucket token for ThinkReview (takes 60 seconds)';
  learnLink.addEventListener('mouseenter', () => { learnLink.style.textDecoration = 'underline'; });
  learnLink.addEventListener('mouseleave', () => { learnLink.style.textDecoration = 'none'; });
  actionContainer.appendChild(learnLink);

  tokenError.appendChild(actionContainer);
  tokenError.appendChild(createConnectOptions());
  return tokenError;
}

function openExtensionPopup() {
  chrome.runtime.sendMessage({ type: 'OPEN_EXTENSION_POPUP' }, () => {
    void chrome.runtime.lastError;
  });
}

function styledButton(label, primary) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  Object.assign(button.style, {
    width: '100%',
    marginTop: '12px',
    padding: '10px 16px',
    borderRadius: '6px',
    cursor: 'pointer',
    fontSize: '14px',
    fontWeight: '600',
    border: primary ? 'none' : '1px solid #4da6ff',
    backgroundColor: primary ? '#0052CC' : 'transparent',
    color: primary ? '#ffffff' : '#4da6ff',
  });
  return button;
}

function optionCard({ step, title, badge, text, button, link }) {
  const card = document.createElement('div');
  Object.assign(card.style, {
    width: '100%',
    boxSizing: 'border-box',
    padding: '14px 16px',
    textAlign: 'left',
    borderRadius: '8px',
    border: '1px solid rgba(255, 255, 255, 0.14)',
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
  });

  const header = document.createElement('div');
  Object.assign(header.style, { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' });
  const label = document.createElement('span');
  label.textContent = `Option ${step}`;
  Object.assign(label.style, { fontSize: '11px', fontWeight: '700', letterSpacing: '0.04em', textTransform: 'uppercase', color: '#9aa4b2' });
  header.appendChild(label);
  if (badge) {
    const pill = document.createElement('span');
    pill.textContent = badge;
    Object.assign(pill.style, {
      fontSize: '11px',
      fontWeight: '600',
      padding: '1px 8px',
      borderRadius: '10px',
      color: '#c9b8ff',
      border: '1px solid rgba(201, 184, 255, 0.5)',
    });
    header.appendChild(pill);
  }
  card.appendChild(header);

  const heading = document.createElement('div');
  heading.textContent = title;
  Object.assign(heading.style, { marginTop: '6px', fontSize: '15px', fontWeight: '600', color: '#e6e6e6' });
  card.appendChild(heading);

  const body = document.createElement('p');
  body.textContent = text;
  Object.assign(body.style, { margin: '4px 0 0', fontSize: '13px', lineHeight: '1.45', color: '#b3b3b3' });
  card.appendChild(body);

  card.appendChild(button);
  if (link) {
    Object.assign(link.style, { display: 'inline-block', marginTop: '10px', fontSize: '13px', color: '#4da6ff', textDecoration: 'none' });
    link.addEventListener('mouseenter', () => { link.style.textDecoration = 'underline'; });
    link.addEventListener('mouseleave', () => { link.style.textDecoration = 'none'; });
    card.appendChild(link);
  }
  return card;
}

/**
 * Not-connected state: two ways to give ThinkReview access to bitbucket.org.
 * Option 1 opens the Bitbucket OAuth flow directly (the portal's /connect route signs the
 * user in if needed and goes straight to Bitbucket), instead of the Integrations page.
 */
function createConnectOptions() {
  const options = document.createElement('div');
  options.className = 'bitbucket-connect-options';
  Object.assign(options.style, {
    display: 'none',
    flexDirection: 'column',
    gap: '12px',
    width: '100%',
    maxWidth: '420px',
  });

  const connectButton = styledButton('Connect with Bitbucket', true);
  connectButton.className = 'bitbucket-oauth-connect-button';
  connectButton.addEventListener('click', () => {
    window.open(portalConnectUrl('bitbucket'), '_blank', 'noopener,noreferrer');
    import(chrome.runtime.getURL('utils/analytics-service.js'))
      .then(({ trackUserAction }) => trackUserAction('oauth_connect_clicked', { context: 'connect_bitbucket_panel' }))
      .catch(() => {});
  });
  options.appendChild(optionCard({
    step: 1,
    title: 'Connect with Bitbucket',
    badge: 'Recommended',
    text: 'Sign in to Bitbucket and approve ThinkReview. No token to create or rotate.',
    button: connectButton,
  }));

  const tokenButton = styledButton('Save it in the extension', false);
  tokenButton.className = 'bitbucket-token-popup-button';
  tokenButton.addEventListener('click', openExtensionPopup);
  const docsLink = document.createElement('a');
  docsLink.href = BITBUCKET_DOCS_URL;
  docsLink.target = '_blank';
  docsLink.rel = 'noopener noreferrer';
  docsLink.textContent = 'How to create one (about 60 seconds)';
  options.appendChild(optionCard({
    step: 2,
    title: 'Use an app password or API token',
    text: 'Create one in Bitbucket and save it in the ThinkReview extension popup.',
    button: tokenButton,
    link: docsLink,
  }));

  return options;
}

/**
 * Updates the optional extra details section with the server's error message.
 * @param {HTMLElement} container - The token error container element
 * @param {string|null} extraInfo - Raw server message (may be plain text or JSON/HTML)
 */
function updateTokenErrorKind(container, kind) {
  const resolvedKind = kind === 'integration' ? 'integration' : 'pat';
  container.dataset.errorKind = resolvedKind;

  const heading = container.querySelector('.bitbucket-token-heading');
  const description = container.querySelector('.bitbucket-token-description');
  const settingsButton = container.querySelector('.bitbucket-token-settings-button');
  const learnLink = container.querySelector('.bitbucket-token-learn-link');

  const actions = container.querySelector('.bitbucket-token-actions');
  const connectOptions = container.querySelector('.bitbucket-connect-options');
  const isIntegration = resolvedKind === 'integration';
  if (actions) actions.style.display = isIntegration ? 'none' : 'flex';
  if (connectOptions) connectOptions.style.display = isIntegration ? 'flex' : 'none';

  if (isIntegration) {
    if (heading) heading.textContent = 'Bitbucket is not connected';
    if (description) {
      description.textContent = 'Choose one way to give ThinkReview access to your Bitbucket pull requests.';
    }
    return;
  }

  if (heading) heading.textContent = 'Bitbucket API token required';
  if (description) {
    description.textContent = 'Generate a Bitbucket API token for ThinkReview. It takes about 60 seconds.';
  }
  if (settingsButton) settingsButton.textContent = 'Open Extension Settings';
  if (learnLink) {
    learnLink.href = BITBUCKET_DOCS_URL;
    learnLink.textContent = 'How to generate Bitbucket token for ThinkReview (takes 60 seconds)';
  }
}

function updateTokenErrorDetails(container, extraInfo) {
  const extraElement = container.querySelector('.bitbucket-token-extra');
  if (!extraElement) return;

  if (extraInfo && extraInfo.trim().length > 0) {
    const trimmed = extraInfo.trim();
    const displayText = trimmed.length > 400 ? `${trimmed.slice(0, 397)}…` : trimmed;
    extraElement.textContent = `Server message: ${displayText}`;
    extraElement.style.display = 'block';
  } else {
    extraElement.textContent = '';
    extraElement.style.display = 'none';
  }
}

export function hideBitbucketTokenError() {
  const tokenError = document.getElementById('review-bitbucket-token-error');
  if (tokenError) {
    tokenError.classList.add('gl-hidden');
  }
}
