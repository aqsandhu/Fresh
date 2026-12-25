// A sign-out the server did not hear about is finished later, as the customer
// who signed out — never with the session of whoever is signed in by then.
import axios from 'axios';
import * as SecureStore from 'expo-secure-store';
import { finishPendingSignOut, rememberPendingSignOut } from '@/lib/pendingSignOut';

const disk: Record<string, string> = {};
const post = jest.spyOn(axios, 'post');
const answer = (status?: number) =>
  Object.assign(new Error('x'), { isAxiosError: true, ...(status ? { response: { status } } : {}) });

beforeEach(() => {
  Object.keys(disk).forEach((k) => delete disk[k]);
  (SecureStore.setItemAsync as jest.Mock).mockImplementation(async (k: string, v: string) => void (disk[k] = v));
  (SecureStore.getItemAsync as jest.Mock).mockImplementation(async (k: string) => disk[k] ?? null);
  (SecureStore.deleteItemAsync as jest.Mock).mockImplementation(async (k: string) => void delete disk[k]);
  post.mockReset();
});

it('nothing owed → nothing sent', async () => {
  await rememberPendingSignOut({});
  await expect(finishPendingSignOut()).resolves.toBe(true);
  expect(post).not.toHaveBeenCalled();
});

it('kept while the server is away, sent once when it is back, then forgotten', async () => {
  const details = { refreshToken: 'r1', pushToken: 'ExponentPushToken[x]' };
  await rememberPendingSignOut(details);
  for (const away of [undefined, 503, 429]) {
    post.mockRejectedValueOnce(answer(away));
    await expect(finishPendingSignOut()).resolves.toBe(false);
  }
  post.mockResolvedValue({ data: { success: true } });
  await expect(Promise.all([finishPendingSignOut(), finishPendingSignOut()])).resolves.toEqual([true, true]);
  expect(post).toHaveBeenCalledTimes(4);
  const [url, body, config] = post.mock.calls[3];
  expect(url).toMatch(/\/auth\/logout$/);
  expect(body).toEqual(details);
  expect(config?.headers).toBeUndefined(); // no session of the next person
  await finishPendingSignOut();
  expect(post).toHaveBeenCalledTimes(4);
});

it('a clear refusal (the session is long gone) is not repeated for ever', async () => {
  await rememberPendingSignOut({ refreshToken: 'r1' });
  post.mockRejectedValueOnce(answer(400));
  await expect(finishPendingSignOut()).resolves.toBe(true);
});
