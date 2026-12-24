'use strict';

const http = require('http');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT || 8080);
const MAX_PEERS_PER_ROOM = Number(process.env.MAX_PEERS_PER_ROOM || 2);
const HEARTBEAT_MS = 25000;
const MAX_ROOM_LEN = 32;
const MAX_NAME_LEN = 32;

// Optional ICE servers override via environment variables (never hardcode TURN secrets in the app).
function buildIceServers() {
  const servers = [
    { urls: process.env.STUN_URL || 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' },
  ];

  if (process.env.TURN_URL && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
    servers.push({
      urls: process.env.TURN_URL.split(',').map((s) => s.trim()).filter(Boolean),
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_CREDENTIAL,
    });
  }

  return servers;
}

/** @type {Map<string, Map<string, { ws: WebSocket, name: string, peerId: string }>>} */
const rooms = new Map();

function normalizeRoom(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, MAX_ROOM_LEN);
}

function sanitizeName(raw) {
  if (typeof raw !== 'string') return 'Player';
  const cleaned = raw.trim().replace(/[\r\n\t]/g, ' ').slice(0, MAX_NAME_LEN);
  return cleaned || 'Player';
}

function sendJson(ws, obj) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

function removeFromRoom(peer) {
  if (!peer.roomId) return;
  const room = rooms.get(peer.roomId);
  if (!room) {
    peer.roomId = null;
    return;
  }

  room.delete(peer.peerId);
  for (const other of room.values()) {
    sendJson(other.ws, { type: 'peer_left', peerId: peer.peerId });
  }

  if (room.size === 0) {
    rooms.delete(peer.roomId);
  }
  peer.roomId = null;
}

const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/') {
    let totalPeers = 0;
    for (const room of rooms.values()) totalPeers += room.size;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, peers: totalPeers }));
    return;
  }
  res.writeHead(404);
  res.end('Not found');
});

const wss = new WebSocketServer({
  server,
  maxPayload: 64 * 1024, // 64 KB max per signaling message (SDP/ICE only)
});

wss.on('connection', (ws) => {
  ws._isAlive = true;
  const peer = {
    ws,
    peerId: crypto.randomBytes(8).toString('hex'),
    name: 'Player',
    roomId: null,
  };

  ws.on('pong', () => {
    ws._isAlive = true;
  });

  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString('utf8'));
    } catch {
      sendJson(ws, { type: 'error', code: 'bad_json', message: 'Invalid JSON payload' });
      return;
    }

    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'ping': {
        sendJson(ws, { type: 'pong', ts: Date.now() });
        break;
      }

      case 'join': {
        const roomId = normalizeRoom(msg.room);
        if (!roomId || roomId.length < 3) {
          sendJson(ws, {
            type: 'error',
            code: 'invalid_room',
            message: 'Room code must be at least 3 letters/numbers.',
          });
          return;
        }

        // Leave previous room if rejoining.
        removeFromRoom(peer);

        let room = rooms.get(roomId);
        if (!room) {
          room = new Map();
          rooms.set(roomId, room);
        }

        if (room.size >= MAX_PEERS_PER_ROOM) {
          sendJson(ws, {
            type: 'error',
            code: 'room_full',
            message: `Room ${roomId} is full (max ${MAX_PEERS_PER_ROOM} players).`,
          });
          return;
        }

        peer.name = sanitizeName(msg.name);
        peer.roomId = roomId;

        const existingPeers = Array.from(room.values()).map((p) => ({
          peerId: p.peerId,
          name: p.name,
        }));

        room.set(peer.peerId, peer);

        // Inform the joining peer (it waits for offer -> zero SDP glare).
        sendJson(ws, {
          type: 'joined',
          room: roomId,
          peerId: peer.peerId,
          peers: existingPeers,
          iceServers: buildIceServers(),
        });

        // Inform existing peer(s) to initiate WebRTC offer toward the newcomer.
        for (const other of room.values()) {
          if (other.peerId === peer.peerId) continue;
          sendJson(other.ws, {
            type: 'peer_joined',
            peerId: peer.peerId,
            name: peer.name,
            initiator: true,
          });
        }
        break;
      }

      case 'signal': {
        if (!peer.roomId) return;
        const room = rooms.get(peer.roomId);
        if (!room) return;

        const targetId = typeof msg.to === 'string' ? msg.to : '';
        if (targetId) {
          const target = room.get(targetId);
          if (target) {
            sendJson(target.ws, {
              type: 'signal',
              from: peer.peerId,
              payload: msg.payload,
            });
          }
        } else {
          // Convenience broadcast for 2-peer rooms when "to" is omitted.
          for (const other of room.values()) {
            if (other.peerId === peer.peerId) continue;
            sendJson(other.ws, {
              type: 'signal',
              from: peer.peerId,
              payload: msg.payload,
            });
          }
        }
        break;
      }

      case 'leave': {
        removeFromRoom(peer);
        sendJson(ws, { type: 'left' });
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', () => removeFromRoom(peer));
  ws.on('error', () => removeFromRoom(peer));
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws._isAlive === false) {
      ws.terminate();
      continue;
    }
    ws._isAlive = false;
    ws.ping();
  }
}, HEARTBEAT_MS);

wss.on('close', () => clearInterval(heartbeat));

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Signaling] Listening on http://0.0.0.0:${PORT} (ws://localhost:${PORT})`);
});
