import { makeRng, type Rng } from './rng';
import { MODULES } from './registry';
import {
  BRIEFING_MS,
  STRIKE_PENALTY_MS,
  type ActionMsg,
  type Challenge,
  type GenCtx,
  type ModuleType,
  type PubGame,
  type PubModule,
  type PubState,
  type SecState,
} from './types';

/* ------------------------------------------------------------------ */
/* Campaign definition                                                 */
/* ------------------------------------------------------------------ */
export interface Tier {
  id: number;
  name: string;
  tag: string;
  desc: string;
  stages: number;
  timeMs: number;
  bonusMs: number;
  maxStrikes: number;
  d: number;
  types: ModuleType[];
}

const BASIC: ModuleType[] = ['symbols', 'wires', 'switches'];
const T1: ModuleType[] = [...BASIC, 'numbers', 'mapping'];
const T2: ModuleType[] = [...T1, 'sequence', 'logic', 'memory'];
const ALL: ModuleType[] = [...T2, 'pattern', 'cipher'];

export const TIERS: Tier[] = [
  { id: 0, name: 'ТРЕНИРОВКА', tag: 'T-0', desc: 'Один этап, три базовых типа модулей. Идеально для первого знакомства.', stages: 1, timeMs: 6 * 60000, bonusMs: 0, maxStrikes: 6, d: 1, types: BASIC },
  { id: 1, name: 'РЕКРУТ', tag: 'T-1', desc: '2 этапа. Добавляются числовой шлюз и таблица позывных.', stages: 2, timeMs: 8 * 60000, bonusMs: 60000, maxStrikes: 5, d: 1, types: T1 },
  { id: 2, name: 'ОПЕРАТИВНИК', tag: 'T-2', desc: '3 этапа. Новые: оптическая последовательность, релейная логика, память.', stages: 3, timeMs: 10 * 60000, bonusMs: 60000, maxStrikes: 4, d: 2, types: T2 },
  { id: 3, name: 'ВЕТЕРАН', tag: 'T-3', desc: '4 этапа, все 10 типов модулей, шифры и образы, строгий лимит ошибок.', stages: 4, timeMs: 12 * 60000, bonusMs: 75000, maxStrikes: 3, d: 2, types: ALL },
  { id: 4, name: 'ПРОТОКОЛ НОЛЬ', tag: 'T-0X', desc: '5 этапов, максимальная сложность, 2 ошибки — и конец.', stages: 5, timeMs: 14 * 60000, bonusMs: 75000, maxStrikes: 2, d: 3, types: ALL },
];

export const CHALLENGES: { id: Challenge; name: string; desc: string; unlock: string }[] = [
  { id: 'none', name: 'СТАНДАРТ', desc: 'Обычные правила выбранного уровня.', unlock: '' },
  { id: 'sprint', name: 'СПРИНТ', desc: 'Время сокращено почти вдвое.', unlock: 'Победа на уровне РЕКРУТ' },
  { id: 'ironman', name: 'БЕЗ ПРАВА НА ОШИБКУ', desc: 'Одна ошибка — поражение.', unlock: 'Победа на уровне ОПЕРАТИВНИК' },
  { id: 'marathon', name: 'МАРАФОН', desc: '+2 этапа и больше времени.', unlock: 'Победа на уровне ВЕТЕРАН' },
];

export interface ResolvedConfig {
  tier: Tier;
  challenge: Challenge;
  stages: number;
  timeMs: number;
  bonusMs: number;
  maxStrikes: number;
}

export function resolveConfig(tierId: number, challenge: Challenge): ResolvedConfig {
  const tier = TIERS[Math.max(0, Math.min(TIERS.length - 1, tierId))];
  let { stages, timeMs, bonusMs, maxStrikes } = tier;
  if (challenge === 'sprint') {
    timeMs = Math.round(timeMs * 0.55);
    bonusMs = Math.round(bonusMs * 0.5);
  } else if (challenge === 'ironman') {
    maxStrikes = 1;
  } else if (challenge === 'marathon') {
    stages += 2;
    timeMs = Math.round(timeMs * 1.35);
  }
  return { tier, challenge, stages, timeMs, bonusMs, maxStrikes };
}

export const stageDifficulty = (base: number, stage: number) => Math.min(3, base + (stage >= 2 ? 1 : 0) + (stage >= 4 ? 1 : 0));
export const modulesInStage = (tier: number, stage: number) => (tier === 0 ? 2 : Math.min(4, 2 + (stage >= 1 ? 1 : 0) + (stage >= 3 ? 1 : 0)));

export const endsAt = (g: Pick<PubGame, 'startedAt' | 'durationMs'>) => g.startedAt + BRIEFING_MS + g.durationMs;

/* ------------------------------------------------------------------ */
/* Generation                                                          */
/* ------------------------------------------------------------------ */
const SERIAL_LETTERS = 'ABCDEFGHJKLMNPRSTUVWXZ';
function makeSerial(rng: Rng) {
  let s = '';
  for (let i = 0; i < 3; i++) s += SERIAL_LETTERS[rng.int(0, SERIAL_LETTERS.length - 1)] + rng.int(0, 9);
  return s;
}

