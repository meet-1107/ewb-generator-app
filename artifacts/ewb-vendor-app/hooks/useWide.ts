import { Platform, useWindowDimensions } from 'react-native';

/** From this width a web page is laid out for a computer: two columns, and sheets as dialogs in the middle. */
const WIDE = 900;

/** A computer's screen (the web app only; phones and tablets keep the phone layout). */
export function useWide() {
  const { width } = useWindowDimensions();
  return Platform.OS === 'web' && width >= WIDE;
}
