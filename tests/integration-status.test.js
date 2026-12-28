import {
  azureHostBadges,
  azureReviewRoute,
  azureServerOriginsFromIntegrations,
  azureServerOriginsToAllow,
  cloudHostsFromIntegrations,
  hasPortalConnectionForSavedServer,
  hasPortalCredentialForHost,
  hasUsableUrlReviewCredential,
  hostnameOf,
  originOf,
  isGitHostUnreachableText,
  selfHostedHostsFromIntegrations,
  serverErrorMessage,
  shouldRetryServerReviewWithExtensionToken,
  serverRetryArguments,
  isServerAddressProblemText,
} from '../utils/integration-status.js';

describe('cloudHostsFromIntegrations', () => {
  it('marks a host connected only for its cloud OAuth or cloud profile', () => {
    expect(cloudHostsFromIntegrations({
      github: [{ authType: 'github_app', profile: 'github_cloud' }],
      gitlab: [{ authType: 'pat', profile: 'gitlab_self_hosted' }],
      bitbucket: [{ authType: 'bitbucket_oauth' }],
      azureDevOps: [{ authType: 'pat', profile: 'azure_server' }],
    })).toEqual({
      github: true,
      gitlab: false,
      bitbucket: true,
      azure: false,
    });
  });

  it('treats a cloud PAT as connected', () => {
    expect(cloudHostsFromIntegrations({
      azureDevOps: [{ authType: 'pat', profile: 'azure_dev' }],
      gitlab: [{ authType: 'pat', profile: 'gitlab_com' }],
    })).toMatchObject({ azure: true, gitlab: true, github: false });
  });
});

describe('azureHostBadges', () => {
  it('counts a token saved in the extension as a cloud connection', () => {
    expect(azureHostBadges({
      portalConnected: false,
      localToken: 'pat-value',
      serverDomains: [],
    })).toEqual({ cloud: 'connected', server: 'setup' });
  });

  it('marks the server ready only when a domain and a token are both saved', () => {
    expect(azureHostBadges({
      portalConnected: false,
      localToken: 'pat-value',
      serverDomains: ['devops.example.com'],
    })).toEqual({ cloud: 'connected', server: 'ready' });
    expect(azureHostBadges({
      portalConnected: true,
      localToken: '   ',
      serverDomains: ['devops.example.com'],
    })).toEqual({ cloud: 'connected', server: 'setup' });
  });

  it('marks the server ready with a portal server connection and a domain, without a token', () => {
    expect(azureHostBadges({
      portalConnected: false,
      portalServerConnected: true,
      localToken: '',
      serverDomains: ['https://devops.example.com'],
    })).toEqual({ cloud: 'connect', server: 'ready' });
  });

  it('keeps the server in setup when the portal is connected but no domain is added', () => {
    expect(azureHostBadges({
      portalConnected: true,
      portalServerConnected: true,
      localToken: '',
      serverDomains: [],
    })).toEqual({ cloud: 'connected', server: 'setup' });
  });
});

describe('hasPortalCredentialForHost', () => {
  const integrations = {
    azureDevOps: [
      { authType: 'azure_devops_oauth', profile: 'azure_dev' },
      { authType: 'pat', profile: 'azure_server', baseUrl: 'https://DevOps.Example.com:8443/tfs/DefaultCollection', status: 'active' },
      { authType: 'pat', profile: 'azure_server', baseUrl: 'https://old.example.com/tfs', status: 'invalid' },
      { authType: 'pat', profile: 'azure_server', customDomainHost: 'tfs.corp.example' },
    ],
  };

  it('matches the host of a saved collection URL, whatever its case, port or path', () => {
    expect(hasPortalCredentialForHost(integrations, 'azureDevOps', 'devops.example.com')).toBe(true);
    expect(hasPortalCredentialForHost(integrations, 'azureDevOps', 'tfs.corp.example')).toBe(true);
  });

  it('does not count a cloud connection, another server or an unusable token', () => {
    expect(hasPortalCredentialForHost(integrations, 'azureDevOps', 'other.example.com')).toBe(false);
    expect(hasPortalCredentialForHost(integrations, 'azureDevOps', 'old.example.com')).toBe(false);
    expect(hasPortalCredentialForHost({ azureDevOps: [{ authType: 'pat', profile: 'azure_dev' }] }, 'azureDevOps', 'devops.example.com')).toBe(false);
    expect(hasPortalCredentialForHost(integrations, 'azureDevOps', '')).toBe(false);
  });

  it('is unknown when the integrations could not be read', () => {
    expect(hasPortalCredentialForHost(null, 'azureDevOps', 'devops.example.com')).toBeNull();
    expect(hasPortalCredentialForHost({}, 'azureDevOps', 'devops.example.com')).toBeNull();
  });
});

