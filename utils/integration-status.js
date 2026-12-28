/**
 * Which cloud hosts have a portal integration (OAuth or a cloud PAT).
 * On-prem credentials do not count.
 *
 * @param {Record<string, Array<{ authType?: string, profile?: string }>>|null|undefined} integrations
 * @returns {{ github: boolean, gitlab: boolean, bitbucket: boolean, azure: boolean }}
 */
export function cloudHostsFromIntegrations(integrations) {
  const hosts = { github: false, gitlab: false, bitbucket: false, azure: false };
  if (!integrations || typeof integrations !== 'object') return hosts;

  const rows = (key) => (Array.isArray(integrations[key]) ? integrations[key] : []);
  const matches = (list, predicate) => list.some((row) => row && predicate(row));

  hosts.github = matches(
    rows('github'),
    (row) => row.authType === 'github_app' || row.profile === 'github_cloud'
  );
  hosts.gitlab = matches(
    rows('gitlab'),
    (row) => row.authType === 'gitlab_oauth' || row.profile === 'gitlab_com'
  );
  hosts.bitbucket = matches(
    rows('bitbucket'),
    (row) => row.authType === 'bitbucket_oauth' || row.profile === 'bitbucket_cloud'
  );
  hosts.azure = matches(
    rows('azureDevOps'),
    (row) =>
      row.authType === 'azure_devops_oauth' ||
      row.profile === 'azure_dev' ||
      row.profile === 'azure_visualstudio'
  );
  return hosts;
}

/**
 * Whether a URL review (reviewUrlCode) can find a portal credential for this platform.
 * Mirrors the server's pickCredentialForRepositoryUrl: a credential row counts when its
 * status is missing (saved before status tracking) or 'active'. The server may still
 * reject a counted row (wrong org, missing secret), so only `false` is definitive.
 *
 * @param {Record<string, Array<{ status?: string }>>|null|undefined} integrations
 * @param {'bitbucket'|'azureDevOps'} platformKey
 * @returns {boolean|null} null when the integrations are unknown, so callers fail open
 */
export function hasUsableUrlReviewCredential(integrations, platformKey) {
  if (!integrations || typeof integrations !== 'object') return null;
  const rows = integrations[platformKey];
  if (!Array.isArray(rows)) return null;
  return rows.some((row) => row && (!row.status || row.status === 'active'));
}

const SELF_HOSTED_PROFILES = {
  github: 'github_enterprise',
  gitlab: 'gitlab_self_hosted',
  azureDevOps: 'azure_server',
};

function credentialLabel(row) {
  const raw = row.baseUrl || row.organizationUrl || row.customDomainHost || '';
  return String(raw).trim();
}

/**
 * Portal credentials for self-hosted hosts. A baseUrl such as a custom GitLab
 * domain counts even when the profile name varies.
 * @returns {{ github: string[], gitlab: string[], azure: string[], bitbucket: string[] }}
 */
export function selfHostedHostsFromIntegrations(integrations) {
  const empty = { github: [], gitlab: [], azure: [], bitbucket: [] };
  if (!integrations || typeof integrations !== 'object') return empty;
  const rows = (key) => (Array.isArray(integrations[key]) ? integrations[key] : []);

  const labelsFor = (key, profile, extra) => {
    const seen = new Set();
    rows(key).forEach((row) => {
      if (!row || row.authType === 'github_app' || row.authType === 'gitlab_oauth' || row.authType === 'bitbucket_oauth' || row.authType === 'azure_devops_oauth') {
        return;
      }
      const selfHosted = row.profile === profile || extra(row);
      if (!selfHosted) return;
      const label = credentialLabel(row) || row.profile || 'Saved token';
      seen.add(label);
    });
    return [...seen];
  };

  return {
    github: labelsFor('github', SELF_HOSTED_PROFILES.github, (row) => Boolean(row.baseUrl) && row.profile !== 'github_cloud'),
    gitlab: labelsFor('gitlab', SELF_HOSTED_PROFILES.gitlab, (row) => Boolean(row.baseUrl) && row.profile !== 'gitlab_com'),
    azure: labelsFor(
      'azureDevOps',
      SELF_HOSTED_PROFILES.azureDevOps,
      (row) => Boolean(row.baseUrl) && row.profile !== 'azure_dev' && row.profile !== 'azure_visualstudio'
    ),
    bitbucket: labelsFor('bitbucket', 'bitbucket_data_center', (row) => Boolean(row.baseUrl) && row.profile !== 'bitbucket_cloud'),
  };
}

