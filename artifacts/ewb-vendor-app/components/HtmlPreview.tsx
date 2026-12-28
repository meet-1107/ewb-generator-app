import React from 'react';
import { WebView } from 'react-native-webview';

/**
 * A printable page shown on screen (lib/documents previewHtml): fitted to the screen's width, pinch to
 * zoom. No scripts run and it never navigates away. The web app uses HtmlPreview.web.tsx.
 */
export function HtmlPreview({ html, background }: { html: string; background: string; /** For the web only; on the phone it is pinched. */ maxZoom?: number }) {
  return (
    <WebView
      source={{ html }}
      javaScriptEnabled={false}
      // The page is laid out for print; the phone's font size must not enlarge it here either.
      textZoom={100}
      scalesPageToFit
      setBuiltInZoomControls
      setDisplayZoomControls={false}
      onShouldStartLoadWithRequest={(request) => request.url === 'about:blank' || request.url.startsWith('data:')}
      style={{ flex: 1, backgroundColor: background }}
    />
  );
}
