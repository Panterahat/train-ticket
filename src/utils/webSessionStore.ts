import { SESSION_STORAGE_KEYS, UI_STORAGE_KEYS } from '../config/apiConfig';
import type { SessionStatusResponse } from '../types/rail';
import { type MinimalStorageReader, readSessionFromStorage } from './sessionValidator';

export interface WebSessionStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SessionHeaderDraft {
  token: string;
  deviceKey: string;
  deviceId: string;
}

function buildKeyLookupExpr(keys: readonly string[]): string {
  return `${JSON.stringify(keys)}.map(k=>localStorage.getItem(k)).find(Boolean)||""`;
}

/**
 * One-line helper snippet users can paste in the DevTools Console on
 * https://eticket.railway.gov.bd/ to copy their active session JSON.
 */
export const ETICKET_CONSOLE_SNIPPET = `copy(JSON.stringify({token:${buildKeyLookupExpr(SESSION_STORAGE_KEYS.tokenCandidates)},deviceKey:${buildKeyLookupExpr(SESSION_STORAGE_KEYS.deviceKeyCandidates)},deviceId:${buildKeyLookupExpr(SESSION_STORAGE_KEYS.deviceIdCandidates)}}))`;

/**
 * Generates a 1-click bookmarklet JavaScript URI (javascript:(function(){...})())
 * that runs on https://eticket.railway.gov.bd/ and redirects to the site with #session=...
 */
export function generateBookmarkletCode(targetUrl?: string): string {
  const url = (
    targetUrl ??
    (typeof globalThis.location?.href === 'string'
      ? globalThis.location.href.split('#')[0]
      : 'https://train.raverahat.com/')
  ).trim();

  const script = `(function(){try{var k=${JSON.stringify(
    SESSION_STORAGE_KEYS.tokenCandidates,
  )},dk=${JSON.stringify(
    SESSION_STORAGE_KEYS.deviceKeyCandidates,
  )},di=${JSON.stringify(
    SESSION_STORAGE_KEYS.deviceIdCandidates,
  )};var g=function(a){for(var i=0;i<a.length;i++){var v=localStorage.getItem(a[i]);if(v){if(v.startsWith('"')&&v.endsWith('"'))v=v.slice(1,-1);return v.trim();}}return"";};var t=g(k),k1=g(dk),d1=g(di);if(!t){alert("BD Rail Matrix: No active session found on eticket.railway.gov.bd. Please log in first.");return;}var s=JSON.stringify({token:t,deviceKey:k1,deviceId:d1});window.location.href=${JSON.stringify(
    url,
  )}+"#session="+encodeURIComponent(s);}catch(e){alert("BD Rail Matrix: Failed to extract session.");}})()`;

  return `javascript:${script}`;
}

