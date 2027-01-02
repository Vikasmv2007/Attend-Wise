# Voqalize Hosted Voice for AttendWise

AttendWise uses the **Voqalize Hosted** website agent. It does not require a
`GEMINI_API_KEY`, a separate Python brain, or a server-side secret for the
hosted voice widget.

## Activate the hosted agent

1. Sign in to https://app.voqalize.com and create a **Hosted** agent for
   `https://attendwise-tau.vercel.app`. A hosted agent requires a selected
   character and has an associated publishable `pk_live_...` site key.
2. Voqalize automatically publishes a starter knowledge version. Review and
   teach the agent as needed via its Hosted workflow.
3. In Vercel, open the **attendwise** project, add
   `VOQALIZE_HOSTED_PUBLIC_KEY=pk_live_...` as a **Production** environment
   variable, and redeploy the production project.
4. Open https://attendwise-tau.vercel.app. Voqalize's official
   `https://cdn.voqalize.com/sites/site.js` creates the voice button.
   Allow microphone access and start a call.

AttendWise exposes a public `GET /api/voice/hosted-config` endpoint returning
only the **publishable** key. The script is loaded only when that key is set,
so the site remains usable when the hosted agent is not yet activated.

## Important scope

The Hosted agent is Voqalize-operated and can answer from its published
website knowledge. It **does not automatically gain access to a signed-in
student's private attendance records, timetable, or actions**. Those require a
separately designed, authorized integration / proven website tools and testing.
Do not put private API credentials or student data into the public site key.

Legacy files `voqalize/brain.py`, `src/components/BuiltInVoicePanel.tsx`
and `src/components/VoqalizeVoicePanel.tsx` remain in the repository for
reference, but the app no longer mounts the Gemini/Groq BuiltInVoicePanel.
The new hosted voice entry point is the official Voqalize site button.

References:
- https://docs.voqalize.com/hosted/first-call/
- https://docs.voqalize.com/hosted/security/
