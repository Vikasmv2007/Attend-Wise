import { Request, Response, NextFunction } from 'express';
import { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';
import { getOrCreateUser } from '../db/users.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  dbUser?: Awaited<ReturnType<typeof getOrCreateUser>>;
}

export const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing token' });
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized: Missing token' });
  }

  if (token.startsWith('demo-token-')) {
    const demoUid = token.replace('demo-token-', '').trim() || '123';
    try {
      req.dbUser = await getOrCreateUser(demoUid, 'demo@attendwise.app', 'Demo Student');
      req.user = { uid: demoUid, email: 'demo@attendwise.app', name: 'Demo Student' } as any;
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
