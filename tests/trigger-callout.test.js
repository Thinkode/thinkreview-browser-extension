import { jest } from '@jest/globals';

let store;
let mod;

beforeAll(async () => {
  store = {};
  globalThis.chrome = {
    runtime: { getURL: (path) => `chrome-extension://id/${path}` },
    storage: {
      local: {
        get: jest.fn(async (keys) => Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]]))),
        set: jest.fn(async (values) => { Object.assign(store, values); })
      }
    }
  };
  mod = await import('../components/popup-modules/trigger-callout.js');
});

beforeEach(() => {
  mod.hideTriggerCallout();
  for (const key of Object.keys(store)) delete store[key];
  document.body.innerHTML = '<button id="thinkreview-sidebar-tab"></button>';
});

const callout = () => document.getElementById('thinkreview-trigger-callout');
const click = (selector) => callout().querySelector(selector).click();
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test('a large pull request shows its size and one action', async () => {
  const onAction = jest.fn();
  const onEvent = jest.fn();
  expect(await mod.showTriggerCallout('large_pr', { details: { patchSize: 84 * 1024 }, onAction, onEvent })).toBe(true);
  expect(callout().textContent).toContain('Large pull request (84 KB)');
  click('.thinkreview-trigger-callout-action');
  expect(onAction).toHaveBeenCalledTimes(1);
  expect(onEvent.mock.calls.flat()).toEqual(['shown', 'clicked']);
  expect(callout()).toBeNull();
});

test('an unknown size leaves the number out', () => {
  expect(mod.getCalloutCopy('large_pr', {}).title).toBe('Large pull request');
});

test('closing the sign-in note hides it for a week, without opening the panel', async () => {
  const onAction = jest.fn();
  await mod.showTriggerCallout('sign_in', { onAction });
  click('.thinkreview-trigger-callout-close');
  await flush();
  expect(onAction).not.toHaveBeenCalled();
  expect(await mod.showTriggerCallout('sign_in', { onAction })).toBe(false);

  const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 24 * 60 * 60 * 1000);
  expect(await mod.showTriggerCallout('sign_in', { onAction })).toBe(true);
  now.mockRestore();
});

test('closing the sign-in note keeps the connect note, and a large PR note always comes back', async () => {
  await mod.showTriggerCallout('sign_in', {});
  click('.thinkreview-trigger-callout-close');
  await flush();
  expect(await mod.showTriggerCallout('connect', { details: { platform: 'bitbucket' } })).toBe(true);
  expect(callout().textContent).toContain('Connect Bitbucket to review');

  await mod.showTriggerCallout('large_pr', {});
  click('.thinkreview-trigger-callout-close');
  await flush();
  expect(await mod.showTriggerCallout('large_pr', {})).toBe(true);
});

test('hiding while the snooze is still being read cancels the note', async () => {
  const pending = mod.showTriggerCallout('sign_in', {});
  mod.hideTriggerCallout();
  expect(await pending).toBe(false);
  expect(callout()).toBeNull();
});

test('shows one note at a time and nothing without a trigger or for an unknown state', async () => {
  await mod.showTriggerCallout('sign_in', {});
  await mod.showTriggerCallout('large_pr', {});
  expect(document.querySelectorAll('#thinkreview-trigger-callout')).toHaveLength(1);
  expect(await mod.showTriggerCallout('nope', {})).toBe(false);
  document.body.innerHTML = '';
  expect(await mod.showTriggerCallout('sign_in', {})).toBe(false);
});
