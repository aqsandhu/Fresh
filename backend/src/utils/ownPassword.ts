// ============================================================================
// "ENTER YOUR PASSWORD" — a signed-in admin confirms a cash step.
//
// The password is there for the case that someone else sits at an open panel,
// so it may not be guessed without end: PIN_FAIL_THRESHOLD wrong ones and the
// confirmation is locked for a while (config/pinLockout.ts), for this admin
// only and apart from the login. Right passwords are never counted, however
// many riders are waiting to hand in cash.
// ============================================================================

import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { query } from '../config/database';
import { clearPinFailures, getPinLockoutState, passwordLockKey, registerPinFailure } from '../config/pinLockout';
import { errorResponse } from './response';
import logger from './logger';

// One check at a time per admin: guesses sent together would all pass the lock
// before the first wrong one is counted.
const running = new Map<string, Promise<unknown>>();
async function inTurn<T>(key: string, step: () => Promise<T>): Promise<T> {
  const mine = (running.get(key) ?? Promise.resolve()).then(step, step);
  running.set(key, mine);
  try {
    return await mine;
  } finally {
    if (running.get(key) === mine) running.delete(key);
  }
}

type Checked = { ok: true } | { ok: false; lockedUntil: number };

async function check(userId: string, password: string): Promise<Checked> {
  const key = passwordLockKey('admin', `confirm:${userId}`);
  const before = await getPinLockoutState(key);
  if (before.lockedUntil > Date.now()) return { ok: false, lockedUntil: before.lockedUntil };
  const hash = (await query('SELECT password_hash FROM users WHERE id = $1', [userId])).rows[0]?.password_hash;
  if (hash && (await bcrypt.compare(password, hash))) {
    if (before.fails > 0 || before.totalRounds > 0) await clearPinFailures(key);
    return { ok: true };
  }
  const { lockedUntil } = await registerPinFailure(key);
  if (lockedUntil) logger.warn('Too many wrong passwords at a cash confirmation — locked', { adminId: userId });
  return { ok: false, lockedUntil };
}

/** True when the password is the signed-in admin's own; otherwise the refusal is already sent. */
export async function ownPasswordConfirmed(req: Request, res: Response, password: string): Promise<boolean> {
  const userId = req.user?.id;
  const result: Checked = userId ? await inTurn(userId, () => check(userId, password)) : { ok: false, lockedUntil: 0 };
  if (result.ok) return true;
  if (result.lockedUntil) {
    const seconds = Math.max(1, Math.ceil((result.lockedUntil - Date.now()) / 1000));
    res.setHeader('Retry-After', String(seconds));
    errorResponse(res, `Too many wrong passwords. Try again in ${Math.ceil(seconds / 60)} minute(s).`, 429);
  } else {
    errorResponse(res, 'Incorrect password.', 400);
  }
  return false;
}