export function hasSavedValue(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Azure badges. A token saved in the extension counts as connected for cloud.
 * The server page is ready when its domain is added and something can read the pull
 * request: a server connection saved in the portal, or a token saved in the extension.
 * A portal connection alone is not enough: without the domain the extension never runs there.
 */
export function azureHostBadges({ portalConnected, portalServerConnected = false, localToken, serverDomains }) {
  const tokenSaved = hasSavedValue(localToken);
  const hasDomain = Array.isArray(serverDomains) && serverDomains.length > 0;
  return {
    cloud: portalConnected || tokenSaved ? 'connected' : 'connect',
    server: hasDomain && (tokenSaved || portalServerConnected) ? 'ready' : 'setup',
  };
}

function parseHostUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch (_) {
    return null;
  }
}

/** Lowercase hostname of a URL or a bare host ('' when it cannot be read). */
export function hostnameOf(value) {
  return parseHostUrl(value)?.hostname.toLowerCase() || '';
}

function isUsableRow(row) {
  return Boolean(row) && (!row.status || row.status === 'active');
}

/**
 * Whether the portal holds a usable connection for this exact host, as a self-hosted
 * server needs: a connection for dev.azure.com cannot read a pull request on a company server.
 *
 * @param {Record<string, Array<object>>|null|undefined} integrations
 * @param {'azureDevOps'|'github'|'gitlab'|'bitbucket'} platformKey
 * @param {string} hostname - hostname of the page (no port)
 * @returns {boolean|null} null when the integrations are unknown
 */
export function hasPortalCredentialForHost(integrations, platformKey, hostname) {
  if (!integrations || typeof integrations !== 'object') return null;
  const rows = integrations[platformKey];
  if (!Array.isArray(rows)) return null;
  const wanted = String(hostname || '').trim().toLowerCase();
  if (!wanted) return false;
  return rows.some((row) => isUsableRow(row)
    && [row.baseUrl, row.customDomainHost].some((value) => hostnameOf(value) === wanted));
}

/**
 * Origins (scheme, host and port) of the Azure DevOps Server connections saved in the portal,
 * for offering them in the popup so the domain does not have to be typed again.
 * @returns {string[]}
 */
export function azureServerOriginsFromIntegrations(integrations) {
  const rows = Array.isArray(integrations?.azureDevOps) ? integrations.azureDevOps : [];
  const origins = new Set();
  rows.forEach((row) => {
    if (!isUsableRow(row) || row.authType === 'azure_devops_oauth') return;
    if (row.profile === 'azure_dev' || row.profile === 'azure_visualstudio') return;
    const url = parseHostUrl(row.baseUrl || row.customDomainHost);
    // A wildcard host is never offered: the Allow button would ask for access to a whole domain.
    if (url && url.hostname.includes('*')) return;
    if (url && (url.protocol === 'https:' || url.protocol === 'http:')) origins.add(url.origin.toLowerCase());
  });
  return [...origins];
}

