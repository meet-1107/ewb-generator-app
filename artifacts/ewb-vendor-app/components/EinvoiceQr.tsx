import React from 'react';
import { Image, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { qrPath } from '@/lib/ewb-sheet';
import { einvoiceQrUri } from '@/lib/einvoice';
import type { InvoiceEinvoice } from '@/lib/domain';

/** The e-invoice's signed QR code: the provider's picture of it, else drawn from its content. */
export function EinvoiceQr({ einvoice, size = 120 }: { einvoice: InvoiceEinvoice; size?: number }) {
  const uri = einvoiceQrUri(einvoice.qrImage);
  if (uri) return <Image source={{ uri }} style={{ width: size, height: size }} resizeMode="contain" accessibilityLabel="E-invoice QR code" />;
  if (!einvoice.signedQr) return null;
  let qr: { size: number; d: string };
  try {
    qr = qrPath(einvoice.signedQr, 'L');
  } catch {
    return null;
  }
  const quiet = 2;
  return (
    <View accessibilityLabel="E-invoice QR code">
      <Svg width={size} height={size} viewBox={`${-quiet} ${-quiet} ${qr.size + quiet * 2} ${qr.size + quiet * 2}`}>
        <Rect x={-quiet} y={-quiet} width={qr.size + quiet * 2} height={qr.size + quiet * 2} fill="#ffffff" />
        <Path d={qr.d} fill="#000000" />
      </Svg>
    </View>
  );
}