describe('azureServerOriginsFromIntegrations', () => {
  it('lists each usable server once, by origin', () => {
    expect(azureServerOriginsFromIntegrations({
      azureDevOps: [
        { authType: 'azure_devops_oauth', profile: 'azure_dev' },
        { authType: 'pat', profile: 'azure_dev', organizationUrl: 'https://dev.azure.com/acme' },
        { authType: 'pat', profile: 'azure_server', baseUrl: 'https://devops.example.com/tfs/DefaultCollection' },
        { authType: 'pat', profile: 'azure_server', baseUrl: 'https://devops.example.com/tfs/Other' },
        { authType: 'pat', profile: 'azure_server', baseUrl: 'http://tfs.corp.example:8080/tfs', status: 'active' },
        { authType: 'pat', profile: 'azure_server', baseUrl: 'https://gone.example.com', status: 'invalid' },
      ],
    })).toEqual(['https://devops.example.com', 'http://tfs.corp.example:8080']);
    expect(azureServerOriginsFromIntegrations(null)).toEqual([]);
  });
});

describe('hostnameOf', () => {
  it('reads the hostname of a URL or a bare host', () => {
    expect(hostnameOf('https://DevOps.Example.com:8443/tfs')).toBe('devops.example.com');
    expect(hostnameOf('devops.example.com')).toBe('devops.example.com');
    expect(hostnameOf('')).toBe('');
  });
});

describe('azureReviewRoute', () => {
  const cloud = { isServicesHost: true, aiProvider: 'cloud', hasExtensionPat: false };
  const server = { ...cloud, isServicesHost: false };

  it('on Azure DevOps Services, reads with the extension token whenever one is saved', () => {
    expect(azureReviewRoute({ ...cloud, hasExtensionPat: true, portalCredential: true })).toBe('patch');
    expect(azureReviewRoute({ ...cloud, hasExtensionPat: true, portalCredential: null })).toBe('patch');
  });

  it('on a company server, the portal connection comes before a token in the extension', () => {
    expect(azureReviewRoute({ ...server, hasExtensionPat: true, portalCredential: true })).toBe('url');
    expect(azureReviewRoute({ ...server, hasExtensionPat: false, portalCredential: true })).toBe('url');
  });

  it('on a company server, the extension token is used when the portal has nothing for it', () => {
    expect(azureReviewRoute({ ...server, hasExtensionPat: true, portalCredential: false })).toBe('patch');
    // The portal could not be read: the token still works, so nobody is held up.
    expect(azureReviewRoute({ ...server, hasExtensionPat: true, portalCredential: null })).toBe('patch');
  });

  it('on a company server, goes back to the extension token after the cloud failed', () => {
    expect(azureReviewRoute({
      ...server, hasExtensionPat: true, portalCredential: true, preferExtensionToken: true,
    })).toBe('patch');
    expect(azureReviewRoute({
      ...server, hasExtensionPat: true, portalCredential: null, preferExtensionToken: true,
    })).toBe('patch');
    // Nothing to go back to without a token.
    expect(azureReviewRoute({
      ...server, hasExtensionPat: false, portalCredential: true, preferExtensionToken: true,
    })).toBe('url');
  });

  it('uses the portal connection on a company server the same way as on cloud', () => {
    expect(azureReviewRoute({ ...cloud, portalCredential: true })).toBe('url');
    expect(azureReviewRoute({ ...server, portalCredential: true })).toBe('url');
    expect(azureReviewRoute({ ...cloud, portalCredential: false })).toBe('connect');
    expect(azureReviewRoute({ ...server, portalCredential: false })).toBe('connect');
  });

  it('goes ahead on cloud when the portal could not be read, and asks to retry on a server', () => {
    expect(azureReviewRoute({ ...cloud, portalCredential: null })).toBe('url');
    expect(azureReviewRoute({ ...server, portalCredential: null })).toBe('unverified');
  });

  it('with a local AI provider, only a token in the extension can read the pull request', () => {
    expect(azureReviewRoute({ ...cloud, aiProvider: 'ollama', portalCredential: null })).toBe('token');
    expect(azureReviewRoute({ ...server, aiProvider: 'ollama', portalCredential: null })).toBe('token');
    expect(azureReviewRoute({ ...server, aiProvider: 'ollama', hasExtensionPat: true, portalCredential: true })).toBe('patch');
    expect(azureReviewRoute({ ...cloud, aiProvider: 'ollama', hasExtensionPat: true, portalCredential: null })).toBe('patch');
  });
});

