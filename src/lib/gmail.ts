export interface ScannedEmailItem {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  date: string;
  isoDate: string;
  snippet: string;
  bodyExcerpt: string;
  links: string[];
}

export class GmailAuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.name = 'GmailAuthError';
    this.status = status;
  }
}

interface GmailHeader {
  name?: string;
  value?: string;
}

interface GmailMessagePart {
  mimeType?: string;
  filename?: string;
  body?: {
    data?: string;
    size?: number;
  };
  parts?: GmailMessagePart[];
}

interface GmailMessageResponse {
  id?: string;
  threadId?: string;
  snippet?: string;
  internalDate?: string;
  payload?: GmailMessagePart & {
    headers?: GmailHeader[];
  };
}

function decodeBase64Url(input: string): string {
  try {
    const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4;
    const padded = pad ? normalized + '='.repeat(4 - pad) : normalized;
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return '';
  }
}

function stripHtmlBasic(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function extractUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>"')\]]+/gi) || [];
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const raw of matches) {
    const url = raw.replace(/[.,;:!?]+$/, '');
    if (
      url.length < 14 ||
      /\.(?:png|jpg|jpeg|gif|svg|css|js|woff2?)(?:$|\?)/i.test(url) ||
      /unsubscribe|tracking|pixel|fonts\.googleapis/i.test(url)
    ) {
      continue;
    }
    if (!seen.has(url)) {
      seen.add(url);
      cleaned.push(url);
      if (cleaned.length >= 6) break;
    }
  }
  return cleaned;
}

function collectMessageBodyText(part?: GmailMessagePart): { plain: string; html: string } {
  if (!part) return { plain: '', html: '' };
  let plain = '';
  let html = '';

  const mime = (part.mimeType || '').toLowerCase();
  if (part.body?.data) {
    const decoded = decodeBase64Url(part.body.data);
    if (mime === 'text/plain' && !plain) {
      plain = decoded;
    } else if (mime === 'text/html' && !html) {
      html = decoded;
    } else if (!plain && !part.filename) {
      plain = decoded;
    }
  }

  if (Array.isArray(part.parts)) {
    for (const child of part.parts) {
      const sub = collectMessageBodyText(child);
      if (sub.plain) plain = plain ? `${plain}\n${sub.plain}` : sub.plain;
      if (sub.html) html = html ? `${html}\n${sub.html}` : sub.html;
    }
  }

  return { plain, html };
}

function formatLocalDateString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatEmailIsoDate(dateHeader: string, internalDateMs?: string): string {
  if (dateHeader) {
    const parsed = new Date(dateHeader);
    if (!Number.isNaN(parsed.getTime())) {
      return formatLocalDateString(parsed);
    }
  }
  const ms = Number(internalDateMs);
  if (Number.isFinite(ms) && ms > 0) {
    return formatLocalDateString(new Date(ms));
  }
  return formatLocalDateString(new Date());
}

