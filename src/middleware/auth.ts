import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';
import { getOrCreateUser } from '../db/users.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken | { uid: string; email: string; name: string };
  dbUser?: Awaited<ReturnType<typeof getOrCreateUser>>;
}

declare global {
  var _attendwiseDemoHmacKey: Buffer | undefined;
}

const DEMO_TOKEN_PREFIX = 'demo_v1.';
const DEMO_UID_REGEX = /^demo-sandbox-[a-f0-9]{24}$/;
const DEMO_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

function getDemoSigningKey(): Buffer {
  const configured = process.env.SESSION_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return crypto.createHash('sha256').update(configured).digest();
  }
  if (!global._attendwiseDemoHmacKey) {
    global._attendwiseDemoHmacKey = crypto.randomBytes(32);
  }
  return global._attendwiseDemoHmacKey;
}

export function createSignedDemoSession(): {
  token: string;
  uid: string;
  email: string;
  displayName: string;
  expiresAt: number;
} {
  const uid = `demo-sandbox-${crypto.randomBytes(12).toString('hex')}`;
  const expiresAt = Date.now() + DEMO_TOKEN_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ uid, exp: expiresAt }), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', getDemoSigningKey())
    .update(payload)
    .digest('base64url');
  return {
    token: `${DEMO_TOKEN_PREFIX}${payload}.${signature}`,
    uid,
    email: 'demo@attendwise.app',
    displayName: 'Demo Student',
    expiresAt,
  };
}

export function verifySignedDemoToken(token: string): { uid: string } | null {
  if (!token.startsWith(DEMO_TOKEN_PREFIX)) return null;
  const body = token.slice(DEMO_TOKEN_PREFIX.length);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0 || dotIdx === body.length - 1 || body.indexOf('.', dotIdx + 1) !== -1) {
    return null;
  }

  const payloadB64 = body.slice(0, dotIdx);
  const sigB64 = body.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return null;

  try {
    const expectedSig = crypto
      .createHmac('sha256', getDemoSigningKey())
      .update(payloadB64)
      .digest();
    const providedSig = Buffer.from(sigB64, 'base64url');
    if (providedSig.length !== expectedSig.length) return null;
    if (!crypto.timingSafeEqual(providedSig, expectedSig)) return null;

    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      uid?: unknown;
      exp?: unknown;
    };
    if (
      typeof decoded.uid !== 'string' ||
      !DEMO_UID_REGEX.test(decoded.uid) ||
      typeof decoded.exp !== 'number' ||
      !Number.isFinite(decoded.exp) ||
      decoded.exp <= Date.now()
    ) {
      return null;
    }

    return { uid: decoded.uid };
  } catch {
    return null;
  }
}

export const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing token' });
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token || token.length > 8192) {
    return res.status(401).json({ error: 'Unauthorized: Invalid token' });
  }

  if (token.startsWith(DEMO_TOKEN_PREFIX)) {
    const verifiedDemo = verifySignedDemoToken(token);
    if (!verifiedDemo) {
      return res.status(401).json({ error: 'Unauthorized: Invalid or expired demo session' });
    }
    try {
      req.dbUser = await getOrCreateUser(verifiedDemo.uid, 'demo@attendwise.app', 'Demo Student');
      req.user = {
        uid: verifiedDemo.uid,
        email: 'demo@attendwise.app',
        name: 'Demo Student',
      };
      return next();
    } catch (error) {
      console.error('Error loading demo user:', error);
      return res.status(500).json({ error: 'Failed to initialize demo workspace' });
    }
  }

  let decodedToken: DecodedIdToken;
  try {
    decodedToken = await adminAuth.verifyIdToken(token);
  } catch (error) {
    console.error('Error verifying Firebase ID token:', error);
    return res.status(401).json({ error: 'Unauthorized: Invalid token' });
  }

  if (
    !decodedToken.uid ||
    decodedToken.uid.startsWith('demo-sandbox-') ||
    decodedToken.uid.startsWith('demo-token-')
  ) {
    return res.status(401).json({ error: 'Unauthorized: Invalid account identity' });
  }

  if (decodedToken.email && decodedToken.email_verified === false) {
    return res.status(401).json({ error: 'Unauthorized: Verified email address is required' });
  }

  try {
    req.user = decodedToken;
    const email = decodedToken.email || `${decodedToken.uid}@attendwise.app`;
    req.dbUser = await getOrCreateUser(decodedToken.uid, email, decodedToken.name);
    return next();
  } catch (error) {
    console.error('Error loading user profile:', error);
    return res.status(500).json({ error: 'Failed to load user account' });
  }
};

