import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { DatabaseSync } from 'node:sqlite';
import { hashToken } from '../server/crypto.ts';

interface AuthenticatedClient {
  ws: WebSocket;
  userId: string;
  clientType: 'web' | 'android';
  deviceId?: string;
}

class RealtimeHub {
  private wss: WebSocketServer | null = null;
  private clients = new Set<AuthenticatedClient>();

  attach(server: HttpServer, db: DatabaseSync) {
    if (this.wss) return;
    this.wss = new WebSocketServer({ server, path: '/ws' });

    this.wss.on('connection', (ws, req) => {
      const url = new URL(req.url || '/ws', 'http://localhost');
      const token = url.searchParams.get('token');
      const clientType = url.searchParams.get('client') === 'android' ? 'android' : 'web';
      const deviceId = url.searchParams.get('deviceId') || undefined;

      if (!token) {
        ws.close(4001, 'Authentication token required');
        return;
      }

      const tokenHash = hashToken(token);
      const session = db
        .prepare(
          `SELECT user_id FROM user_sessions WHERE token_hash = ? AND datetime(expires_at) > datetime('now')`
        )
        .get(tokenHash) as { user_id: string } | undefined;

      let resolvedUserId = session?.user_id;

      // Also support registered Android device token authentication
      if (!resolvedUserId && clientType === 'android' && deviceId) {
        const device = db
          .prepare(`SELECT owner_id FROM device_registrations WHERE id = ? AND auth_token_hash = ?`)
          .get(deviceId, tokenHash) as { owner_id: string } | undefined;
        if (device) {
          resolvedUserId = device.owner_id;
          db.prepare(`UPDATE device_registrations SET status = 'online', last_seen_at = datetime('now') WHERE id = ?`).run(deviceId);
        }
      }

      if (!resolvedUserId) {
        ws.close(4003, 'Invalid or expired session token');
        return;
      }

      const client: AuthenticatedClient = {
        ws,
        userId: resolvedUserId,
        clientType,
        deviceId,
      };
      this.clients.add(client);

      if (clientType === 'android') {
        this.broadcastToUser(resolvedUserId, 'device:status', {
          deviceId: deviceId || 'android-companion',
          status: 'online',
          timestamp: new Date().toISOString(),
        });
      }

      ws.send(
        JSON.stringify({
          event: 'connected',
          payload: {
            clientType,
            androidConnected: this.isAndroidOnline(resolvedUserId),
            serverTime: new Date().toISOString(),
          },
        })
      );

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as { event?: string; payload?: Record<string, unknown> };
          if (msg.event === 'ping') {
            ws.send(JSON.stringify({ event: 'pong', payload: { ts: Date.now() } }));
          } else if (msg.event === 'android:heartbeat' && client.clientType === 'android' && client.deviceId) {
            db.prepare(`UPDATE device_registrations SET status = 'online', last_seen_at = datetime('now') WHERE id = ?`).run(client.deviceId);
          }
        } catch {
          // Ignore malformed frame safely
        }
      });

      ws.on('close', () => {
        this.clients.delete(client);
        if (client.clientType === 'android' && client.deviceId) {
          db.prepare(`UPDATE device_registrations SET status = 'offline', last_seen_at = datetime('now') WHERE id = ?`).run(client.deviceId);
          this.broadcastToUser(client.userId, 'device:status', {
            deviceId: client.deviceId,
            status: 'offline',
            timestamp: new Date().toISOString(),
          });
        }
      });
    });
  }

  isAndroidOnline(userId: string): boolean {
    for (const c of this.clients) {
      if (c.userId === userId && c.clientType === 'android' && c.ws.readyState === WebSocket.OPEN) {
        return true;
      }
    }
    return false;
  }

  broadcastToUser(userId: string, event: string, payload: unknown) {
    const frame = JSON.stringify({ event, payload, timestamp: new Date().toISOString() });
    for (const c of this.clients) {
      if (c.userId === userId && c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(frame);
      }
    }
  }
}

export const realtimeHub = new RealtimeHub();
