import React from 'react';
import type { ColorValue } from 'react-native';
import Svg, { Path, Polyline } from 'react-native-svg';

/** E-invoice: a document with a tick (the IRN is the portal's stamp), drawn like the app's Feather icons. */
export function EinvoiceIcon({ size = 21, color }: { size?: number; color: ColorValue }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <Polyline points="14 2 14 8 20 8" />
      <Polyline points="9 15 11 17 15 13" />
    </Svg>
  );
}
