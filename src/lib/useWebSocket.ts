import { useEffect, useRef, useState } from 'react';
import { getAuthToken } from './api';

export interface WsMessage {
  event: string;
  payload: unknown;
  timestamp?: string;
}

export function usePlatformWebSocket(
  enabled: boolean,
  onEvent: (msg: WsMessage) => void
) {
  const [connected, setConnected] = useState(false);
  const [androidOnline, setAndroidOnline] = useState(false);
  const callbackRef = useRef(onEvent);
  callbackRef.current = onEvent;

  useEffect(() => {
    if (!enabled) return;
    const token = getAuthToken();
    if (!token) return;

    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let disposed = false;
    let attempt = 0;

    const connect = () => {
      if (disposed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws?client=web&token=${encodeURIComponent(token)}`;
      ws = new WebSocket(url);

      ws.onopen = () => {
        attempt = 0;
        setConnected(true);
        pingTimer = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: 'ping' }));
          }
        }, 25_000);
      };

      ws.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(evt.data) as WsMessage;
          if (parsed.event === 'connected' && typeof parsed.payload === 'object' && parsed.payload !== null) {
            const p = parsed.payload as { androidConnected?: boolean };
            if (typeof p.androidConnected === 'boolean') {
              setAndroidOnline(p.androidConnected);
            }
          }
          if (parsed.event === 'device:status' && typeof parsed.payload === 'object' && parsed.payload !== null) {
            const p = parsed.payload as { status?: string };
            setAndroidOnline(p.status === 'online');
          }
          callbackRef.current(parsed);
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        setConnected(false);
        if (pingTimer) clearInterval(pingTimer);
        if (!disposed) {
          const backoff = Math.min(15_000, 1000 * Math.pow(1.6, attempt));
          attempt += 1;
          reconnectTimer = setTimeout(connect, backoff);
        }
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      ws?.close();
    };
  }, [enabled]);

  return { connected, androidOnline };
}
