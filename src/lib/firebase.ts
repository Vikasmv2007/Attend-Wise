import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const CALENDAR_SCOPES = ['https://www.googleapis.com/auth/calendar.events'] as const;

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

export const googleAuthProvider = new GoogleAuthProvider();
for (const scope of CALENDAR_SCOPES) {
  googleAuthProvider.addScope(scope);
}
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export function createCalendarAuthProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of CALENDAR_SCOPES) {
    provider.addScope(scope);
  }
  provider.setCustomParameters({ prompt: 'consent select_account' });
  return provider;
}
