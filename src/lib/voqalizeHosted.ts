/**
 * Mount the official Voqalize Hosted website assistant.
 * The publishable key is limited to allowed origins in Voqalize.
 * No Gemini key or self-hosted Cortex process is needed.
 */
export async function installHostedVoqalize(): Promise<void> {
  if (typeof document === 'undefined') return;
  try {
    const response = await fetch('/api/voice/hosted-config', {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    if (!response.ok) return;
    const config: unknown = await response.json();
    if (!config || typeof config !== 'object') return;
    const data = config as { configured?: boolean; key?: unknown };
    if (data.configured !== true ||
        typeof data.key !== 'string' ||
        !/^pk_live_[A-Za-z0-9_-]+$/.test(data.key)) return;
    if (document.querySelector('script[data-attendwise-voqalize]')) return;
    const script = document.createElement('script');
    script.src = 'https://cdn.voqalize.com/sites/site.js';
    script.async = true;
    script.dataset.key = data.key;
    script.dataset.attendwiseVoqalize = 'hosted';
    script.onerror = () => console.error('Unable to load the Voqalize hosted voice widget.');
    document.body.appendChild(script);
  } catch (error) {
    console.warn('Voqalize hosted widget unavailable:', error);
  }
}