export async function fetchRecentScheduleEmails(
  accessToken: string,
  maxMessages = 24
): Promise<ScannedEmailItem[]> {
  if (!accessToken) {
    throw new GmailAuthError('Gmail is not connected yet.', 401);
  }

  const listParams = new URLSearchParams({
    maxResults: String(Math.min(35, Math.max(5, maxMessages))),
    q: 'newer_than:45d',
  });

  const listRes = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?${listParams.toString()}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  if (listRes.status === 401 || listRes.status === 403) {
    const errText = await listRes.text().catch(() => '');
    const needsScope =
      listRes.status === 403 ||
      /insufficient|scope|permission|unauthorized/i.test(errText);
    throw new GmailAuthError(
      needsScope
        ? 'Gmail read permission is not granted on the current Google session. Click "Reconnect Gmail & Calendar" to approve Gmail access.'
        : 'Google session expired. Please reconnect Gmail & Google Calendar.',
      listRes.status
    );
  }

  if (!listRes.ok) {
    const body = await listRes.text().catch(() => '');
    throw new Error(`Gmail API error (${listRes.status}): ${body.slice(0, 180)}`);
  }

  const listData = (await listRes.json()) as {
    messages?: Array<{ id?: string; threadId?: string }>;
  };

  const stubs = (listData.messages || []).filter((m) => typeof m.id === 'string');
  if (stubs.length === 0) return [];

  const results: ScannedEmailItem[] = [];
  const batchSize = 6;

  for (let i = 0; i < stubs.length; i += batchSize) {
    const chunk = stubs.slice(i, i + batchSize);
    const settled = await Promise.all(
      chunk.map(async (stub) => {
        const msgId = stub.id!;
        const detailRes = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(msgId)}?format=full`,
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          }
        );
        if (!detailRes.ok) return null;
        const msg = (await detailRes.json()) as GmailMessageResponse;
        const headers = msg.payload?.headers || [];
        const headerMap = new Map<string, string>();
        for (const h of headers) {
          if (h.name && h.value) {
            headerMap.set(h.name.toLowerCase(), h.value);
          }
        }

        const subject = (headerMap.get('subject') || '(No Subject)').trim().slice(0, 220);
        const from = (headerMap.get('from') || '').trim().slice(0, 160);
        const dateHeader = (headerMap.get('date') || '').trim();
        const isoDate = formatEmailIsoDate(dateHeader, msg.internalDate);

        const { plain, html } = collectMessageBodyText(msg.payload);
        const rawText = (plain || stripHtmlBasic(html) || msg.snippet || '').trim();
        const normalizedText = rawText.replace(/\s+/g, ' ').trim();
        const linkSourceText = `${plain}\n${html}`;
        const links = extractUrls(linkSourceText);

        return {
          id: msg.id || msgId,
          threadId: msg.threadId || stub.threadId || msgId,
          subject,
          from,
          date: dateHeader,
          isoDate,
          snippet: (msg.snippet || '').trim().slice(0, 300),
          bodyExcerpt: normalizedText.slice(0, 950),
          links,
        } satisfies ScannedEmailItem;
      })
    );

    for (const item of settled) {
      if (item) results.push(item);
    }
  }

  return results;
}

export function parsePastedEmailsToItems(rawText: string, sourceLabel = 'Pasted Email'): ScannedEmailItem[] {
  const cleaned = (rawText || '').trim();
  if (!cleaned) return [];

  // Split multiple emails if separated by "---" or "=== "
  const blocks = cleaned
    .split(/\n\s*(?:-{3,}|={3,})\s*\n/)
    .map((b) => b.trim())
    .filter((b) => b.length > 0)
    .slice(0, 15);

  const now = new Date();
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  return blocks.map((block, idx) => {
    const subjectMatch = block.match(/^Subject:\s*(.+)$/im);
    const fromMatch = block.match(/^From:\s*(.+)$/im);
    const dateMatch = block.match(/^Date:\s*(.+)$/im);
    const firstNonEmptyLine =
      block
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.length > 0 && !/^(from|to|date|cc|bcc):/i.test(l)) || sourceLabel;

    const subject = (subjectMatch?.[1] || firstNonEmptyLine.replace(/^Subject:\s*/i, ''))
      .trim()
      .slice(0, 200);
    const from = (fromMatch?.[1] || sourceLabel).trim().slice(0, 140);
    const dateHeader = (dateMatch?.[1] || todayIso).trim().slice(0, 80);
    const isoDate = formatEmailIsoDate(dateHeader);
    const normalized = block.replace(/\s+/g, ' ').trim();
    const links = extractUrls(block);

    return {
      id: `manual-${Date.now()}-${idx}`,
      threadId: `manual-thread-${Date.now()}-${idx}`,
      subject: subject || `Email ${idx + 1}`,
      from,
      date: dateHeader,
      isoDate,
      snippet: normalized.slice(0, 280),
      bodyExcerpt: normalized.slice(0, 950),
      links,
    };
  });
}
