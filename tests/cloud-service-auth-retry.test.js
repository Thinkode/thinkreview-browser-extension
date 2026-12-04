import { jest } from '@jest/globals';

let stored;
const reply = (status) => ({ status, ok: status < 400 });

beforeEach(() => {
  stored = { extensionAuthToken: 'old', userData: { email: 'a@example.com' } };
  globalThis.chrome = {
    runtime: { id: 'x', getManifest: () => ({ version: '1' }), getURL: (p) => p, sendMessage: jest.fn(async () => {}) },
    storage: {
      local: {
        get: jest.fn(async () => ({ ...stored })),
        remove: jest.fn(async (keys) => { keys.forEach((key) => { delete stored[key]; }); }),
      },
    },
  };
});

const { CloudService } = await import('../services/cloud-service.js');
const { isCurrentExtensionToken } = await import('../utils/extension-auth.js');
const sentTokens = () => globalThis.fetch.mock.calls.map(([, init]) => init.headers.Authorization);

test('retries once with the new token when sign-in replaced it mid-request', async () => {
  globalThis.fetch = jest.fn()
    .mockImplementationOnce(async () => { stored.extensionAuthToken = 'new'; return reply(401); })
    .mockImplementationOnce(async () => reply(200));
  await expect(CloudService.thinkReviewFetch('https://x/review', {})).resolves.toMatchObject({ status: 200 });
  expect(sentTokens()).toEqual(['Bearer old', 'Bearer new']);
  expect(stored.userData).toBeDefined();
});

test('signs out without retrying when the current token is rejected', async () => {
  globalThis.fetch = jest.fn(async () => reply(401));
  await expect(CloudService.thinkReviewFetch('https://x/review', {})).rejects.toMatchObject({ isAuthExpired: true });
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  expect(stored.userData).toBeUndefined();
});

test('keeps the new session when the retry is rejected', async () => {
  globalThis.fetch = jest.fn(async () => { stored.extensionAuthToken = 'new'; return reply(401); });
  await expect(CloudService.thinkReviewFetch('https://x/review', {})).rejects.toMatchObject({ isAuthExpired: true });
  expect(sentTokens()).toEqual(['Bearer old', 'Bearer new']);
  expect(stored.extensionAuthToken).toBe('new');
});

test('stops after one retry if the token keeps changing', async () => {
  let n = 0;
  globalThis.fetch = jest.fn(async () => { n += 1; stored.extensionAuthToken = `new${n}`; return reply(401); });
  await expect(CloudService.thinkReviewFetch('https://x/review', {})).rejects.toMatchObject({ isAuthExpired: true });
  expect(globalThis.fetch).toHaveBeenCalledTimes(2);
});

test('knows whether a token is still the stored one', async () => {
  await expect(isCurrentExtensionToken('old')).resolves.toBe(true);
  await expect(isCurrentExtensionToken('other')).resolves.toBe(false);
});