function buildStage(rng: Rng, game: PubGame, sec: SecState, stage: number): Record<string, PubModule> {
  const cfg = resolveConfig(game.tier, game.challenge);
  const d = stageDifficulty(game.d, stage);
  const count = modulesInStage(game.tier, stage);
  const types = cfg.tier.types;
  const picked: ModuleType[] = [];
  while (picked.length < count) picked.push(...rng.shuffle(types));
  picked.length = count;
  const g: GenCtx = { d, serial: game.serial, batteries: game.batteries };
  const out: Record<string, PubModule> = {};
  picked.forEach((type, i) => {
    const id = `s${stage}m${i}`;
    const { face, mem } = MODULES[type].gen(rng, sec.rules[type], g);
    sec.mem[id] = mem;
    out[id] = { id, type, status: 'active', stage, rev: 0, err: 0, face };
  });
  return out;
}

export function createGame(tierId: number, challenge: Challenge, now: number, rng: Rng = makeRng()): { pub: PubState; sec: SecState } {
  const cfg = resolveConfig(tierId, challenge);
  const serial = makeSerial(rng);
  const batteries = rng.int(0, 4);
  const dMax = stageDifficulty(cfg.tier.d, cfg.stages - 1);
  const sec: SecState = { rules: {}, mem: {} };
  const g: GenCtx = { d: dMax, serial, batteries };
  cfg.tier.types.forEach((t) => {
    sec.rules[t] = MODULES[t].genRules(rng, g);
  });
  const game: PubGame = {
    status: 'playing',
    stage: 0,
    stages: cfg.stages,
    strikes: 0,
    maxStrikes: cfg.maxStrikes,
    durationMs: cfg.timeMs,
    serial,
    batteries,
    tier: tierId,
    challenge,
    d: cfg.tier.d,
    solved: 0,
    startedAt: now,
  };
  const modules = buildStage(rng, game, sec, 0);
  return { pub: { game, modules }, sec };
}

/* ------------------------------------------------------------------ */
/* Action processing (runs on the Expert client / local session)        */
/* ------------------------------------------------------------------ */
export function processAction(pub: PubState, sec: SecState, msg: ActionMsg, now: number, rng: Rng = makeRng()): { pub: PubState; sec: SecState } | null {
  const { game } = pub;
  if (game.status !== 'playing') return null;
  const mod = pub.modules[msg.m];
  if (!mod || mod.status !== 'active' || mod.rev !== msg.rev) return null; // unknown / solved / stale (duplicate) action
  const def = MODULES[mod.type];
  const rules = sec.rules[mod.type];
  const mem = sec.mem[mod.id];
  if (!rules || mem === undefined) return null;
  const d = stageDifficulty(game.d, mod.stage);
  const res = def.act(rules, mod.face, mem, msg.payload, { d, serial: game.serial, batteries: game.batteries, strikes: game.strikes }, rng);
  if (res.outcome === 'ignored') return null;

  const nsec: SecState = { rules: sec.rules, mem: { ...sec.mem, [mod.id]: res.mem } };
  let ngame: PubGame = { ...game };
  const nmod: PubModule = { ...mod, face: res.face, rev: mod.rev + 1 };
  let modules: Record<string, PubModule> = { ...pub.modules, [mod.id]: nmod };

  if (res.outcome === 'wrong') {
    nmod.err = mod.err + 1;
    ngame.strikes = game.strikes + 1;
    ngame.durationMs = Math.max(0, game.durationMs - STRIKE_PENALTY_MS);
    if (ngame.strikes >= ngame.maxStrikes) {
      ngame.status = 'lost';
      ngame.reason = 'strikes';
      ngame.endedAt = now;
    }
  } else if (res.outcome === 'solved') {
    nmod.status = 'solved';
    ngame.solved = game.solved + 1;
    const stageMods = Object.values(modules).filter((m) => m.stage === game.stage);
    if (stageMods.every((m) => m.status === 'solved')) {
      if (game.stage + 1 >= game.stages) {
        ngame.status = 'won';
        ngame.endedAt = now;
      } else {
        const cfg = resolveConfig(game.tier, game.challenge);
        ngame.stage = game.stage + 1;
        ngame.durationMs = game.durationMs + cfg.bonusMs;
        const mem2 = { ...nsec.mem };
        const tmpSec: SecState = { rules: nsec.rules, mem: mem2 };
        const fresh = buildStage(rng, ngame, tmpSec, ngame.stage);
        // drop previous stage modules (public + secret memory)
        Object.keys(modules).forEach((k) => {
          if (modules[k].stage === game.stage) {
            delete mem2[k];
          }
        });
        modules = fresh;
        nsec.mem = mem2;
      }
    }
  }
  return { pub: { game: ngame, modules }, sec: nsec };
}

/** Declares timeout defeat (idempotent). */
export function expireGame(pub: PubState, now: number): PubState {
  if (pub.game.status !== 'playing') return pub;
  return { ...pub, game: { ...pub.game, status: 'lost', reason: 'time', endedAt: now } };
}

/* ------------------------------------------------------------------ */
/* Helpers for UI                                                      */
/* ------------------------------------------------------------------ */
export function fmtTime(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function playedMs(g: PubGame): number {
  const end = g.endedAt ?? endsAt(g);
  return Math.max(0, Math.min(end, endsAt(g)) - g.startedAt - BRIEFING_MS);
}
