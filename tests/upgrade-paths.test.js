import { jest } from '@jest/globals';
import {
  PORTAL_SUBSCRIPTION_URL,
  normalizePlan,
  planBadge,
  starterCredits,
  basicOfferFromConfig,
  loadBasicOffer,
  resolveUpgradePath,
  shouldShowUpgradeLine
} from '../components/utils/upgrade-paths.js';

const OFFER = {
  cta: 'Start for $1',
  line: '$1 for your first month, then $8/month. Cancel anytime.',
  url: 'https://us-central1-thinkgpt.cloudfunctions.net/startIntroOfferCheckoutThinkReview?t=abc'
};
const sub = (plan) => ({ userSubscriptionData: { userSubscriptionType: plan } });
const starter = (used, extra = {}) => ({
  ...sub('Free'),
  reviewQuota: { monthlyLimit: 10, quotaKind: 'starter', resetsAt: null },
  monthReviewCount: used,
  ...extra
});

describe('plan label', () => {
  test('Basic is a plan of its own, and unknown values are Free', () => {
    expect(normalizePlan('Basic')).toBe('basic');
    expect(normalizePlan(' LITE ')).toBe('lite');
    expect(normalizePlan('Premium')).toBe('professional');
    expect(normalizePlan(undefined)).toBe('free');
    expect(normalizePlan('gold')).toBe('free');
    expect(planBadge('basic')).toEqual({ plan: 'basic', label: 'Basic', slug: 'basic' });
    expect(planBadge(null).label).toBe('Free');
  });
});

describe('starter credits', () => {
  test('counts what is left of the one-time pool', () => {
    expect(starterCredits(starter(3))).toEqual({ left: 7, limit: 10 });
    expect(starterCredits(starter(12))).toEqual({ left: 0, limit: 10 });
    expect(starterCredits(starter(undefined))).toEqual({ left: 10, limit: 10 });
  });

  test('monthly accounts are not on starter credits', () => {
    expect(starterCredits({ reviewQuota: { monthlyLimit: 30, quotaKind: 'monthly' }, monthReviewCount: 3 })).toBeNull();
    expect(starterCredits({ reviewQuota: { monthlyLimit: 0, quotaKind: 'starter' } })).toBeNull();
    expect(starterCredits({})).toBeNull();
  });
});

describe('Basic offer from the server config', () => {
  test('uses the Basic row the server sends', () => {
    const config = { plans: [{ id: 'basic', ctaText: ' Start for $1 ', tagline: OFFER.line, checkoutUrl: OFFER.url }, { id: 'lite' }] };
    expect(basicOfferFromConfig(config)).toEqual(OFFER);
  });

  test('no offer without a Basic row, a button text or a safe link', () => {
    expect(basicOfferFromConfig({ plans: [{ id: 'lite', ctaText: 'x', checkoutUrl: OFFER.url }] })).toBeNull();
    expect(basicOfferFromConfig({ plans: [{ id: 'basic', ctaText: '', checkoutUrl: OFFER.url }] })).toBeNull();
    expect(basicOfferFromConfig({ plans: [{ id: 'basic', ctaText: 'Go', checkoutUrl: 'javascript:alert(1)' }] })).toBeNull();
    expect(basicOfferFromConfig(null)).toBeNull();
  });
});

describe('upgrade path', () => {
  test('starter account that can have the offer', () => {
    const path = resolveUpgradePath(starter(3, { introOfferEligible: true }), OFFER);
    expect(path.kind).toBe('starter');
    expect(path.message).toBe('7 of 10 starter credits left. $1 for your first month, then $8/month. Cancel anytime.');
    expect(path.cta).toBe('Start for $1');
    expect(path.url).toBe(OFFER.url);
    expect(path.urgent).toBe(false);
    expect(resolveUpgradePath(starter(8, { introOfferEligible: true }), OFFER).urgent).toBe(true);
  });

  test('the offer is never promised unless the server said the account is eligible', () => {
    for (const flag of [false, undefined, 'true']) {
      const path = resolveUpgradePath(starter(3, { introOfferEligible: flag }), OFFER);
      expect(path.cta).toBe('See plans');
      expect(path.url).toBe(PORTAL_SUBSCRIPTION_URL);
      expect(path.message).toBe('7 of 10 starter credits left. Choose a plan to keep reviewing.');
    }
    // Eligible, but the server sent no offer.
    expect(resolveUpgradePath(starter(3, { introOfferEligible: true }), null).cta).toBe('See plans');
  });

  test('account on the old free monthly credits', () => {
    const stored = { ...sub('Free'), reviewQuota: { monthlyLimit: 30, quotaKind: 'monthly' }, introOfferEligible: true };
    const withOffer = resolveUpgradePath(stored, OFFER);
    expect(withOffer.kind).toBe('free');
    expect(withOffer.cta).toBe('Start for $1');
    expect(resolveUpgradePath(stored, null).cta).toBe('See plans');
  });

  test('Basic is pointed to Lite, Lite to Professional, and the top plans to nothing', () => {
    const basic = resolveUpgradePath(sub('Basic'), OFFER);
    expect(basic.cta).toBe('Upgrade to Lite');
    expect(basic.url).toBe(PORTAL_SUBSCRIPTION_URL);
    expect(basic.showAfterReview).toBe(true);

    const lite = resolveUpgradePath(sub('Lite'));
    expect(lite.cta).toBe('Upgrade to Professional');
    expect(lite.showAfterReview).toBe(false);

    expect(resolveUpgradePath(sub('Professional'))).toBeNull();
    expect(resolveUpgradePath(sub('Teams'))).toBeNull();
  });
});

