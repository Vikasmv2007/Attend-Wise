export async function apiRequest<T>(
  path: string,
  getToken: () => Promise<string>,
  options: RequestInit = {}
): Promise<T> {
  const token = await getToken();
  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...options,
    headers,
  });

  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      const trimmed = text.trimStart().toLowerCase();
      if (trimmed.startsWith('<!doctype') || trimmed.startsWith('<html')) {
        throw new Error('Server is temporarily unavailable or restarting. Please retry in a few seconds.');
      }
      throw new Error(res.ok ? 'Invalid server response' : text);
    }
  }

  if (!res.ok) {
    throw new Error(typeof json.error === 'string' ? json.error : `Request failed (${res.status})`);
  }

  return json as T;
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

export async function prepareUploadPayload(
  file: File
): Promise<{ data: string; mimeType: string; filename: string }> {
  const lower = file.name.toLowerCase();
  const fallbackMime =
    file.type ||
    (lower.endsWith('.csv')
      ? 'text/csv'
      : lower.endsWith('.xlsx')
      ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      : lower.endsWith('.pdf')
      ? 'application/pdf'
      : lower.endsWith('.jpg') || lower.endsWith('.jpeg')
      ? 'image/jpeg'
      : lower.endsWith('.webp')
      ? 'image/webp'
      : 'image/png');

  const isCompressibleImage =
    fallbackMime.startsWith('image/') &&
    !fallbackMime.includes('svg') &&
    !fallbackMime.includes('gif') &&
    file.size > 350 * 1024;

  if (isCompressibleImage) {
    try {
      const compressed = await compressImageToBase64(file, 1600, 0.85);
      if (compressed) {
        return { data: compressed, mimeType: 'image/jpeg', filename: file.name };
      }
    } catch {
      // Fallback to original file if canvas compression fails
    }
  }

  const data = await fileToBase64(file);
  return { data, mimeType: fallbackMime, filename: file.name };
}

function compressImageToBase64(
  file: File,
  maxDimension: number,
  quality: number
): Promise<string | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        let { width, height } = img;
        if (width <= maxDimension && height <= maxDimension && file.size <= 700 * 1024) {
          URL.revokeObjectURL(url);
          resolve(null);
          return;
        }
        const scale = Math.min(1, maxDimension / Math.max(width, height));
        width = Math.max(1, Math.round(width * scale));
        height = Math.max(1, Math.round(height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(url);
          resolve(null);
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        URL.revokeObjectURL(url);
        const comma = dataUrl.indexOf(',');
        resolve(comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl);
      } catch {
        URL.revokeObjectURL(url);
        resolve(null);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}
