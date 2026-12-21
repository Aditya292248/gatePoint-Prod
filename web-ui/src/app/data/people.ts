// The workspace's people: members, invitations, and one person's permissions layer by layer
// (/v1/dashboard/members, /v1/dashboard/invites, /v1/dashboard/people/:userId/...).
import { isVerificationSent, type VerificationSent } from '../../services/authApi';
import { gatewayRequest } from './api';

export type Role = 'ADMIN' | 'REVIEWER' | 'VIEWER';
export type Effect = 'ALLOW' | 'ASK' | 'BLOCK';
/** Which layer a decision came from. */
export type Layer = 'default' | 'person' | 'agent' | 'self';

export const EFFECTS = ['ALLOW', 'ASK', 'BLOCK'] as const;
const RANK: Record<Effect, number> = { ALLOW: 0, ASK: 1, BLOCK: 2 };
export const stricterOf = (a: Effect, b: Effect): Effect => (RANK[a] >= RANK[b] ? a : b);

export const ROLE_LABELS: Record<Role, string> = { ADMIN: 'Admin', REVIEWER: 'Reviewer', VIEWER: 'Viewer' };
export const EFFECT_LABELS: Record<Effect, string> = { ALLOW: 'Allow', ASK: 'Ask', BLOCK: 'Block' };
export const LAYER_LABELS: Record<Layer, string> = {
  default: 'Workspace default',
  person: 'Set for this person',
  agent: 'Set for this agent',
  self: 'Their own setting',
};

export interface Member {
  userId: string;
  email: string;
  name: string | null;
  role: Role;
  joinedAt: string;
}

export interface MembersList {
  canManage: boolean;
  you: string | null;
  members: Member[];
}

export interface Invite {
  id: string;
  email: string;
  role: Role;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  sentAt: string;
  expiresAt: string;
}

/** An invitation as just created or resent: its link is shown once. */
export interface IssuedInvite {
  invite: Invite;
  link: string;
  /** Whether the gateway emailed the link; when not, the admin sends it themselves. */
  emailSent: boolean;
}

interface MemberJson {
  user_id: string;
  email: string;
  name: string | null;
  role: Role;
  joined_at: string;
}

interface InviteJson {
  id: string;
  email: string;
  role: Role;
  status: Invite['status'];
  sent_at: string;
  expires_at: string;
}

const toInvite = (row: InviteJson): Invite => ({
  id: row.id,
  email: row.email,
  role: row.role,
  status: row.status,
  sentAt: row.sent_at,
  expiresAt: row.expires_at,
});

export async function fetchMembers(): Promise<MembersList> {
  const body = await gatewayRequest<{ can_manage: boolean; you: string | null; members: MemberJson[] }>(
    '/v1/dashboard/members',
  );
  return {
    canManage: body.can_manage,
    you: body.you,
    members: body.members.map((row) => ({
      userId: row.user_id,
      email: row.email,
      name: row.name,
      role: row.role,
      joinedAt: row.joined_at,
    })),
  };
}

