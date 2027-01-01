import { describe, expect, it, vi } from 'vitest';
import { Session } from '../src/net/session';
import { DEFAULT_SETTINGS, newMatch } from '../src/core/rules';
import type { Link } from '../src/net/transport';
import type { RoomState } from '../src/net/protocol';

function setup() {
  const cleanup = vi.fn();
  const link: Link = { send: vi.fn(), close: vi.fn(), onMessage: () => {}, onClose: () => {} };
  const session = new Session(link, null, cleanup);
  const room: RoomState = { code: 'ABC234', hostId: 'me', kind: 'local', members: [], seats: ['me', null, null, null], settings: { ...DEFAULT_SETTINGS }, status: 'playing', rematchVotes: [] };
  link.onMessage({ t: 'welcome', you: 'me', room, match: newMatch(room.settings, 0) });
  return { session, link, cleanup, room };
}

describe('session lifecycle', () => {
  it('only closes and cleans up once', () => {
    const { session, cleanup, link } = setup();
    session.leave(); session.leave();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(link.close).toHaveBeenCalledTimes(1);
  });
  it('clears the previous match when the host returns to the lobby', () => {
    const { session, link, room } = setup();
    link.onMessage({ t: 'room', room: { ...room, status: 'lobby' } });
    expect(session.match).toBeNull();
  });
  it('does not give a local player control of empty chairs', () => {
    const { session } = setup();
    expect(session.myChairs()).toEqual([0]);
  });
});

describe('a guest whose phone was asleep', () => {
  const fakeLink = (): Link => {
    const l: Link = { send: vi.fn(), close: vi.fn(() => l.onClose()), onMessage: () => {}, onClose: () => {} };
    return l;
  };
  it('keeps knocking until the host answers, then says hello with the same seat', async () => {
    vi.useFakeTimers();
    const first = fakeLink(), second = fakeLink();
    const connect = vi.fn().mockRejectedValueOnce(new Error('not-found')).mockResolvedValueOnce(second);
    const hello = { t: 'hello' as const, clientId: 'me', profile: { name: 'A', avatar: 'x', cue: 'maple' } };
    const s = new Session(first, null, () => {}, { connect, hello: () => hello });
    const down = vi.fn(), gone = vi.fn();
    s.onDown(down); s.onClose(gone);
    await vi.advanceTimersByTimeAsync(11_000); // not a word from the host
    expect(first.close).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2500);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(second.send).toHaveBeenCalledWith(hello);
    expect(down).toHaveBeenCalledTimes(1);
    expect(gone).not.toHaveBeenCalled();
    s.leave();
    expect(second.send).toHaveBeenCalledWith({ t: 'bye' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
  it('does not come back to a table the host has closed', () => {
    const link = fakeLink(), connect = vi.fn(), gone = vi.fn();
    const s = new Session(link, null, () => {}, { connect, hello: () => ({ t: 'start' }) });
    s.onClose(gone);
    link.onMessage({ t: 'closed' });
    expect(gone).toHaveBeenCalledTimes(1);
    expect(connect).not.toHaveBeenCalled();
    s.leave();
  });
});