describe('line after a review', () => {
  const NOW = 1_800_000_000_000;
  const DAY = 24 * 3600 * 1000;
  const basic = resolveUpgradePath(sub('Basic'));

  test('hidden for three days after it is dismissed, per kind', () => {
    expect(shouldShowUpgradeLine(basic, {}, NOW)).toBe(true);
    expect(shouldShowUpgradeLine(basic, { basic: NOW - DAY }, NOW)).toBe(false);
    expect(shouldShowUpgradeLine(basic, { basic: NOW - 4 * DAY }, NOW)).toBe(true);
    expect(shouldShowUpgradeLine(basic, { starter: NOW - DAY }, NOW)).toBe(true);
  });

  test('low starter credits are shown even after a dismissal', () => {
    const low = resolveUpgradePath(starter(8));
    expect(shouldShowUpgradeLine(low, { starter: NOW - DAY }, NOW)).toBe(true);
    const plenty = resolveUpgradePath(starter(2));
    expect(shouldShowUpgradeLine(plenty, { starter: NOW - DAY }, NOW)).toBe(false);
  });

  test('never for Lite subscribers or accounts with nothing to upgrade to', () => {
    expect(shouldShowUpgradeLine(resolveUpgradePath(sub('Lite')), {}, NOW)).toBe(false);
    expect(shouldShowUpgradeLine(null, {}, NOW)).toBe(false);
  });
});

describe('offer cache', () => {
  test('an offer fetched for one account is not handed to another', async () => {
    const calls = [];
    const cloudUrl = new URL('./fixtures/fake-cloud-service.js', import.meta.url).href;
    globalThis.__fakeUpgradeConfig = (email) => {
      calls.push(email);
      return { plans: [{ id: 'basic', ctaText: 'Start for $1', tagline: 'x', checkoutUrl: `https://example.com/checkout?for=${encodeURIComponent(email)}` }] };
    };
    globalThis.chrome = { runtime: { getURL: jest.fn(() => cloudUrl) } };

    const first = await loadBasicOffer('a@example.com');
    const again = await loadBasicOffer('A@Example.com ');
    const other = await loadBasicOffer('b@example.com');

    expect(first.url).toContain('a%40example.com');
    expect(again).toBe(first);
    expect(other.url).toContain('b%40example.com');
    expect(calls).toEqual(['a@example.com', 'b@example.com']);
    expect(await loadBasicOffer(null)).toBeNull();

    delete globalThis.chrome;
    delete globalThis.__fakeUpgradeConfig;
  });
});

describe('offer fetch failures', () => {
  test('a failed fetch is tried again on the next call', async () => {
    let calls = 0;
    const cloudUrl = new URL('./fixtures/fake-cloud-service.js', import.meta.url).href;
    globalThis.__fakeUpgradeConfig = () => {
      calls += 1;
      if (calls === 1) throw new Error('network down');
      return { plans: [{ id: 'basic', ctaText: 'Start for $1', tagline: 'x', checkoutUrl: 'https://example.com/c' }] };
    };
    globalThis.chrome = { runtime: { getURL: jest.fn(() => cloudUrl) } };
    expect(await loadBasicOffer('retry@example.com')).toBeNull();
    expect((await loadBasicOffer('retry@example.com')).cta).toBe('Start for $1');
    expect(calls).toBe(2);
    delete globalThis.chrome;
    delete globalThis.__fakeUpgradeConfig;
  });
});
