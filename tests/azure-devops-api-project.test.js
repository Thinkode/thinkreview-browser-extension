/** @jest-environment node */
import { jest } from '@jest/globals';

// A server address can leave the project out: {collection}/_git/{repo}. The client then
// looks the project up once. It is a single shared instance that is set up again for every
// review, so the lookup has to run again after each setup.

const BASE = 'http://tfs.example.test/DefaultCollection';
const NO_PROJECT_ERROR = {
  $id: '1',
  message: 'A project name is required in order to reference a Git repository by name.',
  typeKey: 'ArgumentException',
};

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

/** A stand-in server: lists repositories at collection level, refuses a repository by name without a project. */
function serverFetch(calls) {
  return jest.fn(async (url) => {
    const { pathname } = new URL(url);
    calls.push(pathname);
    if (pathname === '/DefaultCollection/_apis/git/repositories') {
      return jsonResponse(200, {
        // Two projects hold a repository with this name; the address without a project
        // belongs to the one whose project carries the same name.
        value: [{
          id: 'repo-id-2',
          name: 'chromium',
          project: { name: 'demo' },
          remoteUrl: `${BASE}/demo/_git/chromium`,
        }, {
          id: 'repo-id-1',
          name: 'chromium',
          project: { name: 'chromium' },
          remoteUrl: `${BASE}/_git/chromium`,
        }],
      });
    }
    if (pathname.startsWith('/DefaultCollection/_apis/git/repositories/')) {
      return jsonResponse(400, NO_PROJECT_ERROR);
    }
    return jsonResponse(200, { id: 'repo-id-1', name: 'chromium', pullRequestId: 7 });
  });
}

async function setUp(api) {
  await api.init('test-token', 'DefaultCollection', null, 'chromium', 'tfs.example.test', 'http:', '4.1');
  // init starts a repository lookup in the background; let it finish.
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('AzureDevOpsAPI on a server address without a project', () => {
  let calls;
  let AzureDevOpsAPI;

  beforeEach(async () => {
    calls = [];
    global.fetch = serverFetch(calls);
    ({ AzureDevOpsAPI } = await import('../services/azure-devops-api.js'));
  });

  afterEach(() => {
    delete global.fetch;
  });

  it('looks the project up and uses it in the request', async () => {
    const api = new AzureDevOpsAPI();
    await setUp(api);
    const response = await api.makeRequest('git/repositories/chromium/pullRequests/7');
    expect(response.ok).toBe(true);
    expect(api.project).toBe('chromium');
    expect(calls).toContain('/DefaultCollection/chromium/_apis/git/repositories/chromium/pullRequests/7');
  });

  it('looks the project up again when the client is set up for a second review', async () => {
    const api = new AzureDevOpsAPI();
    await setUp(api);
    await api.makeRequest('git/repositories/chromium/pullRequests/7');

    // "Regenerate review" sets the same client up again for the same page.
    await setUp(api);
    const response = await api.makeRequest('git/repositories/chromium/pullRequests/7');
    expect(response.ok).toBe(true);
    expect(api.project).toBe('chromium');
  });

  it('does not keep a failed lookup for the next review', async () => {
    const api = new AzureDevOpsAPI();
    global.fetch = jest.fn(async () => jsonResponse(500, { message: 'temporarily unavailable' }));
    await setUp(api);
    await expect(api.makeRequest('git/repositories/chromium/pullRequests/7')).rejects.toThrow();

    global.fetch = serverFetch(calls);
    await setUp(api);
    const response = await api.makeRequest('git/repositories/chromium/pullRequests/7');
    expect(response.ok).toBe(true);
  });
});
