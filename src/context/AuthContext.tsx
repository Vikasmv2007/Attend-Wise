import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  User,
} from 'firebase/auth';
import { auth, createCalendarAuthProvider, googleAuthProvider } from '../lib/firebase.ts';

type DemoUser = { uid: string; email: string; displayName?: string };

interface AuthContextValue {
  user: User | DemoUser | null;
  isDemoUser: boolean;
  requiresEmailVerification: boolean;
  emailVerified: boolean;
  loading: boolean;
  authError: string | null;
  authNotice: string | null;
  googleAccessToken: string | null;
  calendarConnected: boolean;
  calendarError: string | null;
  signInWithGoogle: () => Promise<boolean>;
  signUpWithGoogle: () => Promise<boolean>;
  signInWithEmail: (email: string, password: string) => Promise<boolean>;
  signUpWithEmail: (name: string, email: string, password: string) => Promise<boolean>;
  resetPasswordForEmail: (email: string) => Promise<boolean>;
  resendVerificationEmail: () => Promise<void>;
  refreshUserSession: () => Promise<boolean>;
  clearAuthMessages: () => void;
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

function classifyFirebaseAuthError(err: unknown, contextLabel = 'Sign-In'): string {
  const code =
    err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
      ? err.code
      : '';
  const message = err instanceof Error ? err.message : '';

  if (
    code === 'auth/unauthorized-domain' ||
    message.includes('auth/unauthorized-domain')
  ) {
    return `${contextLabel} is not authorized for this preview domain yet in Firebase Auth settings. You can still test the app using "Open demo mode" or sign up/in with Email.`;
  }
  if (
    message.toLowerCase().includes('access_denied') ||
    message.toLowerCase().includes('verification') ||
    code === 'auth/oauth-credential-already-in-use'
  ) {
    return `Google blocked ${contextLabel} because the OAuth app is currently in "Testing" mode and this Gmail account is not listed under Test Users. Use your owner/tester Google account, add this email under Google Cloud Console → OAuth consent screen → Test users (or click Publish App), or sign in with Email & Password.`;
  }
  if (code === 'auth/operation-not-allowed') {
    return 'Email & Password sign-in needs to be enabled in Firebase Console (Authentication → Sign-in method → Email/Password) by the project owner, or you can use Google Sign-In.';
  }
  if (code === 'auth/email-already-in-use') {
    return 'An account with this email already exists. Switch to Sign In instead.';
  }
  if (code === 'auth/account-exists-with-different-credential') {
    return 'An account already exists with this email using a different sign-in method (such as Email & Password). Sign in with that method instead.';
  }
  if (code === 'auth/invalid-email') {
    return 'Please enter a valid email address.';
  }
  if (code === 'auth/weak-password') {
    return 'Password should be at least 6 characters long.';
  }
  if (
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    code === 'auth/user-not-found'
  ) {
    return 'Incorrect email or password. Please check your credentials and try again.';
  }
  if (code === 'auth/too-many-requests') {
    return 'Too many failed attempts. Please wait a moment before trying again.';
  }
  if (code === 'auth/popup-blocked') {
    return `Your browser blocked the ${contextLabel} popup. Please allow popups for this site and try again.`;
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    if (contextLabel === 'Google Calendar & Gmail connection') {
      return 'Google Calendar & Gmail authorization did not finish. If Google showed "Access blocked: has not completed the Google verification process", select your project-owner Gmail (or add that Gmail under Google Cloud Console → OAuth consent screen → Test users) — or use Direct Google Calendar links / .ics export below.';
    }
    return `${contextLabel} was cancelled before completion. Note: if Google showed "Access blocked: has not completed the Google verification process", add this Gmail under Google Cloud Console → OAuth consent screen → Test users (or use Email & Password).`;
  }
  if (code === 'auth/network-request-failed') {
    return `Network error while contacting ${contextLabel}. Check your connection and try again.`;
  }
  return message || `Unable to complete ${contextLabel}. Please try again.`;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | DemoUser | null>(null);
  const [isDemoUser, setIsDemoUser] = useState(false);
  const [emailVerified, setEmailVerified] = useState(false);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [calendarError, setCalendarError] = useState<string | null>(null);
  // Google OAuth access token is kept strictly in memory/ref (never persisted to storage)
  const [googleAccessToken, setGoogleAccessToken] = useState<string | null>(null);
  const googleAccessTokenRef = useRef<string | null>(null);
  const demoTokenRef = useRef<string | null>(null);

  const setCalendarTokenInMemory = useCallback((token: string | null) => {
    googleAccessTokenRef.current = token;
    setGoogleAccessToken(token);
  }, []);

  const clearAuthMessages = useCallback(() => {
    setAuthError(null);
    setAuthNotice(null);
  }, []);

  useEffect(() => {
    clearLegacyDemoStorage();

    const unsub = onAuthStateChanged(auth, (firebaseUser) => {
      if (firebaseUser) {
        demoTokenRef.current = null;
        setIsDemoUser(false);
        setUser(firebaseUser);
        setEmailVerified(Boolean(firebaseUser.emailVerified));
      } else if (!demoTokenRef.current) {
        setIsDemoUser(false);
        setUser(null);
        setEmailVerified(false);
        setCalendarTokenInMemory(null);
      }
      setLoading(false);
    });
    return () => unsub();
  }, [setCalendarTokenInMemory]);

  const signInWithGoogle = useCallback(async (): Promise<boolean> => {
    setAuthError(null);
    setAuthNotice(null);
    setCalendarError(null);
    demoTokenRef.current = null;
    setIsDemoUser(false);
    setCalendarTokenInMemory(null);
    try {
      const result = await signInWithPopup(auth, googleAuthProvider);
      setEmailVerified(Boolean(result.user.emailVerified));
      return true;
    } catch (err: unknown) {
      setAuthError(classifyFirebaseAuthError(err, 'Google Sign-In'));
      return false;
    }
  }, [setCalendarTokenInMemory]);

  const signUpWithGoogle = useCallback(async (): Promise<boolean> => {
    setAuthError(null);
    setAuthNotice(null);
    setCalendarError(null);
    demoTokenRef.current = null;
    setIsDemoUser(false);
    setCalendarTokenInMemory(null);
    try {
      const result = await signInWithPopup(auth, googleAuthProvider);
      setEmailVerified(Boolean(result.user.emailVerified));
      return true;
    } catch (err: unknown) {
      setAuthError(classifyFirebaseAuthError(err, 'Google Sign-Up'));
      return false;
    }
  }, [setCalendarTokenInMemory]);

  const signInWithEmail = useCallback(
    async (email: string, password: string): Promise<boolean> => {
      setAuthError(null);
      setAuthNotice(null);
      setCalendarError(null);
      const cleanEmail = email.trim();
      if (!cleanEmail || !password) {
        setAuthError('Please enter both your email address and password.');
        return false;
      }
      demoTokenRef.current = null;
      setIsDemoUser(false);
      setCalendarTokenInMemory(null);
      try {
        const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
        setEmailVerified(Boolean(cred.user.emailVerified));
        if (!cred.user.emailVerified) {
          setAuthNotice('Verify your email link first to unlock cloud storage for your account.');
        }
        return true;
      } catch (err: unknown) {
        setAuthError(classifyFirebaseAuthError(err, 'Email Sign-In'));
        return false;
      }
    },
    [setCalendarTokenInMemory]
  );

  const signUpWithEmail = useCallback(
    async (name: string, email: string, password: string): Promise<boolean> => {
      setAuthError(null);
      setAuthNotice(null);
      setCalendarError(null);
      const cleanName = name.trim();
      const cleanEmail = email.trim();
      if (!cleanName) {
        setAuthError('Please enter your full name.');
        return false;
      }
      if (!cleanEmail || !password) {
        setAuthError('Please enter an email address and a strong password.');
        return false;
      }
      if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
        setAuthError('For account security, password must be at least 8 characters and include both letters and numbers.');
        return false;
      }
      demoTokenRef.current = null;
      setIsDemoUser(false);
      setCalendarTokenInMemory(null);
      try {
        const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
        await updateProfile(cred.user, { displayName: cleanName });
        await sendEmailVerification(cred.user);
        setUser(cred.user);
        setEmailVerified(Boolean(cred.user.emailVerified));
        setAuthNotice(
          `Verification email sent to ${cleanEmail}. Open the link in your inbox, then click "I've verified my email".`
        );
        return true;
      } catch (err: unknown) {
        setAuthError(classifyFirebaseAuthError(err, 'Email Sign-Up'));
        return false;
      }
    },
    [setCalendarTokenInMemory]
  );

