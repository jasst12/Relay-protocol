import { useCallback, useEffect, useRef, useState } from 'react';
import { createGame, endsAt, expireGame, processAction } from './engine';
import { BRIEFING_MS, type Challenge, type PubState, type SecState } from './types';
import { music, sfx } from '../audio/sound';

/** Common interface for the online room and the single-device practice mode. */
export interface Session {
  kind: 'online' | 'solo';
  pub: PubState | null;
  sec: SecState | null;
  now: () => number;
  send: (moduleId: string, rev: number, payload: unknown) => void;
  expire: () => void;
}

export function useLocalSession(tier: number, challenge: Challenge, nonce: number): Session {
  const [state, setState] = useState<{ pub: PubState; sec: SecState } | null>(null);
  const ref = useRef<{ pub: PubState; sec: SecState } | null>(null);

  useEffect(() => {
    const g = createGame(tier, challenge, Date.now());
    ref.current = g;
    setState(g);
  }, [tier, challenge, nonce]);

  const send = useCallback((m: string, rev: number, payload: unknown) => {
    const cur = ref.current;
    if (!cur) return;
    window.setTimeout(() => {
      const c = ref.current;
      if (!c) return;
      const res = processAction(c.pub, c.sec, { m, rev, payload }, Date.now());
      if (res) {
        ref.current = res;
        setState(res);
      }
    }, 60);
  }, []);

  const expire = useCallback(() => {
    const c = ref.current;
    if (!c || c.pub.game.status !== 'playing') return;
    const pub = expireGame(c.pub, Date.now());
    ref.current = { ...c, pub };
    setState(ref.current);
  }, []);

  // local timeout watchdog
  useEffect(() => {
    const t = window.setInterval(() => {
      const c = ref.current;
      if (c && c.pub.game.status === 'playing' && Date.now() >= endsAt(c.pub.game)) expire();
    }, 300);
    return () => window.clearInterval(t);
  }, [expire]);

  return { kind: 'solo', pub: state?.pub ?? null, sec: state?.sec ?? null, now: Date.now, send, expire };
}

/** Re-renders ~10x/s and returns the (server-synced) current time. */
export function useNow(now: () => number, interval = 100): number {
  const [t, setT] = useState(() => now());
  useEffect(() => {
    const i = window.setInterval(() => setT(now()), interval);
    return () => window.clearInterval(i);
  }, [now, interval]);
  return t;
}

/** Audio / haptic reactions to public state transitions. */
export function useGameFx(pub: PubState | null, t: number) {
  const prev = useRef<{ strikes: number; solved: number; stage: number; sec: number; brief: number } | null>(null);
  useEffect(() => {
    if (!pub) return;
    const g = pub.game;
    const start = g.startedAt + BRIEFING_MS;
    const brief = t < start ? Math.ceil((start - t) / 1000) : 0;
    const remaining = endsAt(g) - t;
    const sec = Math.ceil(remaining / 1000);
    const p = prev.current;
    if (p) {
      if (g.strikes > p.strikes) sfx.error();
      else if (g.stage > p.stage) sfx.stage();
      else if (g.solved > p.solved) sfx.solved();
      if (brief !== p.brief) {
        if (brief > 0) sfx.countdown();
        else if (p.brief > 0) sfx.go();
      }
      if (g.status === 'playing' && brief === 0 && sec !== p.sec) {
        if (sec <= 15) sfx.tickUrgent();
        else if (sec <= 60) sfx.tick();
      }
    }
    const frac = g.status === 'playing' ? Math.max(0, 1 - remaining / Math.max(1, g.durationMs)) : 0;
    music.setIntensity(g.status !== 'playing' ? 0 : Math.min(1, frac * 0.7 + (g.strikes / Math.max(1, g.maxStrikes)) * 0.4 + (sec <= 30 ? 0.3 : 0)));
    prev.current = { strikes: g.strikes, solved: g.solved, stage: g.stage, sec, brief };
  }, [pub, t]);
  useEffect(() => () => music.setIntensity(0), []);
}
