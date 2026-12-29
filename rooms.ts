import { get, onDisconnect, ref, remove, runTransaction, serverTimestamp, set, update } from 'firebase/database';
import { getDb } from './firebase';
import type { Challenge } from '../game/types';

export type Role = 'operator' | 'expert';

export class RoomError extends Error {
  constructor(
    public kind: 'not_found' | 'expired' | 'full' | 'invalid' | 'network' | 'unknown',
    message: string,
  ) {
    super(message);
  }
}

export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LEN = 5;
const ROOM_MAX_AGE_MS = 6 * 3600 * 1000;

export const normalizeCode = (s: string) =>
  s
    .toUpperCase()
    .split('')
    .filter((ch) => CODE_ALPHABET.includes(ch))
    .join('')
    .slice(0, CODE_LEN);
export const isValidCode = (s: string) => new RegExp(`^[${CODE_ALPHABET}]{${CODE_LEN}}$`).test(s);

function randomCode() {
  const bytes = new Uint8Array(CODE_LEN);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

const roomRef = (code: string, path = '') => ref(getDb(), `rooms/${code}${path ? '/' + path : ''}`);

export async function createRoom(uid: string, name: string, tier: number, challenge: Challenge): Promise<string> {
  const db = getDb();
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = randomCode();
    try {
      await update(ref(db), {
        [`roomIndex/${code}`]: { host: uid, createdAt: serverTimestamp() },
        [`rooms/${code}/meta`]: { hostUid: uid, createdAt: serverTimestamp(), config: { tier, challenge } },
      });
    } catch (e) {
      if (isPermission(e)) continue; // code collision – try another
      throw new RoomError('network', 'Не удалось создать комнату. Проверьте соединение и настройки Firebase.');
    }
    try {
      await set(roomRef(code, `players/${uid}`), { name, joinedAt: serverTimestamp(), online: true, ready: false });
    } catch {
      throw new RoomError('unknown', 'Комната создана, но войти в неё не удалось. Проверьте Security Rules.');
    }
    return code;
  }
  throw new RoomError('unknown', 'Не удалось подобрать уникальный код комнаты. Повторите попытку.');
}

const isPermission = (e: unknown) => /permission[_ ]denied/i.test(String((e as { message?: string; code?: string })?.message ?? '') + String((e as { code?: string })?.code ?? ''));

export async function joinRoom(code: string, uid: string, name: string): Promise<void> {
  if (!isValidCode(code)) throw new RoomError('invalid', 'Код состоит из 5 символов: буквы и цифры.');
  const db = getDb();
  let idx;
  try {
    idx = await get(ref(db, `roomIndex/${code}`));
  } catch {
    throw new RoomError('network', 'Нет связи с сервером. Проверьте интернет.');
  }
  if (!idx.exists()) throw new RoomError('not_found', 'Комната с таким кодом не найдена.');
  const createdAt = idx.val()?.createdAt;
  if (typeof createdAt === 'number' && Date.now() - createdAt > ROOM_MAX_AGE_MS) throw new RoomError('expired', 'Срок жизни этой комнаты истёк. Создайте новую.');

  // Already a member (reload / reconnect)?
  try {
    const me = await get(roomRef(code, `players/${uid}`));
    if (me.exists()) {
      await update(roomRef(code, `players/${uid}`), { online: true, name });
      return;
    }
  } catch {
    /* not a member yet – permission denied is expected */
  }
  try {
    await set(roomRef(code, `players/${uid}`), { name, joinedAt: serverTimestamp(), online: true, ready: false });
  } catch (e) {
    if (isPermission(e)) throw new RoomError('full', 'Комната уже занята двумя игроками или закрыта.');
    throw new RoomError('network', 'Не удалось подключиться. Проверьте интернет.');
  }
}

/** Is `uid` still a member of the room? (used for session restore after reload) */
export async function isMember(code: string, uid: string): Promise<boolean> {
  try {
    const s = await get(roomRef(code, `players/${uid}`));
    return s.exists();
  } catch {
    return false;
  }
}

export async function leaveRoom(code: string, uid: string): Promise<void> {
  try {
    const meRef = roomRef(code, `players/${uid}`);
    await onDisconnect(meRef).cancel();
    await onDisconnect(roomRef(code, `players/${uid}/online`)).cancel();
    await onDisconnect(roomRef(code, `players/${uid}/lastSeen`)).cancel();
    const players = await get(roomRef(code, 'players'));
    const count = players.exists() ? Object.keys(players.val()).length : 0;
    if (count <= 1) {
      // last one out turns the lights off: delete room, then its index entry
      await remove(roomRef(code));
      await remove(ref(getDb(), `roomIndex/${code}`)).catch(() => undefined);
      return;
    }
    const roles = await get(roomRef(code, 'roles'));
    const val = (roles.val() ?? {}) as Record<string, string>;
    for (const r of Object.keys(val)) if (val[r] === uid) await remove(roomRef(code, `roles/${r}`));
    await remove(meRef);
  } catch {
    /* best effort: stale rooms are cleaned by the scheduled cleanup script */
  }
}

export async function claimRole(code: string, uid: string, role: Role): Promise<boolean> {
  const other: Role = role === 'operator' ? 'expert' : 'operator';
  const otherSnap = await get(roomRef(code, `roles/${other}`));
  if (otherSnap.val() === uid) await remove(roomRef(code, `roles/${other}`));
  const res = await runTransaction(roomRef(code, `roles/${role}`), (cur) => (cur === null || cur === uid ? uid : undefined));
  return res.committed && res.snapshot.val() === uid;
}

export async function releaseRole(code: string, uid: string, role: Role): Promise<void> {
  const snap = await get(roomRef(code, `roles/${role}`));
  if (snap.val() === uid) await remove(roomRef(code, `roles/${role}`));
}

export const setReady = (code: string, uid: string, ready: boolean) => update(roomRef(code, `players/${uid}`), { ready });
export const setConfig = (code: string, tier: number, challenge: Challenge) => set(roomRef(code, 'meta/config'), { tier, challenge });

export const refs = { room: roomRef };
