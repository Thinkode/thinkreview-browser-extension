import { freshUserDataToStore, reviewTimeMs } from '../utils/user-data-freshness.js';

const at = (iso) => ({ _seconds: Date.parse(iso) / 1000, _nanoseconds: 0 });

describe('account data arriving out of order', () => {
  test('reads every stored time format', () => {
    expect(reviewTimeMs(at('2026-12-12T13:35:00Z'))).toBe(Date.parse('2026-12-12T13:35:00Z'));
    expect(reviewTimeMs({ seconds: 10 })).toBe(10000);
    expect(reviewTimeMs('2026-12-12T13:35:00Z')).toBe(Date.parse('2026-12-12T13:35:00Z'));
    expect(reviewTimeMs(null)).toBeNull();
    expect(reviewTimeMs('soon')).toBeNull();
  });

  test('an older answer keeps the stored usage counts and still stores the rest', () => {
    const stored = { monthReviewCount: 2, todayReviewCount: 2, lastReviewDate: at('2026-12-12T13:35:50Z') };
    const stale = { monthReviewCount: 1, todayReviewCount: 1, lastReviewDate: at('2026-12-12T13:30:00Z'), introOfferEligible: true, reviewQuota: { monthlyLimit: 10 } };
    expect(freshUserDataToStore(stale, stored)).toEqual({ introOfferEligible: true, reviewQuota: { monthlyLimit: 10 } });
  });

  test('a newer or equal answer is stored whole, including lower counts after a reset', () => {
    const stored = { monthReviewCount: 9, lastReviewDate: at('2026-12-12T13:30:00Z') };
    const newer = { monthReviewCount: 0, lastReviewDate: at('2026-12-12T13:35:00Z') };
    expect(freshUserDataToStore(newer, stored)).toEqual(newer);
    const same = { monthReviewCount: 9, lastReviewDate: at('2026-12-12T13:30:00Z') };
    expect(freshUserDataToStore(same, stored)).toEqual(same);
  });

  test('without a time on either side the answer is stored whole', () => {
    expect(freshUserDataToStore({ monthReviewCount: 1 }, { monthReviewCount: 5, lastReviewDate: at('2026-12-12T13:30:00Z') })).toEqual({ monthReviewCount: 1 });
    expect(freshUserDataToStore({ monthReviewCount: 1, lastReviewDate: at('2026-12-12T13:30:00Z') }, {})).toEqual({ monthReviewCount: 1, lastReviewDate: at('2026-12-12T13:30:00Z') });
  });
});
