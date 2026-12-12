/**
 * Where an account can go next: its plan label, and the upgrade it is offered in the
 * review panel (after a review, in the header and in the gear menu).
 *
 * Everything is derived from chrome.storage.local, which the background keeps fresh after
 * each review: userSubscriptionData, reviewQuota ({ monthlyLimit, quotaKind, ... }),
 * monthReviewCount and introOfferEligible. Prices and offer wording are not written here:
 * they come from the upgrade prompt config, so the server decides them.
 */

export const PORTAL_SUBSCRIPTION_URL = 'https://portal.thinkreview.dev/subscription';
export const UPGRADE_PATH_STORAGE_KEYS = [
  'userSubscriptionData',
  'reviewQuota',
  'monthReviewCount',
  'introOfferEligible'
];

const PLAN_LABELS = {
  free: 'Free',
  basic: 'Basic',
  lite: 'Lite',
  professional: 'Professional',
  teams: 'Teams'
};

/** Header badge colour classes that exist in integrated-review.css. */
const PLAN_BADGE_SLUGS = {
  free: 'free',
  basic: 'basic',
  lite: 'lite',
  professional: 'professional',
  teams: 'teams'
};

/** Starter credits at or below this are worth pointing out even after a dismissal. */
const LOW_STARTER_CREDITS = 3;

/**
 * @param {string|null|undefined} subscriptionType
 * @returns {'free'|'basic'|'lite'|'professional'|'teams'}
 */
export function normalizePlan(subscriptionType) {
  const raw = String(subscriptionType ?? '').trim().toLowerCase();
  if (raw === 'basic' || raw === 'lite' || raw === 'professional' || raw === 'teams') return raw;
  // Older accounts were stored as "Premium" for Professional.
  if (raw === 'premium') return 'professional';
  return 'free';
}

/** @returns {{ plan: string, label: string, slug: string }} */
export function planBadge(subscriptionType) {
  const plan = normalizePlan(subscriptionType);
  return { plan, label: PLAN_LABELS[plan], slug: PLAN_BADGE_SLUGS[plan] };
}

