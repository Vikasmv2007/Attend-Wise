# Deploy AttendWise + Voqalize to Vercel

The Vite frontend is built to `dist/`. The Express API is exposed through the Vercel Function `api/[...path].ts`; the development-only `server.ts` must not be used as a production listener.

## Vercel environment variables (Production)

Set these in Vercel project Settings > Environment Variables (do not commit values):

- `VOQALIZE_AGENT_ID` — agent ID
- `VOQALIZE_AGENT_SECRET` — Voqalize server-side `sk_` key
- `VOQALIZE_CORTEX_URL` — websocket URL if using self-hosted Cortex
- `GEMINI_API_KEY` or `GROQ_API_KEY` — for AI features
- `SESSION_SECRET` — at least 16 random characters, needed to validate demo sign-in tokens across serverless instances
- Configure Firebase Admin credentials and persistent SQL storage as required by `src/lib/firebase-admin.ts` and `src/db/index.ts`.

## Voice brain hosting

Vercel Functions cannot run the persistent `voqalize/brain.py` Cortex WebSocket worker. Deploy this separately as an always-on Python process (or configure a Voqalize Hosted brain). The existing custom attendance-specific tools are implemented in `voqalize/brain.py` and require the Cortex worker.

## Verification

1. Verify `/api/health` responds with `{"status":"ok"}`.
2. Log into AttendWise, open Voice, and check backend status.
3. Verify `/api/voice/start` using an authenticated account and a connected brain.
4. Validate microphone permissions and spoken responses on HTTPS.
5. Add the Vercel domain to Firebase Authentication authorized domains.

Note: Public deployment access does not waive application sign-in; credentials are never stored in Git.
