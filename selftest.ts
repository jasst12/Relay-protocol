/**
 * Solvability self-test: generates many games for every tier / challenge and solves them by brute force.
 * Run:  npx --yes tsx scripts/selftest.ts
 */
import { createGame, processAction, TIERS, stageDifficulty } from '../src/game/engine';
import { MODULES } from '../src/game/registry';
import { makeRng } from '../src/game/rng';
import type { Challenge, ModuleType, PubState, SecState } from '../src/game/types';

const bits = (n: number) => Array.from({ length: 1 << n }, (_, v) => v.toString(2).padStart(n, '0'));

function candidates(type: ModuleType, pub: PubState, sec: SecState, id: string): unknown[] {
  const m = pub.modules[id];
  switch (type) {
    case 'symbols':
      return Array.from({ length: 16 }, (_, g) => ({ g }));
    case 'wires':
      return Array.from({ length: 6 }, (_, i) => ({ i }));
    case 'switches':
      return bits(5).map((b) => ({ bits: b }));
    case 'numbers':
      return Array.from({ length: 100 }, (_, v) => ({ v }));
    case 'mapping':
      return Array.from({ length: 6 }, (_, i) => ({ i }));
    case 'sequence':
      return ['red', 'blue', 'green', 'yellow'].map((c) => ({ c }));
    case 'logic':
      return bits(m.face.relays.length).map((b) => ({ set: b.split('').map((x) => x === '1') }));
    case 'pattern':
      return [0, 1, 2, 3].map((a) => ({ a }));
    case 'cipher':
      return [{ w: sec.mem[id].word }, { w: 'A'.repeat(sec.mem[id].word.length) }];
    case 'memory':
      return [0, 1, 2, 3].map((i) => ({ i }));
  }
}

let games = 0;
let steps = 0;
const problems: string[] = [];
const challenges: Challenge[] = ['none', 'sprint', 'ironman', 'marathon'];

for (let iter = 0; iter < 60; iter++) {
  for (const t of TIERS) {
    for (const ch of challenges) {
      const rng = makeRng(iter * 977 + t.id * 31 + challenges.indexOf(ch));
      let { pub, sec } = createGame(t.id, ch, 0, rng);
      games++;
      let guard = 0;
      while (pub.game.status === 'playing' && guard++ < 400) {
        const active = Object.values(pub.modules).filter((m) => m.status === 'active');
        if (active.length === 0) {
          problems.push(`no active modules but playing (tier ${t.id})`);
          break;
        }
        const m = active[0];
        const def = MODULES[m.type];
        const ctx = { d: stageDifficulty(pub.game.d, m.stage), serial: pub.game.serial, batteries: pub.game.batteries, strikes: pub.game.strikes };
        const good = candidates(m.type, pub, sec, m.id).filter((c) => {
          const r = def.act(sec.rules[m.type], m.face, sec.mem[m.id], c, ctx, makeRng(1));
          return r.outcome === 'ok' || r.outcome === 'solved';
        });
        if (good.length !== 1) {
          problems.push(`${m.type}: ${good.length} correct answers (tier ${t.id}, iter ${iter})`);
          break;
        }
        const res = processAction(pub, sec, { m: m.id, rev: m.rev, payload: good[0] }, 0, rng);
        if (!res) {
          problems.push(`${m.type}: action rejected`);
          break;
        }
        // duplicate must be rejected
        if (processAction(res.pub, res.sec, { m: m.id, rev: m.rev, payload: good[0] }, 0, rng) !== null && res.pub.modules[m.id]) {
          problems.push(`${m.type}: stale duplicate accepted`);
          break;
        }
        pub = res.pub;
        sec = res.sec;
        steps++;
        // JSON round-trip must not alter state (database serialisation safety)
        pub = JSON.parse(JSON.stringify(pub));
        sec = JSON.parse(JSON.stringify(sec));
      }
      if (pub.game.status !== 'won') problems.push(`game not won: tier ${t.id} ${ch} -> ${pub.game.status}`);
    }
  }
}
console.log(`games: ${games}, steps: ${steps}, problems: ${problems.length}`);
[...new Set(problems)].slice(0, 20).forEach((p) => console.log(' -', p));
process.exit(problems.length ? 1 : 0);
