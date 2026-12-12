/**
 * panel-settings-menu-widget.js
 * Settings gear opens a body-appended menu with nested Layout, Implement via, and Text size flyouts,
 * plus a link to the full extension settings popup.
 */

import { dbgWarn } from '../../utils/logger.js';

const _cssURL = chrome.runtime.getURL('components/popup-modules/panel-settings-menu-widget.css');
if (!document.querySelector(`link[href="${_cssURL}"]`)) {
  const _link = document.createElement('link');
  _link.rel = 'stylesheet';
  _link.href = _cssURL;
  document.head.appendChild(_link);
}

function _layoutIconSvg() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>`;
}

function _textSizeIconSvg() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7V4h16v3"/><path d="M9 20h6"/><path d="M12 4v16"/></svg>`;
}

function _implementIconSvg() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>`;
}

function _gearIconSvg() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;
}

function _creditsIconSvg() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12V7H5a2 2 0 0 1 0-4h14v4"/><path d="M3 5v14a2 2 0 0 0 2 2h16v-5"/><path d="M18 12a2 2 0 0 0 0 4h4v-4Z"/></svg>`;
}

function _agentsIconSvg() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8.4 18.2c.38.5.6 1.12.6 1.8 0 1.66-1.34 3-3 3s-3-1.34-3-3 1.34-3 3-3c.44 0 .85.09 1.23.26l1.41-1.77c-.92-1.03-1.29-2.39-1.09-3.69l-2.03-.68c-.54.83-1.46 1.38-2.52 1.38-1.66 0-3-1.34-3-3s1.34-3 3-3 3 1.34 3 3c0 .07 0 .14-.01.21l2.03.68c.64-1.21 1.82-2.09 3.22-2.32V5.91C9.96 5.57 9 4.4 9 3c0-1.66 1.34-3 3-3s3 1.34 3 3c0 1.4-.96 2.57-2.25 2.91v2.16c1.4.23 2.58 1.11 3.22 2.32L18 9.71V9.5c0-1.66 1.34-3 3-3s3 1.34 3 3-1.34 3-3 3c-1.06 0-1.98-.55-2.52-1.37l-2.03.68c.2 1.29-.16 2.65-1.09 3.69l1.41 1.77Q17.34 17 18 17c1.66 0 3 1.34 3 3s-1.34 3-3 3-3-1.34-3-3c0-.68.22-1.3.6-1.8l-1.41-1.77c-1.35.75-3.01.76-4.37 0z"/></svg>`;
}

function _mcpIconSvg() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v6"/><path d="M12 16v6"/><path d="M2 12h6"/><path d="M16 12h6"/><path d="m8 6 4-4 4 4"/><path d="m8 18 4 4 4-4"/><path d="m6 8-4 4 4 4"/><path d="m18 8 4 4-4 4"/></svg>`;
}

function _upgradeIconSvg() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg>`;
}

function _usageIconSvg() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.21 15.89A10 10 0 1 1 8 2.83"/><path d="M22 12A10 10 0 0 0 12 2v10z"/></svg>`;
}

