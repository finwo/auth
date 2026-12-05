import { parseJsonResponse } from '@api/http';
import { createOidcAuth, type StoredTokens } from '@api/oidc';
import {
  adminApi,
  appUrl,
  getDiscovery,
  type AdminClient,
  type AdminClientCreateInput,
  type AdminClientInput,
  type AdminClientListResponse,
  type AdminClientResponse,
  type AdminClientSecretResponse,
  type AdminClientHost,
  type AdminClientHostCreateResponse,
  type AdminClientHostDeleteResponse,
  type AdminClientHostListResponse,
  type AdminGlobalUser,
  type AdminGlobalUserDetail,
  type AdminGlobalUserListResponse,
  type AdminIdentityProvider,
  type AdminIdentityProviderCreateInput,
  type AdminIdentityProviderDeleteResponse,
  type AdminIdentityProviderListResponse,
  type AdminIdentityProviderPatchInput,
  type AdminIdentityProviderResponse,
  type AdminProviderDomainConnectResponse,
  type AdminProviderDomainDisconnectResponse,
  type AdminMeUser,
  type AdminPageQuery,
  type AdminPageResult,
  type AdminRealm,
  type AdminRealmCreateInput,
  type AdminRealmCreateResponse,
  type AdminRealmDeleteResponse,
  type AdminRealmEmailDomain,
  type AdminRealmEmailDomainCreateResponse,
  type AdminRealmEmailDomainDeleteResponse,
  type AdminRealmEmailDomainListResponse,
  type AdminRealmEmailDomainVerifyResponse,
  type AdminRealmHost,
  type AdminRealmHostCreateResponse,
  type AdminRealmHostDeleteResponse,
  type AdminRealmHostListResponse,
  type AdminRealmListResponse,
  type AdminRealmSettings,
  type AdminRealmSettingsInput,
  type AdminRealmUser,
  type AdminRealmUserListResponse,
  type AdminRole,
  type AdminSession,
  type AdminSessionListResponse,
  type AdminSystemSettings,
  type AdminSystemSettingsInput,
  type AdminUserBan,
  type AdminUserDetail,
  type AdminUserLookup,
  type AdminUserMembershipUpdateResponse,
  type AdminUserMutationResponse,
} from './api';

export type AdminTokens = StoredTokens;

const auth = createOidcAuth({
  clientId: 'admin',
  tokenKey: 'admin_tokens',
  flowKey: 'admin_oidc_flow',
  discovery: getDiscovery,
  appUrl,
  deniedMessage: 'Admin sign-in was denied',
  expiredMessage: 'The admin session has expired',
  unavailableMessage: 'Admin discovery is unavailable',
});

export const getAdminTokens = auth.getTokens;
export const clearAdminTokens = auth.clearTokens;
export const startAdminLogin = auth.startLogin;
export const completeAdminLogin = auth.completeLogin;
export const refreshAdminTokens = auth.refreshTokens;
export const ensureAdminAccessToken = auth.ensureAccessToken;
export const loadAdminUser = auth.loadUser;
export const adminSignOut = auth.signOut;

export async function adminJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  let accessToken = await ensureAdminAccessToken();
  let response = await adminApi(path, accessToken, init);
  if (response.status === 401) {
    accessToken = (await refreshAdminTokens()).access_token;
    response = await adminApi(path, accessToken, init);
  }
  return parseJsonResponse<T>(response);
}

function pageParams(query: AdminPageQuery = {}) {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  if (query.q !== undefined) params.set('q', query.q);
  const encoded = params.toString();
  return encoded ? `?${encoded}` : '';
}

export async function loadAdminMe(): Promise<AdminMeUser> {
  const response = await adminJson<{ user: AdminMeUser }>('/api/v1/admin/me');
  return response.user;
}

export async function loadAdminRealms(): Promise<AdminRealm[]> {
  const response = await adminJson<AdminRealmListResponse>('/api/v1/admin/realms?limit=100&offset=0');
  return response.realms;
}

