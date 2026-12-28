import { jest } from '@jest/globals';

// The Allow window the portal opens for a self-hosted server. The page script runs on load,
// so each case builds the page, sets its address, then loads the script afresh.
const PAGE = `
  <h1 id="title"></h1>
  <p id="intro"></p>
  <button type="button" id="allow-btn" hidden>Allow</button>
  <p id="status" class="status"></p>`;

let stored;
let granted;
let grantOnRequest;

async function openWindow(query) {
  document.body.innerHTML = PAGE;
  window.history.replaceState(null, '', `/host-permission.html${query}`);
  jest.resetModules();
  await import('../host-permission.js');
  // Let the "already allowed?" check on load settle.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return {
    button: document.getElementById('allow-btn'),
    status: document.getElementById('status'),
    intro: document.getElementById('intro'),
    title: document.getElementById('title'),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  stored = {};
  granted = new Set();
  grantOnRequest = true;
  window.close = jest.fn();
  globalThis.chrome = {
    permissions: {
      contains: jest.fn(async ({ origins }) => origins.every((origin) => granted.has(origin))),
      request: jest.fn(async ({ origins }) => {
        if (grantOnRequest) origins.forEach((origin) => granted.add(origin));
        return grantOnRequest;
      }),
    },
    storage: {
      local: {
        get: jest.fn(async (keys) => Object.fromEntries(keys.filter((key) => key in stored).map((key) => [key, stored[key]]))),
        set: jest.fn(async (values) => { Object.assign(stored, values); }),
      },
    },
    runtime: { sendMessage: jest.fn(), lastError: undefined },
  };
});

afterEach(() => {
  delete globalThis.chrome;
});

const AZURE = '?platform=azureDevOps&server=https%3A%2F%2Ftfs.example.com';

test('names the server and asks only for that server', async () => {
  const page = await openWindow(AZURE);

  expect(page.title.textContent).toBe('Allow ThinkReview on tfs.example.com');
  expect(page.button.hidden).toBe(false);
  expect(page.button.textContent).toBe('Allow tfs.example.com');

  page.button.click();
  await settle();

  expect(chrome.permissions.request).toHaveBeenCalledWith({ origins: ['https://tfs.example.com/*'] });
  expect(stored.azureDevOpsDomains).toEqual(['https://tfs.example.com']);
  expect(page.status.textContent).toContain('tfs.example.com allowed');
  expect(page.button.hidden).toBe(true);
});

test('a refused permission saves nothing and says so', async () => {
  grantOnRequest = false;
  const page = await openWindow(AZURE);

  page.button.click();
  await settle();

  expect(chrome.storage.local.set).not.toHaveBeenCalled();
  expect(page.status.textContent).toContain('Not allowed');
  expect(page.button.disabled).toBe(false);
});

test('a server that could not be saved is not reported as done', async () => {
  chrome.storage.local.set.mockRejectedValue(new Error('quota'));
  const page = await openWindow(AZURE);

  page.button.click();
  await settle();

  expect(page.status.textContent).toContain('could not be saved');
  expect(page.status.className).toContain('error');
  expect(window.close).not.toHaveBeenCalled();
});

test('a server already allowed needs no click', async () => {
  granted.add('https://tfs.example.com/*');
  stored.azureDevOpsDomains = ['tfs.example.com'];
  const page = await openWindow(AZURE);

  expect(page.status.textContent).toContain('tfs.example.com allowed');
  expect(chrome.permissions.request).not.toHaveBeenCalled();
  expect(chrome.storage.local.set).not.toHaveBeenCalled();
});

test.each([
  ['a wildcard host', '?platform=gitlab&server=https%3A%2F%2F*.example.com'],
  ['an unknown kind of server', '?platform=other&server=https%3A%2F%2Fgit.example.com'],
  ['no server at all', ''],
])('offers nothing for %s', async (_name, query) => {
  const page = await openWindow(query);

  expect(page.button.hidden).toBe(true);
  expect(page.intro.textContent).toContain('cannot be used');
  expect(chrome.permissions.contains).not.toHaveBeenCalled();
});