function _autoStartIconSvg() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="5 3 19 12 5 21 5 3"/></svg>`;
}

const AUTO_START_REVIEW_STORAGE_KEY = 'autoStartReview';

async function _getAutoStartReviewEnabled() {
  try {
    const result = await chrome.storage.local.get([AUTO_START_REVIEW_STORAGE_KEY]);
    return result[AUTO_START_REVIEW_STORAGE_KEY] !== false;
  } catch (e) {
    dbgWarn('Failed to read auto-start review setting:', e);
    return true;
  }
}

async function _setAutoStartReviewEnabled(enabled) {
  await chrome.storage.local.set({ [AUTO_START_REVIEW_STORAGE_KEY]: !!enabled });
}

function _syncAutoStartToggleUI(row, enabled) {
  if (!row) return;
  const valueEl = row.querySelector('[data-menu-value="auto-start-review"]');
  const switchEl = row.querySelector('.thinkreview-settings-toggle-switch');
  row.setAttribute('aria-checked', enabled ? 'true' : 'false');
  if (valueEl) valueEl.textContent = enabled ? 'On' : 'Off';
  if (switchEl) switchEl.classList.toggle('is-on', enabled);
}

function _createAutoStartToggleRow(enabled) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'thinkreview-settings-menu-item thinkreview-settings-menu-item--toggle';
  btn.dataset.menuAction = 'auto-start-review';
  btn.setAttribute('role', 'menuitemcheckbox');
  btn.setAttribute('aria-checked', enabled ? 'true' : 'false');

  const icon = document.createElement('span');
  icon.className = 'thinkreview-settings-menu-item-icon';
  icon.innerHTML = _autoStartIconSvg();

  const text = document.createElement('span');
  text.className = 'thinkreview-settings-menu-item-text';
  const lab = document.createElement('span');
  lab.className = 'thinkreview-settings-menu-item-label';
  lab.textContent = 'Auto-start review';
  text.appendChild(lab);
  const val = document.createElement('span');
  val.className = 'thinkreview-settings-menu-item-value';
  val.dataset.menuValue = 'auto-start-review';
  val.textContent = enabled ? 'On' : 'Off';
  text.appendChild(val);

  const switchEl = document.createElement('span');
  switchEl.className = 'thinkreview-settings-toggle-switch';
  switchEl.classList.toggle('is-on', enabled);
  switchEl.setAttribute('aria-hidden', 'true');
  const knob = document.createElement('span');
  knob.className = 'thinkreview-settings-toggle-knob';
  switchEl.appendChild(knob);

  btn.appendChild(icon);
  btn.appendChild(text);
  btn.appendChild(switchEl);
  return btn;
}

const PORTAL_LINKS = {
  agents: {
    url: 'https://portal.thinkreview.dev/agents',
    analytics: 'agents_opened'
  },
  mcp: {
    url: 'https://portal.thinkreview.dev/mcp',
    analytics: 'mcp_opened'
  },
  usage: {
    url: 'https://portal.thinkreview.dev/usage',
    analytics: 'usage_opened'
  }
};

const ADDITIONAL_CREDITS_PORTAL_URL = 'https://portal.thinkreview.dev/additional-credits';

function _positionMainMenu(dropdown, btn) {
  const rect = btn.getBoundingClientRect();
  const dropW = 240;
  let left = rect.right - dropW;
  if (left < 8) left = 8;
  const top = rect.bottom + 6;
  dropdown.style.position = 'fixed';
  dropdown.style.left = `${left}px`;
  dropdown.style.top = `${top}px`;
  dropdown.style.width = `${dropW}px`;
}

function _positionSubmenu(submenu, anchorBtn, preferredWidth) {
  const rect = anchorBtn.getBoundingClientRect();
  const dropW = preferredWidth;
  const gap = 6;
  let left = rect.left - dropW - gap;
  if (left < 8) {
    left = rect.right + gap;
  }
  if (left + dropW > window.innerWidth - 8) {
    left = Math.max(8, window.innerWidth - dropW - 8);
  }
  let top = rect.top;
  const maxH = Math.min(window.innerHeight * 0.7, 420);
  if (top + maxH > window.innerHeight - 8) {
    top = Math.max(8, window.innerHeight - maxH - 8);
  }
  submenu.style.position = 'fixed';
  submenu.style.left = `${left}px`;
  submenu.style.top = `${top}px`;
  submenu.style.width = `${dropW}px`;
}

function _createMenuRow({ id, label, value, iconHtml, hasSubmenu, isExternal }) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'thinkreview-settings-menu-item';
  btn.dataset.menuAction = id;
  btn.setAttribute('role', 'menuitem');
  if (hasSubmenu) {
    btn.setAttribute('aria-haspopup', 'true');
    btn.setAttribute('aria-expanded', 'false');
  }
  if (isExternal) {
    btn.classList.add('thinkreview-settings-menu-item--link');
  }

  const icon = document.createElement('span');
  icon.className = 'thinkreview-settings-menu-item-icon';
  icon.innerHTML = iconHtml;

  const text = document.createElement('span');
  text.className = 'thinkreview-settings-menu-item-text';
  const lab = document.createElement('span');
  lab.className = 'thinkreview-settings-menu-item-label';
  lab.textContent = label;
  text.appendChild(lab);
  if (value != null) {
    const val = document.createElement('span');
    val.className = 'thinkreview-settings-menu-item-value';
    val.dataset.menuValue = id;
    val.textContent = value;
    text.appendChild(val);
  }

  btn.appendChild(icon);
  btn.appendChild(text);

  if (hasSubmenu || isExternal) {
    const chevron = document.createElement('span');
    chevron.className = 'thinkreview-settings-menu-item-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.textContent = isExternal ? '↗' : '›';
    if (isExternal) chevron.setAttribute('aria-label', 'Opens in new tab');
    btn.appendChild(chevron);
  }

  return btn;
}

async function _trackSettingsMenu(eventName, params = {}) {
  try {
    const analyticsModule = await import(chrome.runtime.getURL('utils/analytics-service.js'));
    analyticsModule
      .trackUserAction(eventName, {
        context: 'integrated_panel',
        location: 'settings_header_menu',
        ...params
      })
      .catch(() => {});
  } catch (_) {
    /* silent */
  }
}

async function _getSignedInEmail() {
  try {
    const storageData = await chrome.storage.local.get(['userData', 'user']);
    let email = storageData?.userData?.email || null;
    if (!email && storageData?.user) {
      try {
        const parsed =
          typeof storageData.user === 'string' ? JSON.parse(storageData.user) : storageData.user;
        email = parsed?.email || null;
      } catch (_) {
        /* ignore */
      }
    }
    return email;
  } catch (e) {
    dbgWarn('Failed to read signed-in email for credit packs:', e);
    return null;
  }
}

function _appendCreditsPortalLink(container) {
  const divider = document.createElement('div');
  divider.className = 'thinkreview-settings-menu-divider';
  divider.setAttribute('role', 'separator');
  container.appendChild(divider);

  const linkBtn = document.createElement('button');
  linkBtn.type = 'button';
  linkBtn.className = 'thinkreview-settings-menu-item thinkreview-settings-menu-item--link';
  linkBtn.dataset.creditsAction = 'portal';
  linkBtn.setAttribute('role', 'menuitem');

  const text = document.createElement('span');
  text.className = 'thinkreview-settings-menu-item-text';
  const lab = document.createElement('span');
  lab.className = 'thinkreview-settings-menu-item-label';
  lab.textContent = 'View all on portal';
  text.appendChild(lab);

  const chevron = document.createElement('span');
  chevron.className = 'thinkreview-settings-menu-item-chevron';
  chevron.setAttribute('aria-hidden', 'true');
  chevron.textContent = '↗';

  linkBtn.appendChild(text);
  linkBtn.appendChild(chevron);
  container.appendChild(linkBtn);
}

/**
 * Load credit packs from getUpgradePromptConfigThinkReview into the Buy credits flyout.
 * @param {HTMLElement} container
 * @param {(packs: object[]) => void} [onLoaded]
 */
async function _populateCreditsSubmenu(container, onLoaded) {
  container.replaceChildren();

  const sectionLabel = document.createElement('div');
  sectionLabel.className = 'thinkreview-settings-menu-section-label';
  sectionLabel.textContent = 'Buy credits';
  container.appendChild(sectionLabel);

  const status = document.createElement('div');
  status.className = 'thinkreview-settings-credits-status';
  status.textContent = 'Loading packs…';
  container.appendChild(status);

  try {
    const email = await _getSignedInEmail();
    if (!email) {
      status.textContent = 'Sign in to see credit packs';
      _appendCreditsPortalLink(container);
      if (typeof onLoaded === 'function') onLoaded([]);
      return;
    }

    const [cloudMod, packsMod] = await Promise.all([
      import(chrome.runtime.getURL('services/cloud-service.js')),
      import(chrome.runtime.getURL('components/upgrade-credit-packs.js'))
    ]);

    const config = await cloudMod.CloudService.getUpgradePromptConfig(email);
    const packs = Array.isArray(config.creditPacks) ? config.creditPacks : [];
    status.remove();

    if (packs.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'thinkreview-settings-credits-status';
      empty.textContent = 'No packs available right now';
      container.appendChild(empty);
      _appendCreditsPortalLink(container);
      if (typeof onLoaded === 'function') onLoaded([]);
      return;
    }

    const note = document.createElement('div');
    note.className = 'thinkreview-settings-credits-note';
    note.textContent = 'Additional credits are valid for 1 year from purchase.';
    container.appendChild(note);

    packs.forEach((pack, packIndex) => {
      const badgeKind = packsMod.getPackBadgeKind(packIndex, packs.length);
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'thinkreview-settings-menu-item thinkreview-settings-credits-item';
      item.setAttribute('role', 'menuitem');
      item.dataset.creditsAction = 'checkout';
      item.dataset.checkoutUrl = pack.checkoutUrl || ADDITIONAL_CREDITS_PORTAL_URL;
      item.dataset.packId = pack.id || '';
      item.dataset.credits = String(pack.credits || '');

      const text = document.createElement('span');
      text.className = 'thinkreview-settings-menu-item-text';
      const lab = document.createElement('span');
      lab.className = 'thinkreview-settings-menu-item-label';
      lab.textContent = packsMod.formatPackButtonLabel(pack);
      text.appendChild(lab);
      if (pack.tagline) {
        const desc = document.createElement('span');
        desc.className = 'thinkreview-settings-menu-item-value';
        desc.textContent = pack.tagline;
        text.appendChild(desc);
      }

      item.appendChild(text);

      if (badgeKind) {
        const badge = document.createElement('span');
        badge.className = `thinkreview-settings-credits-badge is-${badgeKind}`;
        badge.textContent = badgeKind === 'best-value' ? 'Best value' : 'Most purchased';
        item.appendChild(badge);
      }

      container.appendChild(item);
    });

    _appendCreditsPortalLink(container);
    if (typeof onLoaded === 'function') onLoaded(packs);
  } catch (e) {
    dbgWarn('Failed to load credit packs for settings menu:', e);
    status.textContent = 'Could not load packs';
    _appendCreditsPortalLink(container);
    if (typeof onLoaded === 'function') onLoaded([]);
  }
}

/**
 * Attach nested settings dropdown to the existing gear button.
 * @param {HTMLElement} settingsButton
 * @param {{ settingsWrapper?: HTMLElement | null }} [options]
 */
export async function mountPanelSettingsMenu(settingsButton, options = {}) {
  if (!settingsButton || document.getElementById('thinkreview-settings-dropdown')) return;

  const layoutUrl = chrome.runtime.getURL('components/popup-modules/layout-settings-widget.js');
  const ideUrl = chrome.runtime.getURL('components/popup-modules/ide-assist-preference-widget.js');
  const textSizeUrl = chrome.runtime.getURL('components/popup-modules/panel-text-size-widget.js');
  const idePrefUrl = chrome.runtime.getURL('utils/ide-integration/ide-assist-preference.js');
  const creditsUsageUrl = chrome.runtime.getURL('components/popup-modules/credits-usage-bar.js');

  let layoutMod;
  let ideMod;
  let textSizeMod;
  let getIdeAssistTarget;
  let creditsUsageMod;
  try {
    [layoutMod, ideMod, textSizeMod, { getIdeAssistTarget }, creditsUsageMod] = await Promise.all([
      import(layoutUrl),
      import(ideUrl),
      import(textSizeUrl),
      import(idePrefUrl),
      import(creditsUsageUrl)
    ]);
  } catch (e) {
    dbgWarn('Failed to load settings menu dependencies:', e);
    return;
  }

  const {
    getLayoutSettings,
    getLayoutComboSummary,
    populateLayoutOptions,
    refreshLayoutActiveItems
  } = layoutMod;
  const {
    populateIdeAssistOptions,
    refreshIdeAssistActiveItems,
    getIdeAssistRowLabel
  } = ideMod;
  const {
    getPanelTextSize,
    getPanelTextSizeLabel,
    populateTextSizeOptions,
    refreshTextSizeActiveItems
  } = textSizeMod;

  const [layoutSettings, ideTarget, autoStartEnabled, textSize] = await Promise.all([
    getLayoutSettings(),
    getIdeAssistTarget(),
    _getAutoStartReviewEnabled(),
    getPanelTextSize()
  ]);

  settingsButton.setAttribute('aria-haspopup', 'true');
  settingsButton.setAttribute('aria-expanded', 'false');
  settingsButton.setAttribute('aria-label', 'Panel settings');
  settingsButton.title = 'Settings';

  const main = document.createElement('div');
  main.id = 'thinkreview-settings-dropdown';
  main.setAttribute('role', 'menu');
  main.style.display = 'none';

  const sectionLabel = document.createElement('div');
  sectionLabel.className = 'thinkreview-settings-menu-section-label';
  sectionLabel.textContent = 'Settings';
  main.appendChild(sectionLabel);

  const layoutRow = _createMenuRow({
    id: 'layout',
    label: 'Layout',
    value: getLayoutComboSummary(layoutSettings),
    iconHtml: _layoutIconSvg(),
    hasSubmenu: true
  });
  const ideRow = _createMenuRow({
    id: 'implement',
    label: 'Implement via',
    value: getIdeAssistRowLabel(ideTarget),
    iconHtml: _implementIconSvg(),
    hasSubmenu: true
  });
  const textSizeRow = _createMenuRow({
    id: 'text-size',
    label: 'Text size',
    value: getPanelTextSizeLabel(textSize),
    iconHtml: _textSizeIconSvg(),
    hasSubmenu: true
  });
  main.appendChild(layoutRow);
  main.appendChild(ideRow);
  main.appendChild(textSizeRow);

  const autoStartRow = _createAutoStartToggleRow(autoStartEnabled);
  main.appendChild(autoStartRow);

  const portalDivider = document.createElement('div');
  portalDivider.className = 'thinkreview-settings-menu-divider';
  portalDivider.setAttribute('role', 'separator');
  main.appendChild(portalDivider);

  // Monthly pool, then the daily cap on the next row. Both stay hidden until known.
  const creditsUsageStack = document.createElement('div');
  creditsUsageStack.className = 'thinkreview-settings-usage-stack';
  const creditsUsageMeter = creditsUsageMod.createCreditsUsageMeter();
  const dailyCapMeter = creditsUsageMod.createDailyCapMeter();
  creditsUsageStack.append(creditsUsageMeter, dailyCapMeter);
  main.appendChild(creditsUsageStack);
  creditsUsageMod.initCreditsUsageMeter(creditsUsageMeter);
  creditsUsageMod.initDailyCapMeter(dailyCapMeter);

  const buyCreditsRow = _createMenuRow({
    id: 'buy-credits',
    label: 'Buy credits',
    value: 'Credit packs',
    iconHtml: _creditsIconSvg(),
    hasSubmenu: true
  });
  const usageRow = _createMenuRow({
    id: 'usage',
    label: 'Usage',
    value: null,
    iconHtml: _usageIconSvg(),
    isExternal: true
  });
  const agentsRow = _createMenuRow({
    id: 'agents',
    label: 'Agents',
    value: null,
    iconHtml: _agentsIconSvg(),
    isExternal: true
  });
  const mcpRow = _createMenuRow({
    id: 'mcp',
    label: 'MCP',
    value: null,
    iconHtml: _mcpIconSvg(),
    isExternal: true
  });
  // The account's next step up. Hidden until the account data says there is one.
  const upgradeRow = _createMenuRow({
    id: 'upgrade',
    label: 'Upgrade',
    value: null,
    iconHtml: _upgradeIconSvg(),
    isExternal: true
  });
  upgradeRow.hidden = true;
  const refreshUpgradeRow = async () => {
    try {
      const paths = await import(chrome.runtime.getURL('components/utils/upgrade-paths.js'));
      const { path } = await paths.readUpgradeState();
      upgradeRow.hidden = !path;
      if (!path) return;
      const labelEl = upgradeRow.querySelector('.thinkreview-settings-menu-item-label');
      if (labelEl) labelEl.textContent = path.cta;
      upgradeRow.dataset.upgradeUrl = path.url;
      upgradeRow.dataset.upgradeKind = path.kind;
    } catch (_) {
      upgradeRow.hidden = true;
    }
  };
  void refreshUpgradeRow();
  main.appendChild(upgradeRow);
  main.appendChild(buyCreditsRow);
  main.appendChild(usageRow);
  main.appendChild(agentsRow);
  main.appendChild(mcpRow);

  const settingsDivider = document.createElement('div');
  settingsDivider.className = 'thinkreview-settings-menu-divider';
  settingsDivider.setAttribute('role', 'separator');
  main.appendChild(settingsDivider);

  const allSettingsRow = _createMenuRow({
    id: 'all-settings',
    label: 'All extension settings',
    value: null,
    iconHtml: _gearIconSvg(),
    hasSubmenu: false
  });
  main.appendChild(allSettingsRow);
  document.body.appendChild(main);

  const layoutSub = document.createElement('div');
  layoutSub.id = 'thinkreview-settings-layout-submenu';
  layoutSub.className = 'thinkreview-settings-submenu';
  layoutSub.setAttribute('role', 'menu');
  layoutSub.style.display = 'none';
  populateLayoutOptions(layoutSub, {
    settings: layoutSettings,
    onSelect: async (settings) => {
      const valueEl = layoutRow.querySelector('[data-menu-value="layout"]');
      if (valueEl) valueEl.textContent = getLayoutComboSummary(settings);
      // Keep the layout picker open during the first-open tour so the spotlight can follow
      if (document.documentElement.hasAttribute('data-thinkreview-tour-active')) {
        scheduleRepositionAfterLayoutChange();
        return;
      }
      _closeAll();
    }
  });
  document.body.appendChild(layoutSub);

  const ideSub = document.createElement('div');
  ideSub.id = 'thinkreview-settings-ide-submenu';
  ideSub.className = 'thinkreview-settings-submenu';
  ideSub.setAttribute('role', 'menu');
  ideSub.style.display = 'none';
  await populateIdeAssistOptions(ideSub, {
    activeId: ideTarget,
    onSelect: async (id, meta) => {
      if (!meta?.href) {
        const valueEl = ideRow.querySelector('[data-menu-value="implement"]');
        if (valueEl) valueEl.textContent = getIdeAssistRowLabel(id);
      }
      _closeAll();
    }
  });
  document.body.appendChild(ideSub);

  const textSizeSub = document.createElement('div');
  textSizeSub.id = 'thinkreview-settings-text-size-submenu';
  textSizeSub.className = 'thinkreview-settings-submenu';
  textSizeSub.setAttribute('role', 'menu');
  textSizeSub.style.display = 'none';
  populateTextSizeOptions(textSizeSub, {
    activeId: textSize,
    onSelect: async (sizeId) => {
      const valueEl = textSizeRow.querySelector('[data-menu-value="text-size"]');
      if (valueEl) valueEl.textContent = getPanelTextSizeLabel(sizeId);
      _closeAll();
    }
  });
  document.body.appendChild(textSizeSub);

  const creditsSub = document.createElement('div');
  creditsSub.id = 'thinkreview-settings-credits-submenu';
  creditsSub.className = 'thinkreview-settings-submenu';
  creditsSub.setAttribute('role', 'menu');
  creditsSub.style.display = 'none';
  document.body.appendChild(creditsSub);

  let openSubmenu = null; // 'layout' | 'implement' | 'text-size' | 'buy-credits' | null
  let creditsLoadPromise = null;
  let creditsPacksCached = false;

  function _closeSubmenus() {
    layoutSub.style.display = 'none';
    ideSub.style.display = 'none';
    textSizeSub.style.display = 'none';
    creditsSub.style.display = 'none';
    layoutRow.setAttribute('aria-expanded', 'false');
    ideRow.setAttribute('aria-expanded', 'false');
    textSizeRow.setAttribute('aria-expanded', 'false');
    buyCreditsRow.setAttribute('aria-expanded', 'false');
    openSubmenu = null;
  }

  function _closeAll() {
    _closeSubmenus();
    main.style.display = 'none';
    settingsButton.setAttribute('aria-expanded', 'false');
  }

  async function _ensureCreditsLoaded() {
    if (creditsPacksCached && creditsSub.querySelector('[data-credits-action]')) {
      return;
    }
    if (creditsLoadPromise) return creditsLoadPromise;
    creditsLoadPromise = _populateCreditsSubmenu(creditsSub, (packs) => {
      creditsPacksCached = true;
      const valueEl = buyCreditsRow.querySelector('[data-menu-value="buy-credits"]');
      if (valueEl) {
        valueEl.textContent =
          packs.length > 0 ? `${packs.length} pack${packs.length === 1 ? '' : 's'}` : 'Credit packs';
      }
    }).finally(() => {
      creditsLoadPromise = null;
    });
    return creditsLoadPromise;
  }

  async function _openSubmenu(kind) {
    if (openSubmenu === kind) {
      _closeSubmenus();
      return;
    }
    _closeSubmenus();
    openSubmenu = kind;

    if (kind === 'layout') {
      const current = await getLayoutSettings();
      refreshLayoutActiveItems(layoutSub, current);
      const valueEl = layoutRow.querySelector('[data-menu-value="layout"]');
      if (valueEl) valueEl.textContent = getLayoutComboSummary(current);
      _positionSubmenu(layoutSub, layoutRow, 232);
      layoutSub.style.display = 'block';
      layoutRow.setAttribute('aria-expanded', 'true');
    } else if (kind === 'implement') {
      const active = await getIdeAssistTarget();
      refreshIdeAssistActiveItems(ideSub, active);
      const valueEl = ideRow.querySelector('[data-menu-value="implement"]');
      if (valueEl) valueEl.textContent = getIdeAssistRowLabel(active);
      _positionSubmenu(ideSub, ideRow, 280);
      ideSub.style.display = 'block';
      ideRow.setAttribute('aria-expanded', 'true');
    } else if (kind === 'text-size') {
      const active = await getPanelTextSize();
      refreshTextSizeActiveItems(textSizeSub, active);
      const valueEl = textSizeRow.querySelector('[data-menu-value="text-size"]');
      if (valueEl) valueEl.textContent = getPanelTextSizeLabel(active);
      _positionSubmenu(textSizeSub, textSizeRow, 220);
      textSizeSub.style.display = 'block';
      textSizeRow.setAttribute('aria-expanded', 'true');
    } else if (kind === 'buy-credits') {
      _positionSubmenu(creditsSub, buyCreditsRow, 280);
      creditsSub.style.display = 'block';
      buyCreditsRow.setAttribute('aria-expanded', 'true');
      await _ensureCreditsLoaded();
      if (openSubmenu === 'buy-credits') {
        _positionSubmenu(creditsSub, buyCreditsRow, 280);
      }
    }
  }

  async function _openMain() {
    const [currentLayout, currentIde, currentAutoStart, currentTextSize] = await Promise.all([
      getLayoutSettings(),
      getIdeAssistTarget(),
      _getAutoStartReviewEnabled(),
      getPanelTextSize()
    ]);
    const layoutVal = layoutRow.querySelector('[data-menu-value="layout"]');
    const ideVal = ideRow.querySelector('[data-menu-value="implement"]');
    const textSizeVal = textSizeRow.querySelector('[data-menu-value="text-size"]');
    if (layoutVal) layoutVal.textContent = getLayoutComboSummary(currentLayout);
    if (ideVal) ideVal.textContent = getIdeAssistRowLabel(currentIde);
    _syncAutoStartToggleUI(autoStartRow, currentAutoStart);
    if (textSizeVal) textSizeVal.textContent = getPanelTextSizeLabel(currentTextSize);
    // Usage can change while the menu is closed (a review just ran): read it again on open,
    // so the meters never show the count from before the last review.
    void creditsUsageMod.refreshCreditsUsageMeter(creditsUsageMeter);
    void creditsUsageMod.refreshDailyCapMeter(dailyCapMeter);
    void refreshUpgradeRow();

    _positionMainMenu(main, settingsButton);
    main.style.display = 'block';
    settingsButton.setAttribute('aria-expanded', 'true');
    await _trackSettingsMenu('settings_menu_open_clicked');
  }

  settingsButton.addEventListener('click', async (e) => {
    e.stopPropagation();
    e.preventDefault();
    const isOpen = main.style.display !== 'none';
    if (isOpen) {
      _closeAll();
      return;
    }
    await _openMain();
  });

  main.addEventListener('click', async (e) => {
    e.stopPropagation();
    const item = e.target.closest('.thinkreview-settings-menu-item');
    if (!item) return;
    const action = item.dataset.menuAction;
    if (action === 'layout') {
      await _trackSettingsMenu('settings_menu_layout_clicked');
      await _openSubmenu('layout');
      return;
    }
    if (action === 'implement') {
      await _trackSettingsMenu('settings_menu_implement_clicked');
      await _openSubmenu('implement');
      return;
    }
    if (action === 'auto-start-review') {
      const next = autoStartRow.getAttribute('aria-checked') !== 'true';
      await _setAutoStartReviewEnabled(next);
      _syncAutoStartToggleUI(autoStartRow, next);
      await _trackSettingsMenu(next ? 'auto_start_review_enabled' : 'auto_start_review_disabled', {
        via: 'settings_header_menu'
      });
      return;
    }
    if (action === 'text-size') {
      await _trackSettingsMenu('settings_menu_text_size_clicked');
      await _openSubmenu('text-size');
      return;
    }
    if (action === 'buy-credits') {
      await _trackSettingsMenu('settings_menu_buy_credits_clicked');
      await _trackSettingsMenu('upgrade_impression', { surface: 'gear' });
      await _openSubmenu('buy-credits');
      return;
    }
    if (action === 'upgrade') {
      const url = item.dataset.upgradeUrl;
      if (!url) return;
      await _trackSettingsMenu('upgrade_button_clicked', {
        surface: 'gear',
        screen_variant: item.dataset.upgradeKind || null,
        url
      });
      _closeAll();
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    if (PORTAL_LINKS[action]) {
      const link = PORTAL_LINKS[action];
      await _trackSettingsMenu(link.analytics, { url: link.url });
      _closeAll();
      window.open(link.url, '_blank', 'noopener,noreferrer');
      return;
    }
    if (action === 'all-settings') {
      await _trackSettingsMenu('settings_opened', { via: 'all_extension_settings' });
      _closeAll();
      chrome.runtime.sendMessage({ type: 'OPEN_EXTENSION_POPUP' });
    }
  });

  creditsSub.addEventListener('click', async (e) => {
    e.stopPropagation();
    const item = e.target.closest('[data-credits-action]');
    if (!item) return;
    const action = item.dataset.creditsAction;

    if (action === 'portal') {
      await _trackSettingsMenu('additional_credits_opened', { via: 'credits_submenu_portal', surface: 'gear' });
      _closeAll();
      window.open(ADDITIONAL_CREDITS_PORTAL_URL, '_blank', 'noopener,noreferrer');
      return;
    }

    if (action === 'checkout') {
      const url = item.dataset.checkoutUrl || ADDITIONAL_CREDITS_PORTAL_URL;
      await _trackSettingsMenu('credit_pack_checkout_clicked', {
        packId: item.dataset.packId || null,
        credits: item.dataset.credits ? Number(item.dataset.credits) : null,
        url,
        surface: 'gear'
      });
      _closeAll();
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  });

  const onDocumentClick = (e) => {
    // Keep menus open while the first-open settings tour is driving them
    if (document.documentElement.hasAttribute('data-thinkreview-tour-active')) {
      return;
    }
    const t = /** @type {Node} */ (e.target);
    if (
      t === settingsButton ||
      settingsButton.contains(t) ||
      main.contains(t) ||
      layoutSub.contains(t) ||
      ideSub.contains(t) ||
      textSizeSub.contains(t) ||
      creditsSub.contains(t) ||
      (t instanceof Element && t.closest('#thinkreview-panel-settings-tour')) ||
      (t instanceof Element && t.closest('#thinkreview-panel-settings-tour-card'))
    ) {
      return;
    }
    _closeAll();
  };
  document.addEventListener('click', onDocumentClick);

  const onStorageChanged = (changes, area) => {
    if (area !== 'local' || !changes[AUTO_START_REVIEW_STORAGE_KEY]) return;
    _syncAutoStartToggleUI(
      autoStartRow,
      changes[AUTO_START_REVIEW_STORAGE_KEY].newValue === true
    );
  };
  chrome.storage.onChanged.addListener(onStorageChanged);

  const reposition = () => {
    if (main.style.display === 'none') return;
    _positionMainMenu(main, settingsButton);
    if (openSubmenu === 'layout') _positionSubmenu(layoutSub, layoutRow, 232);
    if (openSubmenu === 'implement') _positionSubmenu(ideSub, ideRow, 280);
    if (openSubmenu === 'text-size') _positionSubmenu(textSizeSub, textSizeRow, 220);
    if (openSubmenu === 'buy-credits') _positionSubmenu(creditsSub, buyCreditsRow, 280);
  };

  // Coalesce layout reads/writes to at most once per animation frame
  let repositionRaf = 0;
  let layoutFollowUpTimer = 0;
  /** @type {((e: TransitionEvent) => void) | null} */
  let layoutTransitionHandler = null;

  const scheduleReposition = () => {
    if (repositionRaf) return;
    repositionRaf = requestAnimationFrame(() => {
      repositionRaf = 0;
      reposition();
    });
  };

  const clearLayoutFollowUp = () => {
    clearTimeout(layoutFollowUpTimer);
    layoutFollowUpTimer = 0;
    if (layoutTransitionHandler) {
      document
        .getElementById('gitlab-mr-integrated-review')
        ?.removeEventListener('transitionend', layoutTransitionHandler);
      layoutTransitionHandler = null;
    }
  };

  /**
   * After a layout change: one rAF pass now, then one follow-up when the panel's
   * CSS transition ends (fallback timeout matches the 0.5s right/width transition).
   */
  const scheduleRepositionAfterLayoutChange = () => {
    if (main.style.display === 'none') return;
    scheduleReposition();

    clearLayoutFollowUp();
    const panel = document.getElementById('gitlab-mr-integrated-review');
    if (panel) {
      layoutTransitionHandler = (e) => {
        if (e.target !== panel) return;
        if (e.propertyName !== 'right' && e.propertyName !== 'left' && e.propertyName !== 'width') {
          return;
        }
        clearLayoutFollowUp();
        scheduleReposition();
      };
      panel.addEventListener('transitionend', layoutTransitionHandler);
    }

    layoutFollowUpTimer = setTimeout(() => {
      layoutFollowUpTimer = 0;
      if (layoutTransitionHandler) {
        panel?.removeEventListener('transitionend', layoutTransitionHandler);
        layoutTransitionHandler = null;
      }
      scheduleReposition();
    }, 520);
  };

  window.addEventListener('scroll', scheduleReposition, { passive: true });
  window.addEventListener('resize', scheduleReposition, { passive: true });

  const onLayoutChanged = () => {
    scheduleRepositionAfterLayoutChange();
  };
  document.addEventListener('thinkreview:layoutchanged', onLayoutChanged);

  // Keep tooltip text in sync with inclusive menu
  const tooltip = options.settingsWrapper?.querySelector('.thinkreview-settings-tooltip');
  if (tooltip) tooltip.textContent = 'Settings';

  const menuApi = {
    openMain: _openMain,
    openSubmenu: _openSubmenu,
    closeSubmenus: _closeSubmenus,
    closeAll: _closeAll,
    reposition,
    scheduleReposition,
    scheduleRepositionAfterLayoutChange
  };
  // Used by the first-open panel settings tour
  settingsButton.__thinkreviewSettingsMenuApi = menuApi;

  let destroyed = false;
  function _destroy() {
    if (destroyed) return;
    destroyed = true;
    document.removeEventListener('click', onDocumentClick);
    document.removeEventListener('thinkreview:layoutchanged', onLayoutChanged);
    chrome.storage.onChanged.removeListener(onStorageChanged);
    window.removeEventListener('scroll', scheduleReposition);
    window.removeEventListener('resize', scheduleReposition);
    if (repositionRaf) {
      cancelAnimationFrame(repositionRaf);
      repositionRaf = 0;
    }
    clearLayoutFollowUp();
    if (settingsButton.__thinkreviewSettingsMenuApi === menuApi) {
      delete settingsButton.__thinkreviewSettingsMenuApi;
    }
    main.remove();
    layoutSub.remove();
    ideSub.remove();
    textSizeSub.remove();
    creditsSub.remove();
    creditsLoadPromise = null;
  }

  // Body-appended menus/listeners have no natural teardown point, so auto-clean once the
  // panel itself is removed from the DOM (defensive against future panel destroy/recreate
  // flows; currently the panel persists for the tab's lifetime and is never recreated).
  const panelEl = settingsButton.closest('#gitlab-mr-integrated-review');
  if (panelEl && panelEl.parentNode) {
    const panelObserver = new MutationObserver(() => {
      if (!document.body.contains(panelEl)) {
        panelObserver.disconnect();
        _destroy();
      }
    });
    panelObserver.observe(panelEl.parentNode, { childList: true });
  }

  return { destroy: _destroy, ...menuApi };
}
