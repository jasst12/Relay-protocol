import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onChildAdded, onValue, onDisconnect, push, ref, remove, runTransaction, serverTimestamp, set, update } from 'firebase/database';
import { getDb } from './firebase';
import { claimRole, leaveRoom, refs, releaseRole, setConfig, setReady, type Role } from './rooms';
import { diffPub, diffSec, parsePub, parseSec, pubToDb, secToDb } from './codec';
import { createGame, endsAt, processAction } from '../game/engine';
import type { Challenge, PubState, SecState } from '../game/types';

export interface PlayerInfo {
  name: string;
  online: boolean;
  ready: boolean;
  joinedAt: number;
}
export interface RoomMeta {
  hostUid: string;
  config?: { tier: number; challenge: Challenge };
}

export function useRoom(code: string, uid: string) {
  const [phase, setPhase] = useState<'loading' | 'ready' | 'closed'>('loading');
  const [meta, setMeta] = useState<RoomMeta | null>(null);
  const [players, setPlayers] = useState<Record<string, PlayerInfo>>({});
  const [roles, setRoles] = useState<Partial<Record<Role, string>>>({});
  const [pub, setPub] = useState<PubState | null>(null);
  const [sec, setSec] = useState<SecState | null>(null);
  const [connected, setConnected] = useState(true);
  const [loaded, setLoaded] = useState({ meta: false, players: false, roles: false });

  const offsetRef = useRef(0);
  const pubRef = useRef<PubState | null>(null);
  const secRef = useRef<SecState | null>(null);
  const metaRef = useRef<RoomMeta | null>(null);
  const startingRef = useRef(0);
  const leavingRef = useRef(false);
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  const now = useCallback(() => Date.now() + offsetRef.current, []);
  const myRole: Role | null = roles.operator === uid ? 'operator' : roles.expert === uid ? 'expert' : null;
  const partnerUid = useMemo(() => Object.keys(players).find((k) => k !== uid) ?? null, [players, uid]);

  /* ---------------- subscriptions ---------------- */
  useEffect(() => {
    const db = getDb();
    const unsubs: Array<() => void> = [];
    const fail = () => !leavingRef.current && setPhase('closed');
    const mark = (k: 'meta' | 'players' | 'roles') => setLoaded((l) => (l[k] ? l : { ...l, [k]: true }));

    unsubs.push(
      onValue(
        refs.room(code, 'meta'),
        (s) => {
          if (!s.exists()) return fail();
          metaRef.current = s.val();
          setMeta(s.val());
          mark('meta');
        },
        fail,
      ),
      onValue(
        refs.room(code, 'players'),
        (s) => {
          const v = (s.val() ?? {}) as Record<string, PlayerInfo>;
          if (!v[uid]) return fail();
          setPlayers(v);
          mark('players');
        },
        fail,
      ),
      onValue(
        refs.room(code, 'roles'),
        (s) => {
          setRoles((s.val() ?? {}) as Partial<Record<Role, string>>);
          mark('roles');
        },
        fail,
      ),
      onValue(
        refs.room(code, 'public'),
        (s) => {
          const p = parsePub(s.val());
          pubRef.current = p;
          setPub(p);
        },
        () => undefined,
      ),
      onValue(ref(db, '.info/serverTimeOffset'), (s) => {
        offsetRef.current = Number(s.val()) || 0;
      }),
    );

    // presence + connectivity indicator
    const meRef = refs.room(code, `players/${uid}`);
    unsubs.push(
      onValue(ref(db, '.info/connected'), (s) => {
        const on = s.val() === true;
        setConnected(on);
        if (on && !leavingRef.current) {
          onDisconnect(refs.room(code, `players/${uid}/online`))
            .set(false)
            .then(() => onDisconnect(refs.room(code, `players/${uid}/lastSeen`)).set(serverTimestamp()))
            .then(() => update(meRef, { online: true }))
            .catch(() => undefined);
        }
      }),
    );
    return () => unsubs.forEach((u) => u());
  }, [code, uid]);

  useEffect(() => {
    if (loaded.meta && loaded.players && loaded.roles) setPhase((p) => (p === 'loading' ? 'ready' : p));
  }, [loaded]);

  // secret rules are readable only by the Expert (enforced by Security Rules)
  useEffect(() => {
    if (myRole !== 'expert') {
      secRef.current = null;
      setSec(null);
      return;
    }
    return onValue(
      refs.room(code, 'secret'),
      (s) => {
        const v = parseSec(s.val());
        secRef.current = v;
        setSec(v);
      },
      () => undefined,
    );
  }, [code, myRole]);

  /* ---------------- expert: authoritative action processing ---------------- */
  useEffect(() => {
    if (myRole !== 'expert') return;
    const aref = refs.room(code, 'actions');
    const handle = async (id: string, a: { uid?: string; m?: string; rev?: number; p?: string }) => {
      const done = () => remove(refs.room(code, `actions/${id}`)).catch(() => undefined);
      for (let i = 0; i < 40 && (!pubRef.current || !secRef.current); i++) await new Promise((r) => setTimeout(r, 100));
      const pub0 = pubRef.current;
      const sec0 = secRef.current;
      if (!pub0 || !sec0 || typeof a?.m !== 'string' || typeof a.rev !== 'number' || typeof a.p !== 'string') return void (await done());
      let payload: unknown;
      try {
        payload = JSON.parse(a.p);
      } catch {
        return void (await done());
      }
      const res = processAction(pub0, sec0, { m: a.m, rev: a.rev, payload }, now());
      if (!res) return void (await done());
      const pu = diffPub(pub0, res.pub);
      const su = diffSec(sec0, res.sec);
      pubRef.current = res.pub;
      secRef.current = res.sec;
      try {
        if (Object.keys(su).length) await update(refs.room(code, 'secret'), su);
        await update(refs.room(code, 'public'), pu);
      } finally {
        await done();
      }
    };
    return onChildAdded(aref, (snap) => {
      const id = snap.key;
      if (!id) return;
      queueRef.current = queueRef.current.then(() => handle(id, snap.val())).catch(() => undefined);
    });
  }, [code, myRole, now]);

  /* ---------------- expert: auto-start when both are ready ---------------- */
  const startGame = useCallback(async () => {
    const cfg = metaRef.current?.config ?? { tier: 1, challenge: 'none' as Challenge };
    const { pub: p, sec: s } = createGame(cfg.tier, cfg.challenge, 0);
    await remove(refs.room(code, 'actions')).catch(() => undefined);
    await set(refs.room(code, 'secret'), secToDb(s));
    await set(refs.room(code, 'public'), pubToDb(p));
  }, [code]);

  const status = pub?.game.status ?? null;
  const meReady = players[uid]?.ready ?? false;
  const opId = roles.operator;
  const opReady = opId ? players[opId]?.ready : false;
  const opOnline = opId ? players[opId]?.online : false;

  useEffect(() => {
    if (myRole !== 'expert' || !meReady || !opReady || !opOnline || status === 'playing') return;
    if (Date.now() - startingRef.current < 5000) return;
    startingRef.current = Date.now();
    startGame().catch(() => {
      startingRef.current = 0;
    });
  }, [myRole, meReady, opReady, opOnline, status, startGame]);

  // the "ready" flag is consumed as soon as the game begins
  useEffect(() => {
    if (status === 'playing' && meReady) setReady(code, uid, false).catch(() => undefined);
  }, [status, meReady, code, uid]);

  /* ---------------- timeout watchdog (both clients; transaction makes it idempotent) ---------------- */
  const declareLost = useCallback(
    async (reason: string) => {
      try {
        const res = await runTransaction(refs.room(code, 'public/game/status'), (cur) => (cur === 'playing' ? 'lost' : undefined));
        if (res.committed) {
          await update(refs.room(code, 'public/game'), { reason, endedAt: serverTimestamp() }).catch(() => undefined);
        }
      } catch {
        /* rule rejected (clock skew) – the watchdog retries */
      }
    },
    [code],
  );

  useEffect(() => {
    const t = window.setInterval(() => {
      const p = pubRef.current;
      if (p && p.game.status === 'playing' && now() >= endsAt(p.game) + 400) void declareLost('time');
    }, 700);
    return () => window.clearInterval(t);
  }, [now, declareLost]);

  /* ---------------- actions exposed to UI ---------------- */
  const send = useCallback(
    (moduleId: string, rev: number, payload: unknown) => {
      push(refs.room(code, 'actions'), { uid, m: moduleId, rev, p: JSON.stringify(payload), ts: serverTimestamp() }).catch(() => undefined);
    },
    [code, uid],
  );

  const leave = useCallback(async () => {
    leavingRef.current = true;
    await leaveRoom(code, uid);
  }, [code, uid]);

  return {
    phase,
    meta,
    players,
    roles,
    myRole,
    partnerUid,
    partner: partnerUid ? players[partnerUid] : null,
    me: players[uid] ?? null,
    pub,
    sec,
    connected,
    now,
    send,
    leave,
    declareLost,
    chooseRole: (r: Role) => claimRole(code, uid, r),
    dropRole: (r: Role) => releaseRole(code, uid, r),
    toggleReady: (v: boolean) => setReady(code, uid, v),
    saveConfig: (tier: number, c: Challenge) => setConfig(code, tier, c),
  };
}

export type RoomApi = ReturnType<typeof useRoom>;