describe('shouldRetryServerReviewWithExtensionToken', () => {
  const failed = { serverUrlReview: true, hasExtensionPat: true, alreadyRetried: false };

  it('retries any failed cloud review of a server when a token is saved', () => {
    // Unreachable, refused, a wrong address, a server error: the token read this server before.
    expect(shouldRetryServerReviewWithExtensionToken(failed)).toBe(true);
    expect(shouldRetryServerReviewWithExtensionToken({ ...failed, accountLimit: false })).toBe(true);
  });

  it('does not retry without a token, twice, on cloud hosts, or for an account limit', () => {
    expect(shouldRetryServerReviewWithExtensionToken({ ...failed, hasExtensionPat: false })).toBe(false);
    expect(shouldRetryServerReviewWithExtensionToken({ ...failed, alreadyRetried: true })).toBe(false);
    expect(shouldRetryServerReviewWithExtensionToken({ ...failed, serverUrlReview: false })).toBe(false);
    // A usage limit or a pull request too large for the plan: the same account pays either way.
    expect(shouldRetryServerReviewWithExtensionToken({ ...failed, accountLimit: true })).toBe(false);
  });
});

describe('isGitHostUnreachableText', () => {
  it('recognises a server the cloud could not open a connection to', () => {
    [
      'getaddrinfo ENOTFOUND devops.corp.example',
      'connect ETIMEDOUT 10.0.0.12:443',
      'connect ECONNREFUSED 203.0.113.9:8080',
      'socket hang up',
      'self-signed certificate in certificate chain',
      'unable to verify the first certificate',
    ].forEach((text) => expect(isGitHostUnreachableText(text)).toBe(true));
  });

  it('leaves answers from the server alone', () => {
    [
      'TF400813: The user is not authorized to access this resource.',
      'Failed request: (401)',
      'Git credentials unavailable for this repository URL.',
      'Pull request 12 was not found',
      '',
      null,
    ].forEach((text) => expect(isGitHostUnreachableText(text)).toBe(false));
  });
});

describe('selfHostedHostsFromIntegrations', () => {
  it('reads a self-hosted GitLab base URL and ignores gitlab.com OAuth', () => {
    expect(selfHostedHostsFromIntegrations({
      gitlab: [
        { authType: 'gitlab_oauth', profile: 'gitlab_com' },
        { authType: 'pat', profile: 'gitlab_self_hosted', baseUrl: 'https://afef-149-86-86-166.ngrok-free.app' },
      ],
      github: [{ authType: 'pat', profile: 'github_enterprise', baseUrl: 'https://github.example.com' }],
    })).toEqual({
      github: ['https://github.example.com'],
      gitlab: ['https://afef-149-86-86-166.ngrok-free.app'],
      azure: [],
      bitbucket: [],
    });
  });

  it('does not treat a cloud Azure DevOps URL as an on-prem server', () => {
    expect(selfHostedHostsFromIntegrations({
      azureDevOps: [
        { authType: 'pat', profile: 'azure_dev', baseUrl: 'https://dev.azure.com/myorg' },
        { authType: 'pat', profile: 'azure_server', baseUrl: 'https://devops.example.com/tfs/DefaultCollection' },
      ],
    }).azure).toEqual(['https://devops.example.com/tfs/DefaultCollection']);
  });
});

