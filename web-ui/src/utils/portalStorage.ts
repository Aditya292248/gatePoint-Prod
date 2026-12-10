// localStorage keys for the signed-in user's display details. Never credentials: the session is an
// HttpOnly cookie.
export const PORTAL_STORAGE_KEYS = {
  tenantId: 'gatepoint.portalTenantId',
  tenantName: 'gatepoint.portalTenantName',
  email: 'gatepoint.portalEmail',
  userName: 'gatepoint.portalUserName',
} as const;