export async function changeMemberRole(userId: string, role: Role): Promise<void> {
  await gatewayRequest(`/v1/dashboard/members/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ role }),
  });
}

export async function removeMember(userId: string): Promise<void> {
  await gatewayRequest(`/v1/dashboard/members/${encodeURIComponent(userId)}`, { method: 'DELETE' });
}

interface IssuedJson {
  invite: InviteJson;
  link: string;
  email_sent: boolean;
}

const toIssued = (body: IssuedJson): IssuedInvite => ({
  invite: toInvite(body.invite),
  link: body.link,
  emailSent: body.email_sent,
});

export async function fetchInvites(): Promise<Invite[]> {
  const body = await gatewayRequest<{ invites: InviteJson[] }>('/v1/dashboard/invites');
  return body.invites.map(toInvite);
}

export async function createInvite(email: string, role: Role): Promise<IssuedInvite> {
  const body = await gatewayRequest<IssuedJson>('/v1/dashboard/invites', {
    method: 'POST',
    body: JSON.stringify({ email, role }),
  });
  return toIssued(body);
}

export async function resendInvite(id: string): Promise<IssuedInvite> {
  const body = await gatewayRequest<IssuedJson>(`/v1/dashboard/invites/${encodeURIComponent(id)}/resend`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return toIssued(body);
}

export async function revokeInvite(id: string): Promise<void> {
  await gatewayRequest(`/v1/dashboard/invites/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export interface Condition {
  field: string;
  operator: string;
  value?: unknown;
  effect: Effect;
}

export interface LayerEffect {
  effect: Effect;
  layer: Layer | null;
}

export interface ActionPermission {
  actionId: string;
  /** The workspace default alone. */
  workspace: LayerEffect;
  /** The admin's level for this person: the most their own setting may allow. */
  admin: LayerEffect;
  person: { effect: Effect; conditions: Condition[] } | null;
  self: { effect: Effect; conditions: Condition[] } | null;
  /** What the person may pick for themselves: the admin's level or stricter. */
  selfOptions: Effect[];
  /** The decision, both layers combined (the stricter wins). */
  effective: LayerEffect;
  /** Agents of theirs where an agent row makes the decision differ. */
  agents: Array<{ agentId: string } & LayerEffect>;
}

export interface PersonPermissions {
  person: { userId: string; email: string; name: string | null; role: Role };
  canEditAdmin: boolean;
  canEditSelf: boolean;
  agents: Array<{ id: string; name: string | null }>;
  actions: ActionPermission[];
}

interface ActionJson {
  action_id: string;
  workspace: LayerEffect;
  admin: LayerEffect;
  person: ActionPermission['person'];
  self: ActionPermission['self'];
  self_options: Effect[];
  effective: LayerEffect;
  agents: Array<{ agent_id: string } & LayerEffect>;
}

const layerOf = (value: LayerEffect): LayerEffect => ({ effect: value.effect, layer: value.layer });

export async function fetchPersonPermissions(userId: string): Promise<PersonPermissions> {
  const body = await gatewayRequest<{
    person: { user_id: string; email: string; name: string | null; role: Role };
    can_edit_admin: boolean;
    can_edit_self: boolean;
    agents: Array<{ id: string; name: string | null }>;
    actions: ActionJson[];
  }>(`/v1/dashboard/people/${encodeURIComponent(userId)}/permissions`);
  return {
    person: { userId: body.person.user_id, email: body.person.email, name: body.person.name, role: body.person.role },
    canEditAdmin: body.can_edit_admin,
    canEditSelf: body.can_edit_self,
    agents: body.agents,
    actions: body.actions.map((row) => ({
      actionId: row.action_id,
      workspace: layerOf(row.workspace),
      admin: layerOf(row.admin),
      person: row.person,
      self: row.self,
      selfOptions: row.self_options,
      effective: layerOf(row.effective),
      agents: row.agents.map((agent) => ({ agentId: agent.agent_id, ...layerOf(agent) })),
    })),
  };
}

type Layered = 'rules' | 'self-rules';

const ruleUrl = (userId: string, kind: Layered, actionId: string) =>
  `/v1/dashboard/people/${encodeURIComponent(userId)}/${kind}/${encodeURIComponent(actionId)}`;

/** An admin's setting for this person on all of their agents. */
export async function savePersonRule(userId: string, actionId: string, effect: Effect): Promise<void> {
  await gatewayRequest(ruleUrl(userId, 'rules', actionId), { method: 'PUT', body: JSON.stringify({ effect }) });
}

export async function clearPersonRule(userId: string, actionId: string): Promise<void> {
  await gatewayRequest(ruleUrl(userId, 'rules', actionId), { method: 'DELETE' });
}

/** The person's own, stricter setting. The gateway refuses one looser than the admin's level (400). */
export async function saveSelfRule(
  userId: string,
  actionId: string,
  effect: Effect,
  conditions: Condition[] = [],
): Promise<void> {
  await gatewayRequest(ruleUrl(userId, 'self-rules', actionId), {
    method: 'PUT',
    body: JSON.stringify({ effect, conditions }),
  });
}

export async function clearSelfRule(userId: string, actionId: string): Promise<void> {
  await gatewayRequest(ruleUrl(userId, 'self-rules', actionId), { method: 'DELETE' });
}

export interface InviteLookup {
  tenantName: string;
  email: string;
  role: Role;
  expiresAt: string;
}

export async function lookupInvite(secret: string): Promise<InviteLookup> {
  const body = await gatewayRequest<{ tenant_name: string; email: string; role: Role; expires_at: string }>(
    '/v1/portal/invites/lookup',
    { method: 'POST', body: JSON.stringify({ invite: secret }) },
  );
  return { tenantName: body.tenant_name, email: body.email, role: body.role, expiresAt: body.expires_at };
}

export interface JoinedWorkspace {
  tenantId: string;
  tenantName: string;
  email: string;
}

interface JoinedJson {
  tenant_id: string;
  tenant_name: string;
  email: string;
}

const toJoined = (body: JoinedJson): JoinedWorkspace => ({
  tenantId: body.tenant_id,
  tenantName: body.tenant_name,
  email: body.email,
});

export async function acceptInvite(secret: string): Promise<JoinedWorkspace> {
  const body = await gatewayRequest<JoinedJson>('/v1/portal/invites/accept', {
    method: 'POST',
    body: JSON.stringify({ invite: secret }),
  });
  return toJoined(body);
}

export async function signUpWithInvite(input: {
  secret: string;
  email: string;
  password: string;
  name?: string;
  /** The operator's sign-up invitation, on a gateway with an allow-list. */
  signupInvitation?: string;
}): Promise<JoinedWorkspace | VerificationSent> {
  const body = await gatewayRequest<JoinedJson | VerificationSent>('/v1/portal/signup', {
    method: 'POST',
    body: JSON.stringify({
      email: input.email,
      password: input.password,
      name: input.name || undefined,
      workspace_invite: input.secret,
      invitation: input.signupInvitation,
    }),
  });
  // A gateway that sends email signs the new account in only once its address is confirmed.
  return isVerificationSent(body) ? body : toJoined(body);
}

/** The workspace invitation in a location hash such as "#workspace_invite=gpwi_...&email=...". */
export function workspaceInviteFromHash(hash: string): { secret: string; email?: string } | undefined {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const secret = params.get('workspace_invite')?.trim();
  if (!secret) return undefined;
  const email = params.get('email')?.trim();
  return email ? { secret, email } : { secret };
}

/** The permission options for a person's own setting under the admin's level. */
export function selfChoices(limit: Effect): Array<{ effect: Effect; disabled: boolean; hint?: string }> {
  return EFFECTS.map((effect) =>
    RANK[effect] < RANK[limit]
      ? {
          effect,
          disabled: true,
          hint: limit === 'BLOCK' ? 'Your admin blocks this' : `Your admin allows up to ${EFFECT_LABELS[limit]}`,
        }
      : { effect, disabled: false },
  );
}
