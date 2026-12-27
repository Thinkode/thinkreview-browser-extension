import { jest } from '@jest/globals';
import {
  domainOrigin,
  isServerAllowed,
  listHasOrigin,
  rememberServerAllowed,
  selfHostedTarget,
} from '../utils/self-hosted-access.js';

describe('selfHostedTarget', () => {
  it('keeps only the origin of a server address', () => {
    expect(selfHostedTarget('azureDevOps', 'https://TFS.Example.com/tfs/DefaultCollection/')).toMatchObject({
      platform: 'azureDevOps',
      storageKey: 'azureDevOpsDomains',
      origin: 'https://tfs.example.com',
      host: 'tfs.example.com',
      pattern: 'https://tfs.example.com/*',
    });
  });

  it('keeps a port and plain http', () => {
    expect(selfHostedTarget('gitlab', 'http://gitlab.internal:8083')).toMatchObject({
      storageKey: 'gitlabDomains',
      origin: 'http://gitlab.internal:8083',
      pattern: 'http://gitlab.internal:8083/*',
    });
  });

  it('knows GitHub Enterprise Server', () => {
    expect(selfHostedTarget('github', 'https://github.example.com')?.storageKey).toBe('githubEnterpriseDomains');
  });

  it.each([
    ['an unknown kind of server', 'bitbucket', 'https://git.example.com'],
    ['an inherited property name', 'constructor', 'https://git.example.com'],
    ['a wildcard host', 'gitlab', 'https://*.example.com'],
    ['every site', 'gitlab', 'https://*/'],
    ['an address with a sign-in', 'gitlab', 'https://user:secret@git.example.com'],
    ['another scheme', 'gitlab', 'ftp://git.example.com'],
    ['an address with no scheme', 'gitlab', 'git.example.com'],
    ['an empty address', 'gitlab', '   '],
    ['something that is not text', 'gitlab', { href: 'https://git.example.com' }],
    ['a very long address', 'gitlab', `https://git.example.com/${'a'.repeat(2100)}`],
  ])('refuses %s', (_name, platform, serverUrl) => {
    expect(selfHostedTarget(platform, serverUrl)).toBeNull();
  });
});

describe('saved domain lists', () => {
  it('reads a saved domain with or without a scheme or path', () => {
    expect(domainOrigin('gitlab.example.com')).toBe('https://gitlab.example.com');
    expect(domainOrigin('https://Gitlab.Example.com/group/')).toBe('https://gitlab.example.com');
    expect(domainOrigin('http://localhost:8083')).toBe('http://localhost:8083');
    expect(domainOrigin('')).toBeNull();
    expect(domainOrigin(null)).toBeNull();
  });

  it('finds a server however it was typed in the settings', () => {
    expect(listHasOrigin(['https://gitlab.com', 'gitlab.example.com'], 'https://gitlab.example.com')).toBe(true);
    expect(listHasOrigin(['https://gitlab.com'], 'https://gitlab.example.com')).toBe(false);
    expect(listHasOrigin(undefined, 'https://gitlab.example.com')).toBe(false);
  });
});

describe('with the browser', () => {
  let stored;
  let granted;

  beforeEach(() => {
    stored = {};
    granted = new Set();
    globalThis.chrome = {
      permissions: {
        contains: jest.fn(async ({ origins }) => origins.every((origin) => granted.has(origin))),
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

  it('is allowed only with both the permission and the saved domain', async () => {
    const target = selfHostedTarget('azureDevOps', 'https://tfs.example.com/tfs');
    expect(await isServerAllowed(target)).toBe(false);

    granted.add('https://tfs.example.com/*');
    expect(await isServerAllowed(target)).toBe(false);

    stored.azureDevOpsDomains = ['https://tfs.example.com'];
    expect(await isServerAllowed(target)).toBe(true);

    granted.clear();
    expect(await isServerAllowed(target)).toBe(false);
  });

  it('adds the server to its list and asks for the review button to be registered', async () => {
    const target = selfHostedTarget('azureDevOps', 'https://tfs.example.com/tfs');
    expect(await rememberServerAllowed(target)).toBe(true);
    expect(stored.azureDevOpsDomains).toEqual(['https://tfs.example.com']);
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ type: 'UPDATE_CONTENT_SCRIPTS' }, expect.any(Function));
  });

  it('keeps gitlab.com when the first self-managed server is added', async () => {
    const target = selfHostedTarget('gitlab', 'https://gitlab.example.com');
    await rememberServerAllowed(target);
    expect(stored.gitlabDomains).toEqual(['https://gitlab.com', 'https://gitlab.example.com']);
  });

  it('keeps every server when two are allowed at the same moment', async () => {
    // Slow storage, so the two changes overlap unless they are run one at a time.
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
    chrome.storage.local.get.mockImplementation(async (keys) => {
      const snapshot = Object.fromEntries(keys.filter((key) => key in stored).map((key) => [key, stored[key]]));
      await tick();
      return snapshot;
    });
    chrome.storage.local.set.mockImplementation(async (values) => {
      await tick();
      Object.assign(stored, values);
    });

    const results = await Promise.all([
      rememberServerAllowed(selfHostedTarget('gitlab', 'https://one.example.com')),
      rememberServerAllowed(selfHostedTarget('gitlab', 'https://two.example.com')),
      rememberServerAllowed(selfHostedTarget('gitlab', 'https://one.example.com')),
    ]);

    expect(results).toEqual([true, true, false]);
    expect(stored.gitlabDomains).toEqual(['https://gitlab.com', 'https://one.example.com', 'https://two.example.com']);
  });

  it('takes the browser lock, so another ThinkReview window waits its turn', async () => {
    const request = jest.fn((_name, task) => task());
    Object.defineProperty(globalThis.navigator, 'locks', { value: { request }, configurable: true });
    try {
      await rememberServerAllowed(selfHostedTarget('github', 'https://ghe.example.com'));
    } finally {
      delete globalThis.navigator.locks;
    }
    expect(request).toHaveBeenCalledWith('thinkreview-saved-domains', expect.any(Function));
    expect(stored.githubEnterpriseDomains).toEqual(['https://ghe.example.com']);
  });

  it('a failed save does not hold up the next one', async () => {
    chrome.storage.local.set.mockRejectedValueOnce(new Error('quota'));
    await expect(rememberServerAllowed(selfHostedTarget('gitlab', 'https://one.example.com'))).rejects.toThrow('quota');
    expect(await rememberServerAllowed(selfHostedTarget('gitlab', 'https://two.example.com'))).toBe(true);
    expect(stored.gitlabDomains).toEqual(['https://gitlab.com', 'https://two.example.com']);
  });

  it('does not add a server twice, however it was saved before', async () => {
    stored.gitlabDomains = ['https://gitlab.com', 'gitlab.example.com'];
    const target = selfHostedTarget('gitlab', 'https://gitlab.example.com/');
    expect(await rememberServerAllowed(target)).toBe(false);
    expect(chrome.storage.local.set).not.toHaveBeenCalled();
    expect(chrome.runtime.sendMessage).toHaveBeenCalled();
  });
});
