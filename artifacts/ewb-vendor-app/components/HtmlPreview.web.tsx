import React, { useState } from 'react';
import { View } from 'react-native';

/**
 * Web app: the page in a sandboxed frame (no scripts), zoomed to the frame's width. A viewport tag does
 * nothing inside a frame, so the sheet's width is read from it and the page zoomed instead.
 */
export function HtmlPreview({ html, background, maxZoom = 1 }: { html: string; background: string; /** Above 1 the page grows with a frame wider than it, up to this. */ maxZoom?: number }) {
  const [width, setWidth] = useState(0);
  const sheet = Number(/name="viewport" content="width=(\d+)"/.exec(html)?.[1] ?? 840);
  const zoom = width ? Math.min(maxZoom, width / sheet) : 1;
  const doc = html.replace('</style>', `  html { zoom: ${zoom.toFixed(3)}; }\n  </style>`);
  return (
    <View style={{ flex: 1, backgroundColor: background }} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {width ? React.createElement('iframe', { srcDoc: doc, sandbox: '', title: 'Invoice preview', style: { border: 0, width: '100%', height: '100%', display: 'block' } }) : null}
    </View>
  );
}
