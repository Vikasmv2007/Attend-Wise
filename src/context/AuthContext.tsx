import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import { auth, createCalendarAuthProvider, googleAuthProvider } from '../lib/firebase.ts';

type DemoUser = { uid: string; email: string; displayName?: string };

interface AuthContextValue {
  user: User | DemoUser | null;
  isDemoUser: boolean;
  loading: boolean;
  authError: string | null;
  googleAccessToken: string | null;
  calendarConnected: boolean;
  calendarError: string | null;
  signInWithGoogle: () => Promise<void>;
  connectGoogleCalendar: () => Promise<string | null>;
  clearGoogleCalendarToken: () => void;
  clearCalendarError: () => void;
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

function classifyGoogleAuthError(err: unknown, contextLabel = 'Google Sign-In'): string {
  const code =
    err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
      ? err.code
      : '';
  const message = err instanceof Error ? err.message : '';

  if (code === 'auth/unauthorized-domain' || message.includes('auth/unauthorized-domain')) {
    return `${contextLabel} is not authorized for this preview domain yet in Firebase Auth settings. You can still test the app using "Open demo mode".`;
  }
  if (code === 'auth/popup-blocked') {
    return `Your browser blocked the ${contextLabel} popup. Please allow popups for this site and try again.`;
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return `${contextLabel} was cancelled before completion. Try again when ready.`;
  }
  if (code === 'auth/network-request-failed') {
    return `Network error while contacting ${contextLabel}. Check your connection and try again.`;
  }
  return message || `Unable to complete ${contextLabel}. Please try again.`;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | DemoUser | null>(null);
  const [isDemoUser, setIsDemoUser] = useState(false);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [calendarError, setCalendarError] = useState<string | null>(null);
  // Google OAuth access token is kept strictly in memory/ref (never persisted to storage)
  const [googleAccessToken, setGoogleAccessToken] = useState<string | null>(null);
  const googleAccessTokenRef = useRef<string | null>(null);
  const demoTokenRef = useRef<string | null>(null);

  const setCalendarTokenInMemory = useCallback((token: string | null) => {
    googleAccessTokenRef.current = token;
    setGoogleAccessToken(token);
  }, []);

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
        setCalendarTokenInMemory(null);
      }
      setLoading(false);
    });
    return () => unsub();
  }, [setCalendarTokenInMemory]);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    setCalendarError(null);
    demoTokenRef.current = null;
    setIsDemoUser(false);
    try {
      const result = await signInWithPopup(auth, googleAuthProvider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      if (credential?.accessToken) {
        setCalendarTokenInMemory(credential.accessToken);
      }
    } catch (err: unknown) {
      setAuthError(classifyGoogleAuthError(err, 'Google Sign-In'));
    }
  }, [setCalendarTokenInMemory]);

  const connectGoogleCalendar = useCallback(async (): Promise<string | null> => {
    setCalendarError(null);
    try {
      const provider = createCalendarAuthProvider();
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const accessToken = credential?.accessToken || null;
      if (!accessToken) {
        setCalendarError(
          'Google sign-in completed, but Google Calendar permission was not granted. Please grant calendar access when prompted.'
        );
        return null;
      }
      demoTokenRef.current = null;
      setIsDemoUser(false);
      setCalendarTokenInMemory(accessToken);
      return accessToken;
    } catch (err: unknown) {
      setCalendarError(classifyGoogleAuthError(err, 'Google Calendar connection'));
      return null;
    }
  }, [setCalendarTokenInMemory]);

  const clearGoogleCalendarToken = useCallback(() => {
    setCalendarTokenInMemory(null);
  }, [setCalendarTokenInMemory]);

  const clearCalendarError = useCallback(() => {
    setCalendarError(null);
  }, []);

  const signInAsDemoUser = useCallback(async () => {
    setAuthError(null);
    setCalendarError(null);
    setCalendarTokenInMemory(null);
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
  }, [setCalendarTokenInMemory]);

  const logout = useCallback(async () => {
    clearLegacyDemoStorage();
    demoTokenRef.current = null;
    setCalendarTokenInMemory(null);
    setCalendarError(null);
    setIsDemoUser(false);
    try {
      await signOut(auth);
    } catch {
      // ignore
    }
    setUser(null);
  }, [setCalendarTokenInMemory]);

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
        googleAccessToken,
        calendarConnected: Boolean(googleAccessToken),
        calendarError,
        signInWithGoogle,
        connectGoogleCalendar,
        clearGoogleCalendarToken,
        clearCalendarError,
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