export async function loadAdminRealmsPage(
  query: AdminPageQuery = {}
): Promise<AdminPageResult<AdminRealm>> {
  const response = await adminJson<AdminRealmListResponse>(`/api/v1/admin/realms${pageParams(query)}`);
  return { items: response.realms, page: response.page };
}

export async function createAdminRealm(
  input: AdminRealmCreateInput
): Promise<AdminRealmCreateResponse> {
  return adminJson<AdminRealmCreateResponse>('/api/v1/admin/realms', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function deleteAdminRealm(realmSlug: string): Promise<AdminRealmDeleteResponse> {
  const realm = encodeURIComponent(realmSlug);
  return adminJson<AdminRealmDeleteResponse>(`/api/v1/admin/realms/${realm}`, {
    method: 'DELETE',
  });
}

export async function loadAdminRealmHosts(realmSlug: string): Promise<AdminRealmHost[]> {
  const realm = encodeURIComponent(realmSlug);
  const response = await adminJson<AdminRealmHostListResponse>(
    `/api/v1/admin/realms/${realm}/hosts?limit=100&offset=0`
  );
  return response.hosts;
}

export async function loadAdminRealmHostsPage(
  realmSlug: string,
  query: AdminPageQuery = {}
): Promise<AdminPageResult<AdminRealmHost>> {
  const realm = encodeURIComponent(realmSlug);
  const response = await adminJson<AdminRealmHostListResponse>(
    `/api/v1/admin/realms/${realm}/hosts${pageParams(query)}`
  );
  return { items: response.hosts, page: response.page };
}

export async function createAdminRealmHost(
  realmSlug: string,
  host: string
): Promise<AdminRealmHostCreateResponse> {
  const realm = encodeURIComponent(realmSlug);
  return adminJson<AdminRealmHostCreateResponse>(`/api/v1/admin/realms/${realm}/hosts`, {
    method: 'POST',
    body: JSON.stringify({ host }),
  });
}

export async function deleteAdminRealmHost(
  realmSlug: string,
  host: string
): Promise<AdminRealmHostDeleteResponse> {
  const realm = encodeURIComponent(realmSlug);
  const encoded = encodeURIComponent(host);
  return adminJson<AdminRealmHostDeleteResponse>(
    `/api/v1/admin/realms/${realm}/hosts/${encoded}`,
    { method: 'DELETE' }
  );
}

export async function loadAdminClientHosts(
  realmSlug: string,
  clientId: string
): Promise<AdminClientHost[]> {
  const realm = encodeURIComponent(realmSlug);
  const client = encodeURIComponent(clientId);
  const response = await adminJson<AdminClientHostListResponse>(
    `/api/v1/admin/realms/${realm}/clients/${client}/hosts?limit=100&offset=0`
  );
  return response.hosts;
}

export async function loadAdminClientHostsPage(
  realmSlug: string,
  clientId: string,
  query: AdminPageQuery = {}
): Promise<AdminPageResult<AdminClientHost>> {
  const realm = encodeURIComponent(realmSlug);
  const client = encodeURIComponent(clientId);
  const response = await adminJson<AdminClientHostListResponse>(
    `/api/v1/admin/realms/${realm}/clients/${client}/hosts${pageParams(query)}`
  );
  return { items: response.hosts, page: response.page };
}

export async function createAdminClientHost(
  realmSlug: string,
  clientId: string,
  host: string
): Promise<AdminClientHostCreateResponse> {
  const realm = encodeURIComponent(realmSlug);
  const client = encodeURIComponent(clientId);
  return adminJson<AdminClientHostCreateResponse>(
    `/api/v1/admin/realms/${realm}/clients/${client}/hosts`,
    { method: 'POST', body: JSON.stringify({ host }) }
  );
}

export async function deleteAdminClientHost(
  realmSlug: string,
  clientId: string,
  host: string
): Promise<AdminClientHostDeleteResponse> {
  const realm = encodeURIComponent(realmSlug);
  const client = encodeURIComponent(clientId);
  const encoded = encodeURIComponent(host);
  return adminJson<AdminClientHostDeleteResponse>(
    `/api/v1/admin/realms/${realm}/clients/${client}/hosts/${encoded}`,
    { method: 'DELETE' }
  );
}

export async function loadAdminRealmEmailDomains(
  realmSlug: string
): Promise<AdminRealmEmailDomain[]> {
  const realm = encodeURIComponent(realmSlug);
  const response = await adminJson<AdminRealmEmailDomainListResponse>(
    `/api/v1/admin/realms/${realm}/email-domains?limit=100&offset=0`
  );
  return response.email_domains;
}

export async function loadAdminRealmEmailDomainsPage(
  realmSlug: string,
  query: AdminPageQuery = {}
): Promise<AdminPageResult<AdminRealmEmailDomain>> {
  const realm = encodeURIComponent(realmSlug);
  const response = await adminJson<AdminRealmEmailDomainListResponse>(
    `/api/v1/admin/realms/${realm}/email-domains${pageParams(query)}`
  );
  return { items: response.email_domains, page: response.page };
}

export async function createAdminRealmEmailDomain(
  realmSlug: string,
  domain: string
): Promise<AdminRealmEmailDomainCreateResponse> {
  const realm = encodeURIComponent(realmSlug);
  return adminJson<AdminRealmEmailDomainCreateResponse>(
    `/api/v1/admin/realms/${realm}/email-domains`,
    { method: 'POST', body: JSON.stringify({ domain }) }
  );
}

export async function verifyAdminRealmEmailDomain(
  realmSlug: string,
  domain: string
): Promise<AdminRealmEmailDomainVerifyResponse> {
  const realm = encodeURIComponent(realmSlug);
  const encoded = encodeURIComponent(domain);
  return adminJson<AdminRealmEmailDomainVerifyResponse>(
    `/api/v1/admin/realms/${realm}/email-domains/${encoded}`,
    { method: 'PATCH', body: JSON.stringify({ verified: true }) }
  );
}

export async function deleteAdminRealmEmailDomain(
  realmSlug: string,
  domain: string
): Promise<AdminRealmEmailDomainDeleteResponse> {
  const realm = encodeURIComponent(realmSlug);
  const encoded = encodeURIComponent(domain);
  return adminJson<AdminRealmEmailDomainDeleteResponse>(
    `/api/v1/admin/realms/${realm}/email-domains/${encoded}`,
    { method: 'DELETE' }
  );
}

export async function loadAdminRealmProviders(
  realmSlug: string
): Promise<AdminIdentityProvider[]> {
  const realm = encodeURIComponent(realmSlug);
  const response = await adminJson<AdminIdentityProviderListResponse>(
    `/api/v1/admin/realms/${realm}/providers?limit=100&offset=0`
  );
  return response.providers;
}

export async function loadAdminRealmProvidersPage(
  realmSlug: string,
  query: AdminPageQuery = {}
): Promise<AdminPageResult<AdminIdentityProvider>> {
  const realm = encodeURIComponent(realmSlug);
  const response = await adminJson<AdminIdentityProviderListResponse>(
    `/api/v1/admin/realms/${realm}/providers${pageParams(query)}`
  );
  return { items: response.providers, page: response.page };
}

export async function loadAdminRealmProvider(
  realmSlug: string,
  slug: string
): Promise<AdminIdentityProvider> {
  const realm = encodeURIComponent(realmSlug);
  const provider = encodeURIComponent(slug);
  const response = await adminJson<AdminIdentityProviderResponse>(
    `/api/v1/admin/realms/${realm}/providers/${provider}`
  );
  return response.provider;
}

export async function createAdminRealmProvider(
  realmSlug: string,
  input: AdminIdentityProviderCreateInput
): Promise<AdminIdentityProviderResponse> {
  const realm = encodeURIComponent(realmSlug);
  return adminJson<AdminIdentityProviderResponse>(
    `/api/v1/admin/realms/${realm}/providers`,
    { method: 'POST', body: JSON.stringify(input) }
  );
}

export async function updateAdminRealmProvider(
  realmSlug: string,
  slug: string,
  patch: AdminIdentityProviderPatchInput
): Promise<AdminIdentityProviderResponse> {
  const realm = encodeURIComponent(realmSlug);
  const provider = encodeURIComponent(slug);
  return adminJson<AdminIdentityProviderResponse>(
    `/api/v1/admin/realms/${realm}/providers/${provider}`,
    { method: 'PATCH', body: JSON.stringify(patch) }
  );
}

export async function deleteAdminRealmProvider(
  realmSlug: string,
  slug: string
): Promise<AdminIdentityProviderDeleteResponse> {
  const realm = encodeURIComponent(realmSlug);
  const provider = encodeURIComponent(slug);
  return adminJson<AdminIdentityProviderDeleteResponse>(
    `/api/v1/admin/realms/${realm}/providers/${provider}`,
    { method: 'DELETE' }
  );
}

export async function connectAdminProviderDomain(
  realmSlug: string,
  slug: string,
  domain: string
): Promise<AdminProviderDomainConnectResponse> {
  const realm = encodeURIComponent(realmSlug);
  const provider = encodeURIComponent(slug);
  return adminJson<AdminProviderDomainConnectResponse>(
    `/api/v1/admin/realms/${realm}/providers/${provider}/domains`,
    { method: 'POST', body: JSON.stringify({ domain }) }
  );
}

export async function disconnectAdminProviderDomain(
  realmSlug: string,
  slug: string,
  domain: string
): Promise<AdminProviderDomainDisconnectResponse> {
  const realm = encodeURIComponent(realmSlug);
  const provider = encodeURIComponent(slug);
  const encoded = encodeURIComponent(domain);
  return adminJson<AdminProviderDomainDisconnectResponse>(
    `/api/v1/admin/realms/${realm}/providers/${provider}/domains/${encoded}`,
    { method: 'DELETE' }
  );
}

export async function loadAdminSessions(realmSlug: string): Promise<AdminSession[]> {
  const realm = encodeURIComponent(realmSlug);
  const response = await adminJson<AdminSessionListResponse>(
    `/api/v1/admin/realms/${realm}/sessions?limit=100&offset=0`
  );
  return response.sessions;
}

export async function loadAdminSessionsPage(
  realmSlug: string,
  query: AdminPageQuery = {}
): Promise<AdminPageResult<AdminSession>> {
  const realm = encodeURIComponent(realmSlug);
  const response = await adminJson<AdminSessionListResponse>(
    `/api/v1/admin/realms/${realm}/sessions${pageParams(query)}`
  );
  return { items: response.sessions, page: response.page };
}

export async function revokeAdminSessionRealm(realmSlug: string, publicId: string) {
  const realm = encodeURIComponent(realmSlug);
  const session = encodeURIComponent(publicId);
  await adminJson(`/api/v1/admin/realms/${realm}/sessions/${session}/realm`, {
    method: 'DELETE',
  });
}

export async function terminateAdminSession(realmSlug: string, publicId: string) {
  const realm = encodeURIComponent(realmSlug);
  const session = encodeURIComponent(publicId);
  await adminJson(`/api/v1/admin/realms/${realm}/sessions/${session}`, {
    method: 'DELETE',
  });
}

export async function loadAdminRoles(realmSlug: string): Promise<AdminRole[]> {
  const realm = encodeURIComponent(realmSlug);
  const response = await adminJson<{ roles: AdminRole[] }>(
    `/api/v1/admin/realms/${realm}/roles`
  );
  return response.roles;
}

export async function loadAdminClients(realmSlug: string): Promise<AdminClient[]> {
  const realm = encodeURIComponent(realmSlug);
  const response = await adminJson<AdminClientListResponse>(
    `/api/v1/admin/realms/${realm}/clients?limit=100&offset=0`
  );
  return response.clients;
}

export async function loadAdminClientsPage(
  realmSlug: string,
  query: AdminPageQuery = {}
): Promise<AdminPageResult<AdminClient>> {
  const realm = encodeURIComponent(realmSlug);
  const response = await adminJson<AdminClientListResponse>(
    `/api/v1/admin/realms/${realm}/clients${pageParams(query)}`
  );
  return { items: response.clients, page: response.page };
}

export async function createAdminClient(
  realmSlug: string,
  input: AdminClientCreateInput
): Promise<AdminClientResponse> {
  const realm = encodeURIComponent(realmSlug);
  return adminJson<AdminClientResponse>(`/api/v1/admin/realms/${realm}/clients`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateAdminClient(
  realmSlug: string,
  clientId: string,
  input: AdminClientInput
): Promise<AdminClientResponse> {
  const realm = encodeURIComponent(realmSlug);
  const client = encodeURIComponent(clientId);
  return adminJson<AdminClientResponse>(
    `/api/v1/admin/realms/${realm}/clients/${client}`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    }
  );
}

export async function deleteAdminClient(realmSlug: string, clientId: string) {
  const realm = encodeURIComponent(realmSlug);
  const client = encodeURIComponent(clientId);
  return adminJson(`/api/v1/admin/realms/${realm}/clients/${client}`, {
    method: 'DELETE',
  });
}

export async function rotateAdminClientSecret(
  realmSlug: string,
  clientId: string
): Promise<AdminClientSecretResponse> {
  const realm = encodeURIComponent(realmSlug);
  const client = encodeURIComponent(clientId);
  return adminJson<AdminClientSecretResponse>(
    `/api/v1/admin/realms/${realm}/clients/${client}/secret`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    }
  );
}

export async function loadAdminUsers(realmSlug: string): Promise<AdminRealmUser[]> {
  const realm = encodeURIComponent(realmSlug);
  const response = await adminJson<AdminRealmUserListResponse>(
    `/api/v1/admin/realms/${realm}/users?limit=100&offset=0`
  );
  return response.users;
}

export async function loadAdminUsersPage(
  realmSlug: string,
  query: AdminPageQuery = {}
): Promise<AdminPageResult<AdminRealmUser>> {
  const realm = encodeURIComponent(realmSlug);
  const response = await adminJson<AdminRealmUserListResponse>(
    `/api/v1/admin/realms/${realm}/users${pageParams(query)}`
  );
  return { items: response.users, page: response.page };
}

export async function loadAdminGlobalUsers(): Promise<AdminGlobalUser[]> {
  const response = await adminJson<AdminGlobalUserListResponse>('/api/v1/admin/users?limit=100&offset=0');
  return response.users;
}

export async function loadAdminGlobalUsersPage(
  query: AdminPageQuery = {}
): Promise<AdminPageResult<AdminGlobalUser>> {
  const response = await adminJson<AdminGlobalUserListResponse>(`/api/v1/admin/users${pageParams(query)}`);
  return { items: response.users, page: response.page };
}

export async function loadAdminGlobalUser(userId: string): Promise<AdminGlobalUserDetail> {
  const user = encodeURIComponent(userId);
  return adminJson<AdminGlobalUserDetail>(`/api/v1/admin/users/${user}`);
}

export async function loadAdminUserDetail(
  realmSlug: string,
  userId: string
): Promise<AdminUserDetail> {
  const realm = encodeURIComponent(realmSlug);
  const user = encodeURIComponent(userId);
  return adminJson<AdminUserDetail>(`/api/v1/admin/realms/${realm}/users/${user}`);
}

export async function revokeAdminUserConsent(
  realmSlug: string,
  userId: string,
  clientId: string
) {
  const realm = encodeURIComponent(realmSlug);
  const user = encodeURIComponent(userId);
  const client = encodeURIComponent(clientId);
  return adminJson(`/api/v1/admin/realms/${realm}/users/${user}/consents/${client}`, {
    method: 'DELETE',
  });
}

export async function createAdminUserBan(
  realmSlug: string,
  userId: string,
  clientId: string
): Promise<{ ok: boolean; ban: AdminUserBan }> {
  const realm = encodeURIComponent(realmSlug);
  const user = encodeURIComponent(userId);
  return adminJson<{ ok: boolean; ban: AdminUserBan }>(
    `/api/v1/admin/realms/${realm}/users/${user}/bans`,
    {
      method: 'POST',
      body: JSON.stringify({ client_id: clientId }),
    }
  );
}

export async function deleteAdminUserBan(
  realmSlug: string,
  userId: string,
  clientId: string
) {
  const realm = encodeURIComponent(realmSlug);
  const user = encodeURIComponent(userId);
  const client = encodeURIComponent(clientId);
  return adminJson(`/api/v1/admin/realms/${realm}/users/${user}/bans/${client}`, {
    method: 'DELETE',
  });
}

export async function lookupAdminRealmUser(
  realmSlug: string,
  identifier: string
): Promise<AdminUserLookup> {
  const realm = encodeURIComponent(realmSlug);
  const query = new URLSearchParams({ identifier });
  const response = await adminJson<{ user: AdminUserLookup }>(
    `/api/v1/admin/realms/${realm}/user-lookup?${query}`
  );
  return response.user;
}

export async function addAdminRealmMember(
  realmSlug: string,
  userId: string
): Promise<AdminUserMutationResponse> {
  const realm = encodeURIComponent(realmSlug);
  return adminJson<AdminUserMutationResponse>(`/api/v1/admin/realms/${realm}/users`, {
    method: 'POST',
    body: JSON.stringify({ user_id: userId }),
  });
}

export async function updateAdminRealmMembership(
  realmSlug: string,
  userId: string,
  status: 'active' | 'suspended'
): Promise<AdminUserMembershipUpdateResponse> {
  const realm = encodeURIComponent(realmSlug);
  const user = encodeURIComponent(userId);
  return adminJson<AdminUserMembershipUpdateResponse>(
    `/api/v1/admin/realms/${realm}/users/${user}/membership`,
    {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }
  );
}

export async function updateAdminRealmUserRoles(
  realmSlug: string,
  userId: string,
  roles: string[]
): Promise<AdminUserMutationResponse> {
  const realm = encodeURIComponent(realmSlug);
  const user = encodeURIComponent(userId);
  return adminJson<AdminUserMutationResponse>(
    `/api/v1/admin/realms/${realm}/users/${user}/roles`,
    {
      method: 'PUT',
      body: JSON.stringify({ roles }),
    }
  );
}

export async function loadAdminRealmSettings(
  realmSlug: string
): Promise<AdminRealmSettings> {
  const realm = encodeURIComponent(realmSlug);
  const response = await adminJson<{ settings: AdminRealmSettings }>(
    `/api/v1/admin/realms/${realm}/settings`
  );
  return response.settings;
}

export async function updateAdminRealmSettings(
  realmSlug: string,
  input: AdminRealmSettingsInput
): Promise<AdminRealmSettings> {
  const realm = encodeURIComponent(realmSlug);
  const response = await adminJson<{ ok: boolean; settings: AdminRealmSettings }>(
    `/api/v1/admin/realms/${realm}/settings`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    }
  );
  return response.settings;
}

export async function loadAdminSystemSettings(): Promise<AdminSystemSettings> {
  const response = await adminJson<{ settings: AdminSystemSettings }>(
    '/api/v1/admin/system/settings'
  );
  return response.settings;
}

export async function updateAdminSystemSettings(
  input: AdminSystemSettingsInput
): Promise<AdminSystemSettings> {
  const response = await adminJson<{ ok: boolean; settings: AdminSystemSettings }>(
    '/api/v1/admin/system/settings',
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    }
  );
  return response.settings;
}
