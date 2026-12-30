import { RoomClient, type ConnectionStatus } from '@codesync/client';
import {
  CloseCode,
  presenceColor,
  type Presence,
  type RoomEvent,
  type Run,
  type User,
} from '@codesync/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import * as Y from 'yjs';
import { keys } from './queries';
import { roomUrl } from './api';
import { mergeRun } from './runs';

export interface Room {
  doc: Y.Doc;
  client: RoomClient;
  status: ConnectionStatus;
  closedBecause: string | null;
  /** One entry per open tab, this one first. */
  people: (Presence & { clientId: number })[];
  openFile: (fileId: string | null) => void;
}

const CLOSED: Record<number, string> = {
  [CloseCode.Unauthorized]: 'You were signed out. Sign in again to continue.',
  [CloseCode.Forbidden]: 'You no longer have access to this project.',
  [CloseCode.TooLarge]: 'This project has reached its size limit, so edits are not being saved.',
};

/** Join a project's room for as long as the component is mounted. */
export function useRoom(projectId: string, user: User): Room | null {
  const queries = useQueryClient();
  const [room, setRoom] = useState<Pick<Room, 'doc' | 'client'> | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [closedBecause, setClosedBecause] = useState<string | null>(null);
  const [people, setPeople] = useState<Room['people']>([]);
  const { id, name } = user;

  useEffect(() => {
    const onEvent = (event: RoomEvent) => {
      if (event.type === 'run') {
        queries.setQueryData<Run[]>(keys.runs(projectId), (runs) => mergeRun(runs, event.run));
      } else {
        void queries.invalidateQueries({ queryKey: keys[event.type](projectId) });
        // A change to the member list may be a change to our own role.
        if (event.type === 'members') {
          void queries.invalidateQueries({ queryKey: keys.project(projectId) });
        }
      }
    };
    const doc = new Y.Doc();
    const client = new RoomClient({
      url: roomUrl(projectId),
      doc,
      onEvent,
      onStatus: (next, code) => {
        setStatus(next);
        if (next === 'closed') setClosedBecause(CLOSED[code ?? 0] ?? 'The connection was closed.');
        // Events may have been missed while away.
        if (next === 'synced')
          void queries.invalidateQueries({ queryKey: keys.project(projectId) });
      },
    });
    const { awareness } = client;
    const readPeople = () => {
      const states = [...(awareness.getStates() as Map<number, Presence>)]
        .filter(([, state]) => state.user)
        .map(([clientId, { user, fileId }]) => ({ clientId, user, fileId }));
      states.sort(
        (a, b) => Number(b.clientId === doc.clientID) - Number(a.clientId === doc.clientID),
      );
      setPeople(states);
    };
    awareness.on('change', readPeople);
    const presence: Presence = { user: { id, name, color: presenceColor(id) }, fileId: null };
    awareness.setLocalState(presence);
    // The connection has to be opened by an effect, and rendering needs the result.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRoom({ doc, client });
    return () => {
      awareness.off('change', readPeople);
      client.destroy();
      doc.destroy();
      setRoom(null);
    };
  }, [projectId, id, name, queries]);

  const client = room?.client;
  const openFile = useCallback(
    (fileId: string | null) => client?.awareness.setLocalStateField('fileId', fileId),
    [client],
  );

  return room && { ...room, status, closedBecause, people, openFile };
}
