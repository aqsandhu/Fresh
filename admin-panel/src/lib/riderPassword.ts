// No 0/O, 1/l/I: the password is read out on the phone.
const LETTERS = 'abcdefghjkmnpqrstuvwxyz';
const DIGITS = '23456789';

/** An easy one to say aloud: 5 letters + 4 digits, from the browser's secure random source. */
export function makeRiderPassword(): string {
  const pick = (set: string, count: number) =>
    Array.from(crypto.getRandomValues(new Uint32Array(count)), (n) => set[n % set.length]).join('');
  return pick(LETTERS, 5) + pick(DIGITS, 4);
}
