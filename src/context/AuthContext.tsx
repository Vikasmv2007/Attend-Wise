import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase.ts';

interface AuthContextValue {
  user: User | { uid: string; email: string; displayName?: string } | null;
  loading: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  signInAsDemoUser: () => Promise<void>;
  logout: () => Promise<void>;
  getToken: () => Promise<string>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | { uid: string; email: string; displayName?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    const demoToken = localStorage.getItem('attendwise_demo_token');
    if (demoToken) {
      setUser({ uid: 'demo-student-123', email: 'demo@attendwise.app', displayName: 'Demo Student' });
      setLoading(false);
      return;
    }

    const unsub = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setLoading(false);
    });
    return () => unsub();
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unable to sign in with Google. Please try again.';
      if (message.includes('auth/unauthorized-domain') || message.includes('popup') || message.includes('cancelled')) {
        setAuthError('Domain authorization restriction on this preview URL. Click "Continue in Demo Mode" below for instant access!');
      } else {
        setAuthError(message);
      }
    }
  }, []);

  const signInAsDemoUser = useCallback(async () => {
    localStorage.setItem('attendwise_demo_token', 'demo-token-123');
    setUser({ uid: 'demo-student-123', email: 'demo@attendwise.app', displayName: 'Demo Student' });
    setAuthError(null);
  }, []);

  const logout = useCallback(async () => {
    localStorage.removeItem('attendwise_demo_token');
    try {
      await signOut(auth);
    } catch {
      // ignore
    }
    setUser(null);
  }, []);

  const getToken = useCallback(async () => {
    const demoToken = localStorage.getItem('attendwise_demo_token');
    if (demoToken) {
      return demoToken;
    }
    const current = auth.currentUser;
    if (!current) {
      throw new Error('Not authenticated');
    }
    return current.getIdToken();
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, authError, signInWithGoogle, signInAsDemoUser, logout, getToken }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
