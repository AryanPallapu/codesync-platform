'use client';

import { presenceColor, ROLES, type Member, type Role, type User } from '@codesync/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api';
import { queries } from '@/lib/queries';
import { Avatar, Dialog, Problem } from './ui';

const ROLE_NAMES: Record<Role, string> = { owner: 'Owner', editor: 'Can edit', viewer: 'Can view' };

export function ShareDialog({
  projectId,
  user,
  isOwner,
  onClose,
}: {
  projectId: string;
  user: User;
  isOwner: boolean;
  onClose: () => void;
}) {
  const members = useQuery(queries.members(projectId));
  const change = useMutation({
    mutationFn: ({ member, role }: { member: Member; role: Role | null }) => {
      const url = `/projects/${projectId}/members/${member.userId}`;
      return role ? api('PATCH', url, { role }) : api('DELETE', url);
    },
  });
  return (
    <Dialog title="Share project" onClose={onClose}>
      {isOwner && <InviteLink projectId={projectId} />}
      <h3 className="mb-2 font-semibold">People with access</h3>
      <Problem error={change.error ?? members.error} />
      <ul className="divide-y divide-line">
        {members.data?.map((member) => (
          <li key={member.userId} className="flex min-h-12 items-center gap-3">
            <Avatar name={member.name} color={presenceColor(member.userId)} />
            <span className="min-w-0 flex-1 truncate">
              {member.name}
              {member.userId === user.id && <span className="text-muted"> (you)</span>}
            </span>
            {isOwner ? (
              <select
                aria-label={`Access for ${member.name}`}
                className="rounded border border-line bg-page px-2 py-1"
                value={member.role}
                disabled={change.isPending}
                onChange={({ target }) =>
                  change.mutate({
                    member,
                    role: target.value === 'remove' ? null : (target.value as Role),
                  })
                }
              >
                {[...ROLES].reverse().map((role) => (
                  <option key={role} value={role}>
                    {ROLE_NAMES[role]}
                  </option>
                ))}
                <option value="remove">Remove access</option>
              </select>
            ) : (
              <span className="text-muted">{ROLE_NAMES[member.role]}</span>
            )}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

function InviteLink({ projectId }: { projectId: string }) {
  const [role, setRole] = useState<Role>('editor');
  const [copied, setCopied] = useState(false);
  const create = useMutation({
    mutationFn: async () => {
      const url = `/projects/${projectId}/invites`;
      const { token } = await api<{ token: string }>('POST', url, { role });
      return `${window.location.origin}/invite#${token}`;
    },
  });
  return (
    <div className="mb-6 space-y-3 border-b border-line pb-6">
      <div className="flex items-center gap-3">
        <label className="flex flex-1 items-center gap-2">
          Anyone with the link
          <select
            className="min-h-9 rounded border border-line bg-page px-2"
            value={role}
            onChange={(e) => {
              setRole(e.target.value as Role);
              create.reset();
            }}
          >
            <option value="editor">can edit</option>
            <option value="viewer">can view</option>
          </select>
        </label>
        <button
          className="button button-primary"
          disabled={create.isPending}
          onClick={() => {
            setCopied(false);
            create.mutate();
          }}
        >
          Create link
        </button>
      </div>
      <Problem error={create.error} />
      {create.data && (
        <>
          <div className="flex gap-2">
            <input
              readOnly
              aria-label="Invitation link"
              className="field font-mono text-sm"
              value={create.data}
              onFocus={(e) => e.target.select()}
            />
            <button
              className="button min-h-10"
              onClick={() =>
                // If copying is blocked, the link is still there to select.
                void navigator.clipboard.writeText(create.data).then(
                  () => setCopied(true),
                  () => setCopied(false),
                )
              }
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p className="text-sm text-muted">Works for 7 days. People need an account to join.</p>
        </>
      )}
    </div>
  );
}
