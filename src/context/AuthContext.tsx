import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase.ts';

type DemoUser = { uid: string; email: string; displayName?: string };

interface AuthContextValue {
  user: User | DemoUser | null;
  isDemoUser: boolean;
  loading: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  signInAsDemoUser: () => Promise<void>;
  logout: () => Promise<void>;
  getToken: () => Promise<string>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function clearLegacyDemoStorage() {
  try {
    localStorage.removeItem('attendwise_demo_token');
  } catch {
    // ignore storage errors
  }
}

function classifyGoogleAuthError(err: unknown): string {
  const code =
    err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
      ? err.code
      : '';
  const message = err instanceof Error ? err.message : '';

  if (code === 'auth/unauthorized-domain' || message.includes('auth/unauthorized-domain')) {
    return 'Google Sign-In is not authorized for this preview domain yet in Firebase Auth settings. You can test the app now using "Open demo mode".';
  }
  if (code === 'auth/popup-blocked') {
    return 'Your browser blocked the Google Sign-In popup. Please allow popups for this site and try again.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Google Sign-In was cancelled before completion. Click "Sign in with Google" to try again.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while contacting Google Sign-In. Check your connection and try again.';
  }
  return message || 'Unable to sign in with Google. Please try again.';
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | DemoUser | null>(null);
  const [isDemoUser, setIsDemoUser] = useState(false);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const demoTokenRef = useRef<string | null>(null);

  useEffect(() => {
    clearLegacyDemoStorage();

    const unsub = onAuthStateChanged(auth, (firebaseUser) => {
      if (firebaseUser) {
        demoTokenRef.current = null;
        setIsDemoUser(false);
        setUser(firebaseUser);
      } else if (!demoTokenRef.current) {
        setIsDemoUser(false);
        setUser(null);
      }
      setLoading(false);
    });
    return () => unsub();
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    demoTokenRef.current = null;
    setIsDemoUser(false);
    try {
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err: unknown) {
      setAuthError(classifyGoogleAuthError(err));
    }
  }, []);

  const signInAsDemoUser = useCallback(async () => {
    setAuthError(null);
    clearLegacyDemoStorage();
    try {
      const res = await fetch('/api/auth/demo', { method: 'POST' });
      const data = (await res.json()) as {
        token?: string;
        uid?: string;
        email?: string;
        displayName?: string;
        error?: string;
      };
      if (!res.ok || !data.token || !data.uid) {
        throw new Error(data.error || 'Unable to start demo session right now.');
      }
      demoTokenRef.current = data.token;
      setIsDemoUser(true);
      setUser({
        uid: data.uid,
        email: data.email || 'demo@attendwise.app',
        displayName: data.displayName || 'Demo Student',
      });
    } catch (err: unknown) {
      demoTokenRef.current = null;
      setIsDemoUser(false);
      setAuthError(err instanceof Error ? err.message : 'Unable to start demo session.');
    }
  }, []);

  const logout = useCallback(async () => {
    clearLegacyDemoStorage();
    demoTokenRef.current = null;
    setIsDemoUser(false);
    try {
      await signOut(auth);
    } catch {
      // ignore
    }
    setUser(null);
  }, []);

  const getToken = useCallback(async () => {
    if (demoTokenRef.current) {
      return demoTokenRef.current;
    }
    const current = auth.currentUser;
    if (!current) {
      throw new Error('Not authenticated');
    }
    return current.getIdToken();
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        isDemoUser,
        loading,
        authError,
        signInWithGoogle,
        signInAsDemoUser,
        logout,
        getToken,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