/** Lowercase origin (scheme, host and non-default port) of a URL or a bare host ('' when unreadable). */
export function originOf(value) {
  return parseHostUrl(value)?.origin.toLowerCase() || '';
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * Portal servers the browser has not been allowed on yet. Compared by full origin, because
 * the browser grants access per scheme and port: https://tfs.corp:8443 being allowed says
 * nothing about http://tfs.corp:8080.
 * @param {string[]} portalOrigins - from azureServerOriginsFromIntegrations
 * @param {string[]} savedDomains - azureDevOpsDomains from storage
 */
export function azureServerOriginsToAllow(portalOrigins, savedDomains) {
  const saved = new Set(listOf(savedDomains).map(originOf).filter(Boolean));
  return listOf(portalOrigins).filter((origin) => !saved.has(originOf(origin)));
}

/**
 * Whether a usable portal connection belongs to a server whose domain is added here.
 * Matched by hostname, the way a review picks its connection (hasPortalCredentialForHost),
 * so the popup badge and the review cannot disagree.
 */
export function hasPortalConnectionForSavedServer(portalOrigins, savedDomains) {
  const savedHosts = new Set(listOf(savedDomains).map(hostnameOf).filter(Boolean));
  return listOf(portalOrigins).some((origin) => savedHosts.has(hostnameOf(origin)));
}

/**
 * How an Azure DevOps pull request is read for a review.
 *   'patch'   the browser reads it with the token saved in the extension
 *   'url'     ThinkReview cloud reads it with the connection saved in the portal
 *   'connect' nothing can read it yet: ask to connect in the portal (or save a token)
 *   'unverified' a server whose portal connection could not be checked: ask to try again
 *   'token'   only a token in the extension can work here (a local AI provider)
 *
 * On Azure DevOps Services a token saved in the extension comes first, then the portal.
 *
 * On a company server the connection saved in the portal comes first: setup saves it there,
 * and a token left in the extension from before may be the wrong one or expired. The token
 * in the extension is used when the portal has no connection for that server, when the
 * portal could not be read, and (`preferExtensionToken`) after ThinkReview cloud failed to
 * read the server with the portal connection. A server needs a connection saved for its
 * own host, so `portalCredential` is asked per host there; a connection saved for another
 * host is never tried against it. With no token to fall back on, an unreadable portal is
 * 'unverified' and not 'connect', so a network hiccup does not tell a connected user to
 * connect.
 *
 * @param {{ isServicesHost: boolean, aiProvider: string, hasExtensionPat: boolean,
 *   portalCredential: boolean|null, preferExtensionToken?: boolean }} input
 *   portalCredential: true or false when the portal was read, null when it could not be
 *   (or was not asked).
 */
export function azureReviewRoute({
  isServicesHost,
  aiProvider,
  hasExtensionPat,
  portalCredential,
  preferExtensionToken = false,
}) {
  if (aiProvider !== 'cloud') return hasExtensionPat ? 'patch' : 'token';
  if (isServicesHost) {
    if (hasExtensionPat) return 'patch';
    return portalCredential === false ? 'connect' : 'url';
  }
  if (hasExtensionPat && preferExtensionToken) return 'patch';
  if (portalCredential === true) return 'url';
  if (hasExtensionPat) return 'patch';
  return portalCredential === false ? 'connect' : 'unverified';
}

/**
 * Whether a failed cloud review of a company server should be tried again in the browser
 * with the token saved in the extension: there is such a token and it has not been tried
 * yet in this run. Before the portal connection came first, that token was the only way
 * this server was read, so whatever went wrong in the cloud (unreachable, refused, a wrong
 * address, a server error) it gets its turn. The one exception is an account limit (usage
 * limit, pull request too large on this plan): the same account pays for either route.
 */
export function shouldRetryServerReviewWithExtensionToken({
  serverUrlReview,
  hasExtensionPat,
  alreadyRetried,
  accountLimit = false,
}) {
  return Boolean(serverUrlReview && hasExtensionPat && !alreadyRetried && !accountLimit);
}

/**
 * True when ThinkReview cloud reached the server but found no Git API at the address saved
 * in the portal: the address is the server alone, without its collection.
 */
export function isServerAddressProblemText(text) {
  return /Failed to find api location for area/i.test(String(text || ''));
}

/** What to tell the user when the address saved in the portal has no Git API behind it. */
export const SERVER_ADDRESS_PROBLEM_MESSAGE =
  'ThinkReview could not find the Git API at the server address saved in the portal. '
  + 'Open Integrations in the ThinkReview portal and save the address with its collection, '
  + 'for example https://tfs.company.com/DefaultCollection.';

/**
 * Arguments for the second run of a server review (the one that uses the extension token).
 * A manual request the user made while the first run was in flight is answered by this
 * second run, so its wishes win: regenerate when either run asked for it, and count the
 * run as manual once the user asked for it.
 */
export function serverRetryArguments({ forceRegenerate, isAutoTriggered, pendingManualReview }) {
  const queued = pendingManualReview || null;
  return {
    forceRegenerate: Boolean(forceRegenerate || (queued && queued.forceRegenerate)),
    isAutoTriggered: Boolean(isAutoTriggered && !queued),
  };
}

/**
 * True when a URL review failed because ThinkReview cloud could not open a connection
 * to the Git server (a server inside a company network, a private DNS name, a certificate
 * the cloud does not trust), as opposed to the server answering with an error.
 */
export function isGitHostUnreachableText(text) {
  const msg = String(text || '');
  return /\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPROTO|ECONNABORTED|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)\b/.test(msg)
    || /getaddrinfo|socket hang up|fetch failed|timeout of \d+ ?ms exceeded/i.test(msg)
    || /self[- ]signed certificate|unable to verify the first certificate|unable to get local issuer certificate/i.test(msg)
    || /\b(DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|CERT_HAS_EXPIRED|ERR_TLS_CERT_ALTNAME_INVALID)\b/.test(msg);
}

/**
 * The server's own message out of an error such as `HTTP error 500: {"message":"..."}`,
 * for showing under a prompt; the text unchanged when there is no such message in it.
 */
export function serverErrorMessage(text) {
  const raw = String(text || '');
  const start = raw.indexOf('{');
  if (start === -1) return raw;
  try {
    const message = JSON.parse(raw.slice(start))?.message;
    return typeof message === 'string' && message.trim() ? message.trim() : raw;
  } catch (_) {
    return raw;
  }
}
