import * as ImagePicker from 'expo-image-picker';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { PHOTO_SIZE } from '@/lib/product-photos';

export type PickedPhoto = { uri: string } | { error: 'denied' | 'failed' } | null;

/**
 * A product photo from the camera or the gallery, cropped by the user and made small: at most PHOTO_SIZE
 * pixels on its longest side, as a JPEG data URI (about 40 KB). Null when the user backs out.
 */
export async function pickProductPhoto(source: 'camera' | 'library'): Promise<PickedPhoto> {
  try {
    if (source === 'camera') {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) return { error: 'denied' };
    }
    const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], allowsEditing: true, quality: 1 };
    const result = source === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
    const asset = result.canceled ? null : result.assets[0];
    if (!asset) return null;
    const wide = asset.width >= asset.height;
    const longest = Math.max(asset.width, asset.height);
    const resize = longest > PHOTO_SIZE ? [{ resize: wide ? { width: PHOTO_SIZE } : { height: PHOTO_SIZE } }] : [];
    const small = await manipulateAsync(asset.uri, resize, { compress: 0.7, format: SaveFormat.JPEG, base64: true });
    return small.base64 ? { uri: `data:image/jpeg;base64,${small.base64}` } : { error: 'failed' };
  } catch {
    return { error: 'failed' };
  }
}
