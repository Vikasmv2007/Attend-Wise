import { CalendarSessionInstance } from '../types/attendwise.ts';

export function computeDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function requestBrowserCoordinates(): Promise<{
  lat: number;
  lng: number;
  accuracy: number;
}> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('Geolocation is not supported by this browser.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        });
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          reject(new Error('Location permission was denied. You can still confirm attendance manually.'));
        } else if (err.code === err.TIMEOUT) {
          reject(new Error('Location request timed out. Please try again or confirm manually.'));
        } else {
          reject(new Error('Unable to determine GPS position right now.'));
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 60000,
      }
    );
  });
}

export function findActiveClassWindow(
  todaySessions: CalendarSessionInstance[],
  now: Date = new Date()
): CalendarSessionInstance | null {
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  for (const sess of todaySessions) {
    if (sess.status !== 'upcoming') continue;
    const [sh, sm] = sess.startTime.split(':').map(Number);
    const [eh, em] = sess.endTime.split(':').map(Number);
    const startMins = (sh || 0) * 60 + (sm || 0) - 15; // 15 min buffer before class
    const endMins = (eh || 0) * 60 + (em || 0) + 15;
    if (nowMinutes >= startMins && nowMinutes <= endMins) {
      return sess;
    }
  }
  return null;
}
