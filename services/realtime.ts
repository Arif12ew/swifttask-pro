import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { DatabaseSync } from 'node:sqlite';
import { generateToken, hashToken } from '../server/crypto.ts';
import { runAssistantReasoning, runTrainingTutorComprehension } from './aiService.ts';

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

      ws.on('message', async (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as { event?: string; payload?: Record<string, unknown> };
          if (msg.event === 'ping') {
            ws.send(JSON.stringify({ event: 'pong', payload: { ts: Date.now() } }));
          } else if (msg.event === 'android:heartbeat' && client.clientType === 'android' && client.deviceId) {
            db.prepare(`UPDATE device_registrations SET status = 'online', last_seen_at = datetime('now') WHERE id = ?`).run(client.deviceId);
          } else if (msg.event === 'emergency_stop' && client.clientType === 'android') {
            db.prepare(`UPDATE permissions SET emergency_stop = 1, updated_at = datetime('now') WHERE owner_id = ? AND scope_level = 'global'`).run(
              client.userId
            );
            this.broadcastToUser(client.userId, 'permission:emergency_stop', { active: true, source: 'android' });
            ws.send(JSON.stringify({
              event: 'assistant:reply',
              payload: {
                understood: true,
                reply: 'Emergency Stop চালু করা হয়েছে। সব অটোমেশন বন্ধ করা হয়েছে।',
                scope: 'training_only',
              },
            }));
          } else if (msg.event === 'training:start' && client.clientType === 'android') {
            const payload = msg.payload || {};
            const sessionId = `tsess_${generateToken(6)}`;
            const name = typeof payload.name === 'string' && payload.name.trim()
              ? payload.name.trim().slice(0, 120)
              : 'Phone Live Training';
            const targetApp = typeof payload.target_app === 'string' && payload.target_app.trim()
              ? payload.target_app.trim().slice(0, 80)
              : 'Phone Home / All Apps';
            const targetPlatform = typeof payload.target_platform === 'string' && payload.target_platform.trim()
              ? payload.target_platform.trim().slice(0, 40)
              : 'phone_screen';

            db.prepare(`
              INSERT INTO training_sessions (id, owner_id, name, target_app, target_platform, status)
              VALUES (?, ?, ?, ?, ?, 'recording')
            `).run(sessionId, client.userId, name, targetApp, targetPlatform);

            ws.send(JSON.stringify({
              event: 'training:started',
              payload: { sessionId, name, targetApp, targetPlatform },
            }));
            this.broadcastToUser(client.userId, 'training:session_started', {
              sessionId,
              name,
              targetApp,
              targetPlatform,
              source: 'android',
            });
          } else if (msg.event === 'training:stop' && client.clientType === 'android') {
            const requestedId = typeof msg.payload?.sessionId === 'string' ? msg.payload.sessionId.trim() : '';
            if (requestedId) {
              db.prepare(`UPDATE training_sessions SET status = 'completed', ended_at = datetime('now') WHERE id = ? AND owner_id = ?`).run(
                requestedId,
                client.userId
              );
            }
            ws.send(JSON.stringify({ event: 'training:stopped', payload: { sessionId: requestedId } }));
          } else if (msg.event === 'assistant:ask' && client.clientType === 'android') {
            const payload = msg.payload || {};
            const question = typeof payload.question === 'string' ? payload.question.trim() : '';
            const preferredLang = payload.preferred_lang === 'en-US' ? 'en-US' : 'bn-BD';
            let sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';

            if (!sessionId) {
              const latest = db
                .prepare(`SELECT id FROM training_sessions WHERE owner_id = ? AND status = 'recording' ORDER BY started_at DESC LIMIT 1`)
                .get(client.userId) as { id: string } | undefined;
              sessionId = latest?.id || '';
            }

            if (sessionId) {
              const sess = db
                .prepare(`SELECT id, name, target_app, target_platform FROM training_sessions WHERE id = ? AND owner_id = ?`)
                .get(sessionId, client.userId) as
                | { id: string; name: string; target_app: string; target_platform: string }
                | undefined;

              if (sess) {
                const events = db
                  .prepare(`SELECT seq, spoken_instruction, screen_state, action_type, element_selector FROM training_events WHERE session_id = ? ORDER BY seq ASC`)
                  .all(sessionId) as Array<{
                  seq: number;
                  spoken_instruction: string | null;
                  screen_state: string;
                  action_type: string;
                  element_selector: string | null;
                }>;

                const tutorRes = await runTrainingTutorComprehension(db, client.userId, {
                  sessionName: sess.name,
                  targetApp: sess.target_app,
                  targetPlatform: sess.target_platform,
                  events,
                  question: question || 'তুমি কি বুঝতে পেরেছ?',
                  screenContext: typeof payload.screen_context === 'string' ? payload.screen_context : 'android_overlay',
                  preferredLang,
                });

                ws.send(JSON.stringify({
                  event: 'assistant:reply',
                  payload: { ...tutorRes, sessionId },
                }));
                return;
              }
            }

            const reasoning = await runAssistantReasoning(
              db,
              client.userId,
              question || 'তুমি কি আমার কথা শুনতে পাচ্ছ?',
              'Android Phone Overlay Session'
            );
            ws.send(JSON.stringify({
              event: 'assistant:reply',
              payload: {
                understood: true,
                reply: reasoning.reply,
                usedExternalAi: reasoning.usedExternalAi,
                scope: 'training_only',
              },
            }));
          } else if (
            (msg.event === 'training:event' || msg.event === 'screen:observation') &&
            client.clientType === 'android' &&
            msg.payload
          ) {
            const payload = msg.payload;
            this.broadcastToUser(client.userId, 'screen:observation', {
              deviceId: client.deviceId || 'android-companion',
              packageName: String(payload.packageName || ''),
              screen_state: String(payload.screen_state || 'unknown_screen'),
              action_type: String(payload.action_type || 'screen_state_detection'),
              element_selector: payload.element_selector ? String(payload.element_selector) : '',
              spoken_instruction: payload.spoken_instruction ? String(payload.spoken_instruction) : null,
              timestamp_ms: Number(payload.timestamp_ms || Date.now()),
            });

            let sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
            if (!sessionId) {
              const activeSess = db
                .prepare(`SELECT id FROM training_sessions WHERE owner_id = ? AND status = 'recording' ORDER BY started_at DESC LIMIT 1`)
                .get(client.userId) as { id: string } | undefined;
              sessionId = activeSess?.id || '';
            }
            if (sessionId) {
              const sess = db
                .prepare(`SELECT id FROM training_sessions WHERE id = ? AND owner_id = ? AND status = 'recording'`)
                .get(sessionId, client.userId) as { id: string } | undefined;
              if (sess) {
                const maxSeq = db
                  .prepare(`SELECT COALESCE(MAX(seq), 0) as maxSeq FROM training_events WHERE session_id = ?`)
                  .get(sessionId) as { maxSeq: number };
                const nextSeq = (maxSeq?.maxSeq || 0) + 1;
                const eventId = `tev_${Date.now()}_${nextSeq}`;
                const screenState = String(payload.screen_state || 'android_screen').slice(0, 200);
                const actionType = String(payload.action_type || 'element_recognition').slice(0, 80);
                const selector = payload.element_selector ? String(payload.element_selector).slice(0, 300) : null;
                const spoken = payload.spoken_instruction ? String(payload.spoken_instruction).slice(0, 1000) : null;
                db.prepare(`
                  INSERT INTO training_events (id, session_id, seq, timestamp_ms, spoken_instruction, screen_state, action_type, element_selector, resulting_state)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                `).run(eventId, sessionId, nextSeq, Number(payload.timestamp_ms || Date.now()), spoken, screenState, actionType, selector, `${screenState}_observed`);

                const savedEvent = db.prepare(`SELECT * FROM training_events WHERE id = ?`).get(eventId);
                this.broadcastToUser(client.userId, 'training:event', { sessionId, event: savedEvent });
              }
            }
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

  close() {
    for (const c of this.clients) {
      try {
        c.ws.terminate();
      } catch {
        // Ignore
      }
    }
    this.clients.clear();
    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
  }
}

export const realtimeHub = new RealtimeHub();