export function parseHashSessionPayload(hashStr: string): SessionHeaderDraft | null {
  if (!hashStr) return null;
  const raw = hashStr.replace(/^#/, '').trim();
  if (!raw) return null;

  let sessionVal: string | null = null;
  if (raw.startsWith('session=')) {
    sessionVal = raw.slice('session='.length);
  } else {
    const match = /(?:^|&)session=([^&]+)/i.exec(raw);
    if (match && match[1]) {
      sessionVal = match[1];
    }
  }

  if (!sessionVal) return null;

  let decoded = sessionVal;
  try {
    decoded = decodeURIComponent(sessionVal);
  } catch {
    // Fallback to raw value if decode fails
  }

  return parseSessionJsonDraft(decoded) ?? parseSessionJsonDraft(sessionVal);
}

export interface ConsumeHashSessionResult {
  imported: boolean;
  status: SessionStatusResponse;
  draft: SessionHeaderDraft | null;
}

export function consumeUrlHashSession(
  hash: string = globalThis.location?.hash ?? '',
  storage: WebSessionStorageAdapter | null = resolveDefaultStorage(),
  nowMs: number = Date.now(),
  onClearHash: () => void = () => {
    try {
      if (typeof globalThis.history?.replaceState === 'function' && globalThis.location) {
        const cleanUrl = globalThis.location.pathname + globalThis.location.search;
        globalThis.history.replaceState(null, '', cleanUrl);
      } else if (globalThis.location) {
        globalThis.location.hash = '';
      }
    } catch {
      // Ignore storage/location errors
    }
  },
): ConsumeHashSessionResult {
  const draft = parseHashSessionPayload(hash);
  if (!draft) {
    return {
      imported: false,
      status: { connected: false, session: null, reason: 'MISSING_TOKEN' },
      draft: null,
    };
  }

  const status = saveWebSession(draft, storage, nowMs);
  if (status.connected && status.session) {
    onClearHash();
    return {
      imported: true,
      status,
      draft,
    };
  }

  return {
    imported: false,
    status,
    draft,
  };
}

function pickFirstString(obj: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return '';
}

export function parseSessionJsonDraft(raw: string): SessionHeaderDraft | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) {
    return null;
  }

  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    const token = pickFirstString(record, SESSION_STORAGE_KEYS.tokenCandidates);
    const deviceKey = pickFirstString(record, [
      'deviceKey',
      'device_key',
      'device-key',
      ...SESSION_STORAGE_KEYS.deviceKeyCandidates,
    ]);
    const deviceId = pickFirstString(record, [
      'deviceId',
      'device_id',
      'device-id',
      ...SESSION_STORAGE_KEYS.deviceIdCandidates,
    ]);

    if (!token && !deviceKey && !deviceId) {
      return null;
    }

    return { token, deviceKey, deviceId };
  } catch {
    return null;
  }
}

function createDraftReader(draft: SessionHeaderDraft): MinimalStorageReader {
  const map: Record<string, string> = {
    token: draft.token,
    'x-device-key': draft.deviceKey,
    'x-device-id': draft.deviceId,
  };
  return {
    getItem(key: string): string | null {
      return Object.prototype.hasOwnProperty.call(map, key) ? (map[key] ?? null) : null;
    },
  };
}

function resolveDefaultStorage(): WebSessionStorageAdapter | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function getStoredWebSessionDraft(
  storage: WebSessionStorageAdapter | null = resolveDefaultStorage(),
): SessionHeaderDraft | null {
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(UI_STORAGE_KEYS.session);
    if (!raw) {
      return null;
    }
    return parseSessionJsonDraft(raw);
  } catch {
    return null;
  }
}

export function getStoredWebSession(
  storage: WebSessionStorageAdapter | null = resolveDefaultStorage(),
  nowMs: number = Date.now(),
): SessionStatusResponse {
  if (!storage) {
    return {
      connected: false,
      session: null,
      reason: 'SCRIPT_ERROR',
    };
  }

  let raw: string | null;
  try {
    raw = storage.getItem(UI_STORAGE_KEYS.session);
  } catch {
    return {
      connected: false,
      session: null,
      reason: 'SCRIPT_ERROR',
    };
  }

  if (!raw) {
    return {
      connected: false,
      session: null,
      reason: 'MISSING_TOKEN',
    };
  }

  const draft = parseSessionJsonDraft(raw);
  if (!draft) {
    return {
      connected: false,
      session: null,
      reason: 'MISSING_TOKEN',
    };
  }

  return readSessionFromStorage(createDraftReader(draft), nowMs);
}

export function saveWebSession(
  draft: SessionHeaderDraft,
  storage: WebSessionStorageAdapter | null = resolveDefaultStorage(),
  nowMs: number = Date.now(),
): SessionStatusResponse {
  const validated = readSessionFromStorage(createDraftReader(draft), nowMs);
  if (!validated.connected || !validated.session) {
    return validated;
  }

  if (storage) {
    try {
      storage.setItem(
        UI_STORAGE_KEYS.session,
        JSON.stringify({
          token: validated.session.token,
          deviceKey: validated.session.deviceKey,
          deviceId: validated.session.deviceId,
        }),
      );
    } catch {
      return {
        connected: false,
        session: null,
        reason: 'SCRIPT_ERROR',
      };
    }
  }

  return validated;
}

export function clearWebSession(
  storage: WebSessionStorageAdapter | null = resolveDefaultStorage(),
): void {
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(UI_STORAGE_KEYS.session);
  } catch {
    // Ignore storage removal errors in restricted environments
  }
}
