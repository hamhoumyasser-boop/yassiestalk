# Signaling Server (Room-Code Pairing)

Ultra-lightweight WebSocket server for pairing two PCs using a short room code (e.g. `ABCD-1234`).
Zero audio, video, or chat passes through this server — all media and chat go directly P2P over encrypted WebRTC (`DTLS-SRTP`).

## Run locally (testing / LAN)
```powershell
npm install
npm start
```
Default URL: `ws://localhost:8080` (Health check: `http://localhost:8080/health`).

## Free hosting (over the Internet)
You can deploy this folder to any free Node.js WebSocket host (e.g. Render, Railway, Fly.io):
- Start command: `npm start`
- Environment variables (optional):
  - `PORT` (auto-assigned by host)
  - `MAX_PEERS_PER_ROOM` (default `2`)
  - `STUN_URL` (default `stun:stun.cloudflare.com:3478`)
  - `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL` (optional fallback if a strict ISP CGNAT blocks direct P2P)

Then paste your deployed `wss://your-app.onrender.com` URL into the app's **Server** setting on both PCs.
