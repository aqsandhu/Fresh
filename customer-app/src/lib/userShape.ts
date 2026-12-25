import type { User } from '@app-types';

/**
 * The server calls the name `full_name`; parts of the app read `fullName`.
 * Every user that enters the app goes through here, so both are always there —
 * a new customer's own name used to show as "User" on the profile.
 */
export function toAppUser<T extends Partial<User>>(raw: T): T {
  const name = [raw.fullName, raw.full_name, raw.name].find((n) => typeof n === 'string' && n.trim())?.trim();
  const picture = raw.avatarUrl || (raw as { avatar_url?: string }).avatar_url || raw.avatar;
  return {
    ...raw,
    ...(name ? { fullName: name, full_name: name } : {}),
    ...(picture ? { avatarUrl: picture } : {}),
  };
}
