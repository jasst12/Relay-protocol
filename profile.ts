import type { Challenge } from '../game/types';
import { createStore } from './store';

export interface Settings {
  music: number; // 0..1
  sfx: number; // 0..1
  vibration: boolean;
  name: string;
}

export const settingsStore = createStore<Settings>('rp.settings.v1', {
  music: 0.5,
  sfx: 0.8,
  vibration: true,
  name: '',
});

export interface TierStat {
  played: number;
  wins: number;
  bestTimeMs: number | null; // fastest victory
  bestStrikes: number | null; // fewest strikes in a victory
}

export interface HistoryEntry {
  at: number;
  tier: number;
  challenge: Challenge;
  won: boolean;
  timeMs: number;
  strikes: number;
  solved: number;
  role: 'operator' | 'expert' | 'solo';
  reason?: string;
}

export interface Profile {
  games: number;
  wins: number;
  losses: number;
  totalStrikes: number;
  totalTimeMs: number;
  modulesSolved: number;
  streak: number;
  bestStreak: number;
  tiers: Record<string, TierStat>;
  challengeWins: Record<string, number>;
  history: HistoryEntry[];
  tutorialDone: boolean;
  lastGameId: number;
}

export const profileStore = createStore<Profile>('rp.profile.v1', {
  games: 0,
  wins: 0,
  losses: 0,
  totalStrikes: 0,
  totalTimeMs: 0,
  modulesSolved: 0,
  streak: 0,
  bestStreak: 0,
  tiers: {},
  challengeWins: {},
  history: [],
  tutorialDone: false,
  lastGameId: 0,
});

export function tierStat(p: Profile, tier: number): TierStat {
  return p.tiers[String(tier)] ?? { played: 0, wins: 0, bestTimeMs: null, bestStrikes: null };
}

export function recordGame(entry: HistoryEntry, gameId: number) {
  const p = profileStore.get();
  if (gameId && p.lastGameId === gameId) return; // already recorded (reload / re-render protection)
  const ts = tierStat(p, entry.tier);
  const next: TierStat = {
    played: ts.played + 1,
    wins: ts.wins + (entry.won ? 1 : 0),
    bestTimeMs: entry.won ? (ts.bestTimeMs === null ? entry.timeMs : Math.min(ts.bestTimeMs, entry.timeMs)) : ts.bestTimeMs,
    bestStrikes: entry.won ? (ts.bestStrikes === null ? entry.strikes : Math.min(ts.bestStrikes, entry.strikes)) : ts.bestStrikes,
  };
  const streak = entry.won ? p.streak + 1 : 0;
  const cw = { ...p.challengeWins };
  if (entry.won && entry.challenge !== 'none') cw[entry.challenge] = (cw[entry.challenge] ?? 0) + 1;
  profileStore.set({
    games: p.games + 1,
    wins: p.wins + (entry.won ? 1 : 0),
    losses: p.losses + (entry.won ? 0 : 1),
    totalStrikes: p.totalStrikes + entry.strikes,
    totalTimeMs: p.totalTimeMs + entry.timeMs,
    modulesSolved: p.modulesSolved + entry.solved,
    streak,
    bestStreak: Math.max(p.bestStreak, streak),
    tiers: { ...p.tiers, [String(entry.tier)]: next },
    challengeWins: cw,
    history: [entry, ...p.history].slice(0, 25),
    lastGameId: gameId,
    tutorialDone: p.tutorialDone || (entry.tier === 0 && entry.won),
  });
}

/** Tier N (N>=2) unlocks after beating tier N-1. */
export function isTierUnlocked(p: Profile, tier: number): boolean {
  if (tier <= 1) return true;
  return tierStat(p, tier - 1).wins > 0;
}

export function isChallengeUnlocked(p: Profile, c: Challenge): boolean {
  switch (c) {
    case 'none':
      return true;
    case 'sprint':
      return tierStat(p, 1).wins > 0;
    case 'ironman':
      return tierStat(p, 2).wins > 0;
    case 'marathon':
      return tierStat(p, 3).wins > 0;
  }
}

const SESSION_KEY = 'rp.session.v1';
export function saveSession(code: string | null) {
  try {
    if (code) localStorage.setItem(SESSION_KEY, JSON.stringify({ code, at: Date.now() }));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
}
export function loadSession(): string | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as { code: string; at: number };
    if (Date.now() - s.at > 6 * 3600 * 1000) return null;
    return s.code;
  } catch {
    return null;
  }
}
