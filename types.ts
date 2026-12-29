import type { ComponentType } from 'react';
import type { Rng } from './rng';

export type ModuleType =
  | 'symbols'
  | 'wires'
  | 'switches'
  | 'numbers'
  | 'mapping'
  | 'sequence'
  | 'logic'
  | 'pattern'
  | 'cipher'
  | 'memory';

export type Challenge = 'none' | 'sprint' | 'ironman' | 'marathon';

/** Context available when generating a module (all of it is also visible on the device exterior). */
export interface GenCtx {
  d: number; // difficulty 1..3
  serial: string;
  batteries: number;
}
export interface ActCtx extends GenCtx {
  strikes: number;
}

export type Outcome = 'ok' | 'wrong' | 'solved' | 'ignored';

export interface ActResult<F, M> {
  outcome: Outcome;
  face: F;
  mem: M;
}

export interface ViewProps<F = any> {
  id: string;
  face: F;
  rev: number;
  err: number;
  disabled: boolean;
  send: (payload: unknown) => void;
  strikes: number;
  serial: string;
  batteries: number;
}

export interface ManualProps<R = any> {
  rules: R;
}

export interface ModuleDef<R = any, F = any, M = any, A = any> {
  type: ModuleType;
  name: string; // RU title
  code: string; // short code for badges
  category: string; // puzzle family (RU)
  blurb: string; // one-liner for the manual TOC
  genRules(rng: Rng, g: GenCtx): R;
  gen(rng: Rng, rules: R, g: GenCtx): { face: F; mem: M };
  act(rules: R, face: F, mem: M, a: A, c: ActCtx, rng: Rng): ActResult<F, M>;
  View: ComponentType<ViewProps<F>>;
  Manual: ComponentType<ManualProps<R>>;
  keywords(rules: R): string;
}

export interface PubGame {
  status: 'playing' | 'won' | 'lost';
  stage: number; // 0-based
  stages: number;
  strikes: number;
  maxStrikes: number;
  durationMs: number; // playable time incl. bonuses and penalties
  serial: string;
  batteries: number;
  tier: number;
  challenge: Challenge;
  d: number;
  solved: number; // modules solved so far
  startedAt: number; // server time (ms)
  endedAt?: number;
  reason?: string;
}

export interface PubModule {
  id: string;
  type: ModuleType;
  status: 'active' | 'solved';
  stage: number;
  rev: number;
  err: number;
  face: any;
}

export interface PubState {
  game: PubGame;
  modules: Record<string, PubModule>;
}

export interface SecState {
  rules: Partial<Record<ModuleType, any>>;
  mem: Record<string, any>;
}

export interface ActionMsg {
  m: string;
  rev: number;
  payload: any;
}

export const BRIEFING_MS = 3500;
export const STRIKE_PENALTY_MS = 15000;
