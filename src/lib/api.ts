import { io, type Socket } from 'socket.io-client';

// In-memory CSRF double-submit token paired with the HTTP-only `meetup_session` cookie.
// Raw session tokens are never accessible to JavaScript or persisted in browser storage.
let memoryCsrfToken: string | null = null;
let socketInstance: Socket | null = null;

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function setCsrfToken(token: string | null | undefined): void {
  memoryCsrfToken = token && token.trim() ? token.trim() : null;
}

export function getCsrfToken(): string | null {
  return memoryCsrfToken;
}

export function clearClientSession(): void {
  memoryCsrfToken = null;
  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance = null;
  }
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export async function apiFetch<T = unknown>(url: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  if (MUTATING_METHODS.has(method) && memoryCsrfToken && !headers.has('X-CSRF-Token')) {
    headers.set('X-CSRF-Token', memoryCsrfToken);
  }
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...init,
    method,
    headers,
    credentials: 'include',
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    let code: string | undefined;
    try {
      const data = await res.json();
      if (data?.error) message = data.error;
      if (typeof data?.code === 'string') code = data.code;
    } catch {
      // Keep status fallback
    }
    throw new ApiError(message, res.status, code);
  }
  return res.json() as Promise<T>;
}

export async function connectSocket(): Promise<Socket | null> {
  if (socketInstance && socketInstance.connected) {
    return socketInstance;
  }

  if (socketInstance) {
    socketInstance.disconnect();
  }

  // Authenticate strictly via the HTTP-only `meetup_session` cookie
  socketInstance = io({
    withCredentials: true,
    transports: ['websocket', 'polling'],
    reconnectionAttempts: 5,
    reconnectionDelay: 1000,
  });

  return socketInstance;
}

export function getSocket(): Socket | null {
  return socketInstance;
}

export function disconnectSocket(): void {
  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance = null;
  }
}

export async function uploadFileWithProgress(
  file: File,
  visibility: string,
  meetingId: string | null,
  onProgress: (pct: number) => void,
): Promise<{ file: { id: string; originalName: string } }> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('visibility', visibility);
  if (meetingId) formData.append('meetingId', meetingId);

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/files');
    xhr.withCredentials = true;
    if (memoryCsrfToken) {
      xhr.setRequestHeader('X-CSRF-Token', memoryCsrfToken);
    }
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        onProgress(Math.round((ev.loaded / ev.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch {
          reject(new Error('Invalid server response.'));
        }
      } else {
        try {
          const parsed = JSON.parse(xhr.responseText);
          reject(new Error(parsed?.error || 'Upload failed.'));
        } catch {
          reject(new Error(`Upload failed (${xhr.status}).`));
        }
      }
    };
    xhr.onerror = () => reject(new Error('Network error during file upload.'));
    xhr.send(formData);
  });
}
