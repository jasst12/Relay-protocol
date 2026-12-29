import { serverTimestamp } from 'firebase/database';
import type { ModuleType, PubGame, PubModule, PubState, SecState } from '../game/types';

/* Realtime Database drops empty arrays and turns sparse arrays into objects, so every
   complex payload (module faces, rules, memory) is stored as a JSON string. */

const safeParse = (s: unknown): any => {
  try {
    return typeof s === 'string' ? JSON.parse(s) : null;
  } catch {
    return null;
  }
};

export function parsePub(raw: any): PubState | null {
  if (!raw || typeof raw !== 'object' || !raw.game) return null;
  const g = raw.game;
  const game: PubGame = {
    status: g.status === 'won' || g.status === 'lost' ? g.status : 'playing',
    stage: g.stage ?? 0,
    stages: g.stages ?? 1,
    strikes: g.strikes ?? 0,
    maxStrikes: g.maxStrikes ?? 3,
    durationMs: g.durationMs ?? 0,
    serial: g.serial ?? '',
    batteries: g.batteries ?? 0,
    tier: g.tier ?? 0,
    challenge: g.challenge ?? 'none',
    d: g.d ?? 1,
    solved: g.solved ?? 0,
    startedAt: typeof g.startedAt === 'number' ? g.startedAt : Date.now(),
    endedAt: typeof g.endedAt === 'number' ? g.endedAt : undefined,
    reason: typeof g.reason === 'string' ? g.reason : undefined,
  };
  const modules: Record<string, PubModule> = {};
  Object.entries<any>(raw.modules ?? {}).forEach(([id, m]) => {
    const face = safeParse(m?.face);
    if (!face) return;
    modules[id] = { id, type: m.type, status: m.status === 'solved' ? 'solved' : 'active', stage: m.stage ?? 0, rev: m.rev ?? 0, err: m.err ?? 0, face };
  });
  return { game, modules };
}

export function parseSec(raw: any): SecState | null {
  if (!raw || typeof raw !== 'object') return null;
  const rules: SecState['rules'] = {};
  Object.entries<any>(raw.rules ?? {}).forEach(([t, v]) => {
    const p = safeParse(v);
    if (p) rules[t as ModuleType] = p;
  });
  const mem: SecState['mem'] = {};
  Object.entries<any>(raw.mem ?? {}).forEach(([id, v]) => {
    const p = safeParse(v);
    if (p !== null) mem[id] = p;
  });
  return { rules, mem };
}

const modToDb = (m: PubModule) => ({ type: m.type, status: m.status, stage: m.stage, rev: m.rev, err: m.err, face: JSON.stringify(m.face) });

function gameToDb(g: PubGame): Record<string, unknown> {
  const o: Record<string, unknown> = { ...g };
  Object.keys(o).forEach((k) => o[k] === undefined && delete o[k]);
  return o;
}

export function pubToDb(p: PubState) {
  const modules: Record<string, unknown> = {};
  Object.values(p.modules).forEach((m) => (modules[m.id] = modToDb(m)));
  return { game: { ...gameToDb(p.game), startedAt: serverTimestamp() }, modules };
}

export function secToDb(s: SecState) {
  const rules: Record<string, string> = {};
  Object.entries(s.rules).forEach(([t, v]) => (rules[t] = JSON.stringify(v)));
  const mem: Record<string, string> = {};
  Object.entries(s.mem).forEach(([id, v]) => (mem[id] = JSON.stringify(v)));
  return { rules, mem };
}

/** Paths relative to `rooms/{code}/public`. */
export function diffPub(a: PubState, b: PubState): Record<string, unknown> {
  const u: Record<string, unknown> = {};
  const ga = gameToDb(a.game);
  const gb = gameToDb(b.game);
  Object.keys(gb).forEach((k) => {
    if (JSON.stringify(ga[k]) !== JSON.stringify(gb[k])) u[`game/${k}`] = gb[k];
  });
  if (a.game.status === 'playing' && b.game.status !== 'playing') u['game/endedAt'] = serverTimestamp();
  Object.keys(a.modules).forEach((id) => {
    if (!b.modules[id]) u[`modules/${id}`] = null;
  });
  Object.values(b.modules).forEach((m) => {
    const old = a.modules[m.id];
    if (!old || JSON.stringify(old) !== JSON.stringify(m)) u[`modules/${m.id}`] = modToDb(m);
  });
  return u;
}

/** Paths relative to `rooms/{code}/secret`. */
export function diffSec(a: SecState, b: SecState): Record<string, unknown> {
  const u: Record<string, unknown> = {};
  Object.keys(a.mem).forEach((id) => {
    if (!(id in b.mem)) u[`mem/${id}`] = null;
  });
  Object.entries(b.mem).forEach(([id, v]) => {
    if (JSON.stringify(a.mem[id]) !== JSON.stringify(v)) u[`mem/${id}`] = JSON.stringify(v);
  });
  return u;
}
