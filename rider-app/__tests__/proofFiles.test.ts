// Delivery photos that wait are copied out of the camera's cache folder, found
// again (also after iOS moved the app folder) and deleted once uploaded.
const mockFs = {
  documentDirectory: 'file:///app/v1/' as string | null,
  getInfoAsync: jest.fn(),
  makeDirectoryAsync: jest.fn(),
  copyAsync: jest.fn(),
  deleteAsync: jest.fn(),
};
let mockAvailable = true;
jest.mock('expo', () => ({ requireOptionalNativeModule: () => (mockAvailable ? mockFs : null) }));

import { findPhoto, forgetPhoto, keepPhoto } from '../src/services/proofFiles';

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  mockAvailable = true;
  mockFs.documentDirectory = 'file:///app/v1/';
  mockFs.getInfoAsync.mockReset().mockResolvedValue({ exists: true });
  mockFs.makeDirectoryAsync.mockReset().mockRejectedValue(new Error('already there'));
  mockFs.copyAsync.mockReset().mockResolvedValue(undefined);
  mockFs.deleteAsync.mockReset().mockResolvedValue(undefined);
});

it('copies the photo to the app folder', async () => {
  const kept = await keepPhoto('file:///cache/cam.jpg', 'task/1');
  expect(kept).toMatch(/^file:\/\/\/app\/v1\/unsent-photos\/task_1-\d+\.jpg$/);
  expect(mockFs.copyAsync).toHaveBeenCalledWith({ from: 'file:///cache/cam.jpg', to: kept });
});

it('no space or no file module: the original path is used', async () => {
  mockFs.copyAsync.mockRejectedValue(new Error('no space'));
  expect(await keepPhoto('file:///cache/cam.jpg', 't1')).toBe('file:///cache/cam.jpg');
  mockAvailable = false;
  expect(await keepPhoto('file:///cache/cam.jpg', 't1')).toBe('file:///cache/cam.jpg');
  expect(await findPhoto('file:///cache/cam.jpg')).toBe('file:///cache/cam.jpg');
  forgetPhoto('file:///app/v1/unsent-photos/a.jpg');
});

it('finds the copy under the new app folder; says so when it is gone', async () => {
  mockFs.documentDirectory = 'file:///app/v2/';
  expect(await findPhoto('file:///app/v1/unsent-photos/a.jpg')).toBe('file:///app/v2/unsent-photos/a.jpg');
  mockFs.getInfoAsync.mockResolvedValue({ exists: false });
  expect(await findPhoto('file:///app/v1/unsent-photos/a.jpg')).toBeNull();
  mockFs.getInfoAsync.mockRejectedValue(new Error('?'));
  expect(await findPhoto('file:///cache/b.jpg')).toBe('file:///cache/b.jpg');
});

it("deletes our copy only, never the camera's file", () => {
  forgetPhoto('file:///cache/cam.jpg');
  expect(mockFs.deleteAsync).not.toHaveBeenCalled();
  forgetPhoto('file:///app/v1/unsent-photos/a.jpg');
  expect(mockFs.deleteAsync).toHaveBeenCalledWith('file:///app/v1/unsent-photos/a.jpg', { idempotent: true });
});