  const resetPasswordForEmail = useCallback(async (email: string): Promise<boolean> => {
    setAuthError(null);
    setAuthNotice(null);
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setAuthError('Enter your email address first to receive a password reset link.');
      return false;
    }
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      setAuthNotice(
        `If an account is registered for ${cleanEmail}, a secure password reset link has been sent to your inbox.`
      );
      return true;
    } catch (err: unknown) {
      const code =
        err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
          ? err.code
          : '';
      if (code === 'auth/user-not-found') {
        setAuthNotice(
          `If an account is registered for ${cleanEmail}, a secure password reset link has been sent to your inbox.`
        );
        return true;
      }
      setAuthError(classifyFirebaseAuthError(err, 'Password reset'));
      return false;
    }
  }, []);

  const resendVerificationEmail = useCallback(async () => {
    setAuthError(null);
    setAuthNotice(null);
    const current = auth.currentUser;
    if (!current) {
      setAuthError('Sign in first to resend the verification email.');
      return;
    }
    try {
      await sendEmailVerification(current);
      setAuthNotice(`A fresh verification link was sent to ${current.email || 'your email'}.`);
    } catch (err: unknown) {
      setAuthError(classifyFirebaseAuthError(err, 'Verification email'));
    }
  }, []);

  const refreshUserSession = useCallback(async (): Promise<boolean> => {
    setAuthError(null);
    const current = auth.currentUser;
    if (!current) return false;
    try {
      await current.reload();
      await current.getIdToken(true);
      const refreshed = auth.currentUser;
      if (refreshed) {
        setUser(refreshed);
      }
      const verified = Boolean(refreshed?.emailVerified);
      setEmailVerified(verified);
      if (!verified) {
        setAuthNotice('Email is still unverified. Click the link in your inbox (or spam folder) and check again.');
      } else {
        setAuthNotice(null);
      }
      return verified;
    } catch (err: unknown) {
      setAuthError(classifyFirebaseAuthError(err, 'Session refresh'));
      return false;
    }
  }, []);

  const connectGoogleCalendar = useCallback(async (): Promise<string | null> => {
    setCalendarError(null);
    try {
      const provider = createCalendarAuthProvider();
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const accessToken = credential?.accessToken || null;
      if (!accessToken) {
        setCalendarError(
          'Google sign-in completed, but Calendar & Gmail permissions were not granted. Please approve access when prompted.'
        );
        return null;
      }
      demoTokenRef.current = null;
      setIsDemoUser(false);
      setEmailVerified(Boolean(result.user.emailVerified));
      setCalendarTokenInMemory(accessToken);
      return accessToken;
    } catch (err: unknown) {
      setCalendarError(classifyFirebaseAuthError(err, 'Google Calendar & Gmail connection'));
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
    setAuthNotice(null);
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
      setEmailVerified(true);
      setUser({
        uid: data.uid,
        email: data.email || 'demo@attendwise.app',
        displayName: data.displayName || 'Demo Student',
      });
    } catch (err: unknown) {
      demoTokenRef.current = null;
      setIsDemoUser(false);
      setEmailVerified(false);
      setAuthError(err instanceof Error ? err.message : 'Unable to start demo session.');
    }
  }, [setCalendarTokenInMemory]);

  const logout = useCallback(async () => {
    clearLegacyDemoStorage();
    demoTokenRef.current = null;
    setCalendarTokenInMemory(null);
    setCalendarError(null);
    setAuthError(null);
    setAuthNotice(null);
    setIsDemoUser(false);
    setEmailVerified(false);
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

  const requiresEmailVerification = Boolean(user && !isDemoUser && !emailVerified);

  return (
    <AuthContext.Provider
      value={{
        user,
        isDemoUser,
        requiresEmailVerification,
        emailVerified,
        loading,
        authError,
        authNotice,
        googleAccessToken,
        calendarConnected: Boolean(googleAccessToken),
        calendarError,
        signInWithGoogle,
        signUpWithGoogle,
        signInWithEmail,
        signUpWithEmail,
        resetPasswordForEmail,
        resendVerificationEmail,
        refreshUserSession,
        clearAuthMessages,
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