function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function formatCredits(value) {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * One-time starter credits of an account without a plan.
 * For these accounts the server sends `monthReviewCount` as the credits used since the
 * account was created (the starter period never rolls over), so it is the usage to subtract.
 * @returns {{ left: number, limit: number }|null} null when the account is not on starter credits
 */
export function starterCredits(stored) {
  if (stored?.reviewQuota?.quotaKind !== 'starter') return null;
  const limit = finite(stored.reviewQuota.monthlyLimit);
  if (limit === null || limit <= 0) return null;
  const used = Math.max(0, finite(stored.monthReviewCount) ?? 0);
  return { left: Math.max(0, limit - used), limit };
}

/**
 * The Basic offer as the server describes it, or null when it sends none.
 * @param {Object|null} config - result of CloudService.getUpgradePromptConfig
 * @returns {{ cta: string, line: string, url: string }|null}
 */
export function basicOfferFromConfig(config) {
  const plans = Array.isArray(config?.plans) ? config.plans : [];
  const basic = plans.find((plan) => String(plan?.id || '').toLowerCase() === 'basic');
  if (!basic) return null;
  const url = typeof basic.checkoutUrl === 'string' && /^https:\/\//.test(basic.checkoutUrl) ? basic.checkoutUrl : null;
  const cta = typeof basic.ctaText === 'string' ? basic.ctaText.trim() : '';
  const line = typeof basic.tagline === 'string' ? basic.tagline.trim() : '';
  if (!url || !cta) return null;
  return { cta, line, url };
}

/**
 * The upgrade this account is offered, or null when there is nothing to offer.
 *
 *   starter       account on one-time starter credits
 *   free          account on the old free monthly credits
 *   basic         Basic subscriber: Lite is the next step
 *   lite          Lite subscriber: Professional is the next step (gear menu only)
 *
 * @param {Object} stored - values of UPGRADE_PATH_STORAGE_KEYS
 * @param {{ cta: string, line: string, url: string }|null} [basicOffer] - from basicOfferFromConfig
 * @returns {{ kind: string, message: string, cta: string, url: string, showAfterReview: boolean, urgent: boolean }|null}
 */
export function resolveUpgradePath(stored, basicOffer = null) {
  const plan = normalizePlan(stored?.userSubscriptionData?.userSubscriptionType);

  if (plan === 'free') {
    // The first-period offer is only promised when the server says the account can have it.
    const offer = stored?.introOfferEligible === true ? basicOffer : null;
    const cta = offer ? offer.cta : 'See plans';
    const url = offer ? offer.url : PORTAL_SUBSCRIPTION_URL;
    const starter = starterCredits(stored);
    if (starter) {
      const count = `${formatCredits(starter.left)} of ${formatCredits(starter.limit)} starter credits left.`;
      const next = offer?.line || 'Choose a plan to keep reviewing.';
      return {
        kind: 'starter',
        message: `${count} ${next}`,
        cta,
        url,
        showAfterReview: true,
        urgent: starter.left <= LOW_STARTER_CREDITS
      };
    }
    return {
      kind: 'free',
      message: offer?.line
        ? `Get more review credits with Basic. ${offer.line}`
        : 'Get more review credits and larger PRs with a plan.',
      cta,
      url,
      showAfterReview: true,
      urgent: false
    };
  }

  if (plan === 'basic') {
    return {
      kind: 'basic',
      message: 'Lite reviews with flagship AI models and gives you 200 credits a month.',
      cta: 'Upgrade to Lite',
      url: PORTAL_SUBSCRIPTION_URL,
      showAfterReview: true,
      urgent: false
    };
  }

  if (plan === 'lite') {
    return {
      kind: 'lite',
      message: 'Professional reviews with the most powerful AI models and gives you 600 credits a month.',
      cta: 'Upgrade to Professional',
      url: PORTAL_SUBSCRIPTION_URL,
      // Lite subscribers are not interrupted after each review; the gear menu has the row.
      showAfterReview: false,
      urgent: false
    };
  }

  return null;
}

const DISMISS_KEY = 'thinkreview-upgrade-line-dismissed';
const DISMISS_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * Whether the line after a review should be shown now.
 * A dismissal hides that kind of line for three days; low starter credits show anyway.
 * @param {{ kind: string, showAfterReview: boolean, urgent: boolean }|null} path
 * @param {Object|null|undefined} dismissed - stored { [kind]: epoch ms }
 * @param {number} [now]
 */
export function shouldShowUpgradeLine(path, dismissed, now = Date.now()) {
  if (!path || !path.showAfterReview) return false;
  if (path.urgent) return true;
  const at = Number(dismissed?.[path.kind]);
  return !(Number.isFinite(at) && now - at < DISMISS_MS);
}

export async function readUpgradeLineDismissals() {
  try {
    const stored = await chrome.storage.local.get([DISMISS_KEY]);
    return stored[DISMISS_KEY] || {};
  } catch (_) {
    return {};
  }
}

export async function dismissUpgradeLine(kind, now = Date.now()) {
  try {
    const current = await readUpgradeLineDismissals();
    await chrome.storage.local.set({ [DISMISS_KEY]: { ...current, [kind]: now } });
  } catch (_) {
    /* the line is hidden for this panel either way */
  }
}

/** Per account: the offer link is signed for one email and must never be shown to another. */
const basicOfferCache = new Map();
const OFFER_CACHE_MS = 10 * 60 * 1000;

/**
 * The Basic offer from the server, fetched at most every ten minutes per account.
 * Never rejects: null means "no offer known", and callers fall back to the plans page.
 * @param {string|null} email
 * @returns {Promise<{ cta: string, line: string, url: string }|null>}
 */
export function loadBasicOffer(email) {
  if (!email) return Promise.resolve(null);
  const key = String(email).trim().toLowerCase();
  const now = Date.now();
  const cached = basicOfferCache.get(key);
  if (cached && now - cached.at < OFFER_CACHE_MS) return cached.promise;
  const promise = import(chrome.runtime.getURL('services/cloud-service.js'))
    .then((module) => module.CloudService.getUpgradePromptConfig(email))
    .then((config) => basicOfferFromConfig(config))
    .catch(() => {
      // A failed fetch is not kept: the next refresh tries again.
      if (basicOfferCache.get(key)?.promise === promise) basicOfferCache.delete(key);
      return null;
    });
  // Only the signed-in account's offer is kept.
  basicOfferCache.clear();
  basicOfferCache.set(key, { at: now, promise });
  return promise;
}

/** The signed-in account's email from storage, or null. */
export async function storedAccountEmail() {
  try {
    const stored = await chrome.storage.local.get(['userData', 'user']);
    let email = stored.userData?.email || null;
    if (!email && stored.user) {
      // `user` is stored as a JSON string by the sign-in flow.
      const user = typeof stored.user === 'string' ? JSON.parse(stored.user) : stored.user;
      email = user?.email || null;
    }
    return typeof email === 'string' && email.includes('@') ? email : null;
  } catch (_) {
    return null;
  }
}

/**
 * Everything the panel needs to show the account's upgrade path.
 * @returns {Promise<{ badge: { plan: string, label: string, slug: string }, path: Object|null, starter: Object|null }>}
 */
export async function readUpgradeState() {
  const stored = await chrome.storage.local.get(UPGRADE_PATH_STORAGE_KEYS);
  const badge = planBadge(stored.userSubscriptionData?.userSubscriptionType);
  let offer = null;
  // Only accounts without a plan can have the Basic offer, so only they need the config.
  if (badge.plan === 'free' && stored.introOfferEligible === true) {
    offer = await loadBasicOffer(await storedAccountEmail());
  }
  return { badge, path: resolveUpgradePath(stored, offer), starter: starterCredits(stored) };
}
