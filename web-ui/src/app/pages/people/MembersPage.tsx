// /workspace/people: who is in the workspace. Everyone sees the members; admins also invite people
// (the gateway emails the link, and it is also shown once to copy, for when the email did not go out),
// resend or revoke invitations, change roles and remove members. Each member links to their effective
// permissions.
import React, { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { UserPlus } from 'lucide-react';
import PageHead from '../../shell/PageHead';
import CopyField from '../../ui/CopyField';
import { LoadError, Panel, Select } from '../../ui/kit';
import { button, cellSub, cellTitle, fieldControl, table, tableScroll, td, th } from '../../ui/styles';
import { useToast } from '../../ui/toastContext';
import { useReloadableResource } from '../../data/useReloadableResource';
import {
  ROLE_LABELS,
  changeMemberRole,
  createInvite,
  fetchInvites,
  fetchMembers,
  removeMember,
  resendInvite,
  revokeInvite,
  type Invite,
  type IssuedInvite,
  type Role,
} from '../../data/people';

const ROLES: Role[] = ['VIEWER', 'REVIEWER', 'ADMIN'];

const STATUS_LABELS: Record<Invite['status'], string> = {
  pending: 'Pending',
  accepted: 'Accepted',
  revoked: 'Revoked',
  expired: 'Expired',
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong. Try again.');

const InviteForm: React.FC<{ onIssued: (issued: IssuedInvite) => void }> = ({ onIssued }) => {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('VIEWER');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onIssued(await createInvite(email.trim(), role));
      setEmail('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      className="flex flex-wrap items-end gap-3 px-5 py-4 max-md:px-4"
      aria-label="Invite someone"
    >
      <label className="flex min-w-0 flex-1 basis-64 flex-col gap-1 text-sm text-gp-fg-2">
        Email
        <input
          type="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          className={fieldControl}
          placeholder="priya@acme.com"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm text-gp-fg-2">
        Role
        <Select value={role} onChange={(event) => setRole(event.target.value as Role)} aria-label="Role">
          {ROLES.map((value) => (
            <option key={value} value={value}>
              {ROLE_LABELS[value]}
            </option>
          ))}
        </Select>
      </label>
      <button type="submit" className={button('primary')} disabled={busy}>
        <UserPlus aria-hidden="true" className="h-4 w-4" /> Invite
      </button>
      {error ? (
        <p role="alert" className="basis-full text-sm text-gp-block">
          {error}
        </p>
      ) : null}
    </form>
  );
};

const MembersPage: React.FC = () => {
  const toast = useToast();
  const [members, reloadMembers] = useReloadableResource(fetchMembers);
  const canManage = members.status === 'ready' && members.data.canManage;
  const loadInvites = useCallback(async () => (canManage ? fetchInvites() : []), [canManage]);
  const [invites, reloadInvites] = useReloadableResource<Invite[]>(loadInvites);
  const [issued, setIssued] = useState<IssuedInvite | null>(null);

  const act = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work();
      toast(done);
      await Promise.all([reloadMembers(), reloadInvites()]);
    } catch (e) {
      toast(errorText(e), { tone: 'error' });
    }
  };

  const onIssued = (next: IssuedInvite) => {
    setIssued(next);
    void reloadInvites();
  };

  return (
    <>
      <PageHead title="People" lede="Who is in this workspace, and what each person's agents may do." />

      {canManage ? (
        <Panel title="Invite someone" headingId="invite-heading">
          <InviteForm onIssued={onIssued} />
          {issued ? (
            <div className="border-t border-gp-line px-5 py-4 max-md:px-4">
              {issued.emailSent ? (
                <p role="status" className="mb-2 text-sm text-gp-fg-2">
                  <span className="font-medium text-gp-fg-1">Invitation emailed to {issued.invite.email}.</span> You can
                  also send them this link yourself. It works once and only for that address, and it is shown only now.
                </p>
              ) : (
                <p className="mb-2 text-sm text-gp-fg-2">
                  The invitation was not emailed. Send this link to {issued.invite.email}. It works once and only for
                  that address, and it is shown only now.
                </p>
              )}
              <CopyField value={issued.link} label={`Copy the invitation link for ${issued.invite.email}`} />
            </div>
          ) : null}
        </Panel>
      ) : null}

      <Panel title="Members" headingId="members-heading">
        {members.status === 'error' ? (
          <LoadError what="the members" error={members.error} onRetry={() => void reloadMembers()} />
        ) : members.status === 'loading' ? (
          <p className="px-5 py-4 text-sm text-gp-fg-2">Loading…</p>
        ) : (
          <div className={tableScroll}>
            <table className={table}>
              <thead>
                <tr>
                  <th className={th}>Person</th>
                  <th className={th}>Role</th>
                  <th className={th}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {members.data.members.map((member) => {
                  const isYou = member.userId === members.data.you;
                  return (
                    <tr key={member.userId}>
                      <td className={td}>
                        <span className={cellTitle}>
                          {member.name || member.email}
                          {isYou ? ' (you)' : ''}
                        </span>
                        <span className={cellSub}>{member.email}</span>
                      </td>
                      <td className={td}>
                        {canManage ? (
                          <Select
                            aria-label={`Role of ${member.email}`}
                            value={member.role}
                            onChange={(event) =>
                              void act(
                                () => changeMemberRole(member.userId, event.target.value as Role),
                                `${member.email} is now ${ROLE_LABELS[event.target.value as Role]}.`,
                              )
                            }
                          >
                            {ROLES.map((value) => (
                              <option key={value} value={value}>
                                {ROLE_LABELS[value]}
                              </option>
                            ))}
                          </Select>
                        ) : (
                          ROLE_LABELS[member.role]
                        )}
                      </td>
                      <td className={`${td} text-right`}>
                        <span className="inline-flex flex-wrap justify-end gap-2">
                          {canManage || isYou ? (
                            <Link
                              to={isYou ? '/my-permissions' : `/workspace/people/${member.userId}`}
                              className={button('default', 'sm')}
                            >
                              Permissions
                            </Link>
                          ) : null}
                          {canManage && !isYou ? (
                            <button
                              type="button"
                              className={button('danger', 'sm')}
                              onClick={() => {
                                if (
                                  window.confirm(
                                    `Remove ${member.email}? Their agents lose access now and their waiting requests are denied.`,
                                  )
                                ) {
                                  void act(() => removeMember(member.userId), `${member.email} was removed.`);
                                }
                              }}
                            >
                              Remove
                            </button>
                          ) : null}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {canManage && invites.status === 'ready' && invites.data.length > 0 ? (
        <Panel title="Invitations" headingId="invites-heading">
          <div className={tableScroll}>
            <table className={table}>
              <thead>
                <tr>
                  <th className={th}>Email</th>
                  <th className={th}>Role</th>
                  <th className={th}>Status</th>
                  <th className={th}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {invites.data.map((invite) => (
                  <tr key={invite.id}>
                    <td className={td}>{invite.email}</td>
                    <td className={td}>{ROLE_LABELS[invite.role]}</td>
                    <td className={td}>
                      {STATUS_LABELS[invite.status]}
                      {invite.status === 'pending' ? (
                        <span className={cellSub}>until {new Date(invite.expiresAt).toLocaleDateString()}</span>
                      ) : null}
                    </td>
                    <td className={`${td} text-right`}>
                      {invite.status === 'pending' || invite.status === 'expired' ? (
                        <span className="inline-flex gap-2">
                          <button
                            type="button"
                            className={button('default', 'sm')}
                            onClick={async () => {
                              try {
                                onIssued(await resendInvite(invite.id));
                              } catch (e) {
                                toast(errorText(e), { tone: 'error' });
                              }
                            }}
                          >
                            Resend
                          </button>
                          <button
                            type="button"
                            className={button('ghost', 'sm')}
                            onClick={() =>
                              void act(() => revokeInvite(invite.id), `The invitation for ${invite.email} was revoked.`)
                            }
                          >
                            Revoke
                          </button>
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : null}
    </>
  );
};

export default MembersPage;