describe('hasUsableUrlReviewCredential', () => {
  it('is false only when the platform has no usable credential', () => {
    expect(hasUsableUrlReviewCredential({ bitbucket: [], azureDevOps: [] }, 'bitbucket')).toBe(false);
    expect(hasUsableUrlReviewCredential({
      azureDevOps: [{ status: 'invalid' }, { status: 'missing_permissions' }],
    }, 'azureDevOps')).toBe(false);
  });

  it('counts active and legacy (no status) credentials like the server does', () => {
    expect(hasUsableUrlReviewCredential({ bitbucket: [{ authType: 'bitbucket_oauth', status: 'active' }] }, 'bitbucket')).toBe(true);
    expect(hasUsableUrlReviewCredential({ azureDevOps: [{ authType: 'pat', profile: 'azure_server' }] }, 'azureDevOps')).toBe(true);
  });

  it('returns null when integrations are unknown so callers fail open', () => {
    expect(hasUsableUrlReviewCredential(null, 'bitbucket')).toBeNull();
    expect(hasUsableUrlReviewCredential({}, 'bitbucket')).toBeNull();
    expect(hasUsableUrlReviewCredential({ bitbucket: 'oops' }, 'bitbucket')).toBeNull();
  });
});

describe('serverErrorMessage', () => {
  it('reads the message out of an HTTP error body', () => {
    expect(serverErrorMessage('HTTP error 500: {"status":"error","message":"getaddrinfo ENOTFOUND devops.corp.example","code":"INTERNAL"}'))
      .toBe('getaddrinfo ENOTFOUND devops.corp.example');
  });

  it('leaves other text as it is', () => {
    expect(serverErrorMessage('connect ETIMEDOUT 10.0.0.12:443')).toBe('connect ETIMEDOUT 10.0.0.12:443');
    expect(serverErrorMessage('HTTP error 500: {not json')).toBe('HTTP error 500: {not json');
    expect(serverErrorMessage(null)).toBe('');
  });
});

describe('originOf', () => {
  it('keeps the scheme and a non-default port', () => {
    expect(originOf('https://TFS.corp.example:8443/tfs/DefaultCollection')).toBe('https://tfs.corp.example:8443');
    expect(originOf('https://tfs.corp.example:443/tfs')).toBe('https://tfs.corp.example');
    expect(originOf('tfs.corp.example')).toBe('https://tfs.corp.example');
    expect(originOf('')).toBe('');
  });
});

describe('azureServerOriginsToAllow', () => {
  it('hides a server once its own origin is added', () => {
    expect(azureServerOriginsToAllow(['https://devops.example.com'], ['https://devops.example.com/'])).toEqual([]);
    expect(azureServerOriginsToAllow(['https://devops.example.com'], [])).toEqual(['https://devops.example.com']);
    expect(azureServerOriginsToAllow(['https://devops.example.com'], undefined)).toEqual(['https://devops.example.com']);
  });

  it('still offers the same host on another scheme or port', () => {
    expect(azureServerOriginsToAllow(
      ['http://tfs.corp.example:8080', 'https://tfs.corp.example:8443'],
      ['https://tfs.corp.example:8443']
    )).toEqual(['http://tfs.corp.example:8080']);
  });
});

describe('hasPortalConnectionForSavedServer', () => {
  it('is true only for a portal server whose domain is added', () => {
    expect(hasPortalConnectionForSavedServer(['https://devops.example.com'], ['https://devops.example.com'])).toBe(true);
    expect(hasPortalConnectionForSavedServer(['https://other.example.com'], ['https://devops.example.com'])).toBe(false);
    expect(hasPortalConnectionForSavedServer(['https://devops.example.com'], [])).toBe(false);
    expect(hasPortalConnectionForSavedServer([], ['https://devops.example.com'])).toBe(false);
  });

  it('does not count a server whose portal token is unusable', () => {
    const origins = azureServerOriginsFromIntegrations({
      azureDevOps: [{ authType: 'pat', profile: 'azure_server', baseUrl: 'https://devops.example.com/tfs', status: 'invalid' }],
    });
    expect(hasPortalConnectionForSavedServer(origins, ['https://devops.example.com'])).toBe(false);
  });
});

describe('serverRetryArguments', () => {
  it('repeats the first run when nothing was asked meanwhile', () => {
    expect(serverRetryArguments({ forceRegenerate: false, isAutoTriggered: true, pendingManualReview: null }))
      .toEqual({ forceRegenerate: false, isAutoTriggered: true });
    expect(serverRetryArguments({ forceRegenerate: true, isAutoTriggered: false, pendingManualReview: null }))
      .toEqual({ forceRegenerate: true, isAutoTriggered: false });
  });

  it('regenerates when a manual request queued during the first run asked for it', () => {
    expect(serverRetryArguments({ forceRegenerate: false, isAutoTriggered: true, pendingManualReview: { forceRegenerate: true } }))
      .toEqual({ forceRegenerate: true, isAutoTriggered: false });
  });

  it('counts the second run as manual once the user asked for a review', () => {
    expect(serverRetryArguments({ forceRegenerate: false, isAutoTriggered: true, pendingManualReview: { forceRegenerate: false } }))
      .toEqual({ forceRegenerate: false, isAutoTriggered: false });
  });

  it('keeps a regeneration the first run already asked for', () => {
    expect(serverRetryArguments({ forceRegenerate: true, isAutoTriggered: false, pendingManualReview: { forceRegenerate: false } }))
      .toEqual({ forceRegenerate: true, isAutoTriggered: false });
  });
});

