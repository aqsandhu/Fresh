import * as ImageManipulator from 'expo-image-manipulator';

/** Longest side of a photo that is sent up. A phone camera's full picture is 4-12 MB. */
const MAX_SIDE = 1280;

/** The resize step for a photo of this size ([] = small enough, or size unknown). */
export function shrinkStep(width: number, height: number): ImageManipulator.Action[] {
  if (Math.max(width, height) <= MAX_SIDE) return [];
  return [{ resize: width >= height ? { width: MAX_SIDE } : { height: MAX_SIDE } }];
}

/** A copy that uploads on a weak signal: at most 1280 px, JPEG, turned the right way up. */
export async function shrinkDoorPhoto(photo: { uri: string; width: number; height: number }): Promise<string> {
  const result = await ImageManipulator.manipulateAsync(photo.uri, shrinkStep(photo.width, photo.height), {
    compress: 0.8,
    format: ImageManipulator.SaveFormat.JPEG,
  });
  return result.uri;
}
