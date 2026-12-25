/**
 * Forgot PIN: the new PIN IS saved, only the sign-in after it did not get
 * through. Trying the whole step again would answer "verification expired".
 */
export class PinSavedError extends Error {
  constructor(reason: string) {
    super(`Your PIN was changed. Enter your new PIN to sign in. (${reason})`);
    this.name = 'PinSavedError';
  }
}
