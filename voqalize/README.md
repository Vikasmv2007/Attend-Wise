# Voqalize Self-Hosted Brain for AttendWise

AttendWise's browser voice panel and secure `/api/voice/start` server route are already wired up.

## 1. Create the agent in Voqalize Console
1. Sign in at `https://app.voqalize.com` and create an agent.
2. On **Overview**, set it to connect through **Cortex**.
3. On the **Connect** tab, create a secret key (`sk_live_...`). Copy:
   - **Agent ID** (`VOQALIZE_AGENT_ID`)
   - **Secret key** (`VOQALIZE_AGENT_SECRET`) — shown only once
   - **Cortex URL** (`VOQALIZE_CORTEX_URL`)

## 2. Add secrets to AttendWise
Set these server-side environment variables (never with a `VITE_` prefix):
- `VOQALIZE_AGENT_ID`
- `VOQALIZE_AGENT_SECRET`
- `VOQALIZE_CORTEX_URL` (optional for the Node server, required for `brain.py`)

## 3. Run the Python brain (Python 3.12+)
Because the app server runs Node.js, run this Python brain locally or on your server while testing calls:

```bash
pip install -r voqalize/requirements.txt
export GEMINI_API_KEY="your-gemini-key"
export VOQALIZE_AGENT_SECRET="sk_live_..."
export VOQALIZE_CORTEX_URL="wss://..."
python voqalize/brain.py
```

Leave `brain.py` running, click the **Voice** button in AttendWise's header, and press **Start Voice Call**.