describe('a server address without a Git API', () => {
  const failure = 'HTTP error 500: {"status":"error","message":"Failed to find api location for area: git id: d43911ee-6958-46b0-a42b-8445b8a0d004","code":"INTERNAL_ERROR"}';

  it('is recognised from the cloud error', () => {
    expect(isServerAddressProblemText(failure)).toBe(true);
    expect(isServerAddressProblemText('HTTP error 500: {"message":"connect ECONNREFUSED"}')).toBe(false);
    expect(isServerAddressProblemText('')).toBe(false);
  });

  it('is answered with the extension token when one is saved', () => {
    const failed = { serverUrlReview: true, hasExtensionPat: true, alreadyRetried: false };
    expect(shouldRetryServerReviewWithExtensionToken(failed)).toBe(true);
    expect(shouldRetryServerReviewWithExtensionToken({ ...failed, hasExtensionPat: false })).toBe(false);
    expect(shouldRetryServerReviewWithExtensionToken({ ...failed, alreadyRetried: true })).toBe(false);
  });
});

describe('review findings on the server fallback', () => {
  it('treats a connection timeout as the cloud not reaching the server', () => {
    expect(isGitHostUnreachableText('HTTP error 500: {"message":"timeout of 30000ms exceeded"}')).toBe(true);
    expect(isGitHostUnreachableText('connect ECONNABORTED')).toBe(true);
    expect(isGitHostUnreachableText('TypeError: fetch failed (UND_ERR_CONNECT_TIMEOUT)')).toBe(true);
    expect(isGitHostUnreachableText('Reviews-limits-exceeded')).toBe(false);
  });

  it('never offers a wildcard host saved in the portal', () => {
    const origins = azureServerOriginsFromIntegrations({
      azureDevOps: [
        { authType: 'pat', profile: 'azure_server', baseUrl: 'https://*.example.com/tfs' },
        { authType: 'pat', profile: 'azure_server', baseUrl: 'https://tfs.example.com/tfs' },
      ],
    });
    expect(origins).toEqual(['https://tfs.example.com']);
  });
});

describe('token users: the route on main against the route now', () => {
  // main: a URL review only on Azure DevOps Services with ThinkReview Cloud and no token saved.
  const routeOnMain = ({ isServicesHost, aiProvider, hasExtensionPat }) => (
    isServicesHost && aiProvider === 'cloud' && !hasExtensionPat ? 'url' : 'patch'
  );
  const cases = [];
  [true, false].forEach((isServicesHost) => {
    ['cloud', 'ollama', 'openai'].forEach((aiProvider) => {
      [true, false, null].forEach((portalCredential) => {
        cases.push({ isServicesHost, aiProvider, hasExtensionPat: true, portalCredential });
      });
    });
  });

  it('keeps the token route for every token user except a server that is also connected in the portal', () => {
    const changed = cases.filter((c) => azureReviewRoute(c) !== routeOnMain(c));
    expect(cases.every((c) => routeOnMain(c) === 'patch')).toBe(true);
    expect(changed).toEqual([
      { isServicesHost: false, aiProvider: 'cloud', hasExtensionPat: true, portalCredential: true },
    ]);
  });

  it('gives that one case the token route back once the cloud attempt has failed', () => {
    const input = { isServicesHost: false, aiProvider: 'cloud', hasExtensionPat: true, portalCredential: true };
    expect(azureReviewRoute(input)).toBe('url');
    expect(shouldRetryServerReviewWithExtensionToken({ serverUrlReview: true, hasExtensionPat: true, alreadyRetried: false })).toBe(true);
    expect(azureReviewRoute({ ...input, preferExtensionToken: true, portalCredential: null })).toBe('patch');
  });
});
