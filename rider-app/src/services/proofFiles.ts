import { requireOptionalNativeModule } from 'expo';

/**
 * Delivery photos waiting on the phone. The camera leaves its picture in the
 * cache folder, which Android empties when the phone runs low on space — so a
 * photo that has to wait is copied to the app's own folder and deleted once
 * the server has it.
 *
 * The file module ships inside `expo` itself (it is a dependency of the expo
 * package), hence no extra package. Where it is missing the photo simply stays
 * where the camera put it.
 */
interface FileModule {
  documentDirectory: string | null;
  getInfoAsync(uri: string, options: object): Promise<{ exists: boolean } | undefined>;
  makeDirectoryAsync(uri: string, options: { intermediates: boolean }): Promise<void>;
  copyAsync(options: { from: string; to: string }): Promise<void>;
  deleteAsync(uri: string, options: { idempotent: boolean }): Promise<void>;
}

const FOLDER = 'unsent-photos/';
const files = (): FileModule | null => requireOptionalNativeModule<FileModule>('ExponentFileSystem');

/** iOS moves the app folder at an update: find our copy under today's path. */
const currentUri = (uri: string): string => {
  const at = uri.lastIndexOf(FOLDER);
  const base = files()?.documentDirectory;
  return at >= 0 && base ? `${base}${uri.slice(at)}` : uri;
};

/** Copy the photo to a safe place. Returns the original path if that fails. */
export const keepPhoto = async (uri: string, name: string): Promise<string> => {
  const fs = files();
  if (!fs?.documentDirectory) return uri;
  const folder = `${fs.documentDirectory}${FOLDER}`;
  const to = `${folder}${name.replace(/[^\w-]/g, '_')}-${Date.now()}.jpg`;
  try {
    await fs.makeDirectoryAsync(folder, { intermediates: true }).catch(() => undefined);
    await fs.copyAsync({ from: uri, to });
    return to;
  } catch (error) {
    console.warn('[ProofFiles] copy failed, using the original:', error);
    return uri;
  }
};

/** The path to upload from, or null when the file is certainly gone. */
export const findPhoto = async (uri: string): Promise<string | null> => {
  const path = currentUri(uri);
  try {
    const info = await files()?.getInfoAsync(path, {});
    return info?.exists === false ? null : path;
  } catch {
    return path; // cannot tell — let the upload try
  }
};

/** Delete our copy (never the camera's own file). */
export const forgetPhoto = (uri: string): void => {
  if (!uri.includes(FOLDER)) return;
  files()?.deleteAsync(currentUri(uri), { idempotent: true })?.catch(() => undefined);
};
