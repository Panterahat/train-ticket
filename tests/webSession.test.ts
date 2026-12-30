import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatSessionReasonMessage, renderSessionModal } from '../src/ui/sessionModal';
import { applyThemeToDocument, resolveInitialTheme, toggleDocumentTheme } from '../src/utils/theme';
import {
  ETICKET_CONSOLE_SNIPPET,
  type SessionHeaderDraft,
  type WebSessionStorageAdapter,
  clearWebSession,
  consumeUrlHashSession,
  generateBookmarkletCode,
  getStoredWebSession,
  getStoredWebSessionDraft,
  parseHashSessionPayload,
  parseSessionJsonDraft,
  saveWebSession,
} from '../src/utils/webSessionStore';

function createMemoryStorage(): WebSessionStorageAdapter & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, val) => {
      data.set(key, val);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

function makeMockJwt(payload: Record<string, unknown>): string {
  const encode = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.sig`;
}

describe('Web Session Store, Session Modal & Theme Manager', () => {
  const NOW = 1_800_000_000_000;

  beforeEach(() => {
    document.body.textContent = '';
    document.documentElement.classList.remove('dark');
    delete document.documentElement.dataset.theme;
    localStorage.clear();
  });

  it('parses session JSON drafts across standard and fallback key aliases', () => {
    expect(ETICKET_CONSOLE_SNIPPET).toContain('copy(JSON.stringify(');
    expect(parseSessionJsonDraft('not json')).toBeNull();
    expect(parseSessionJsonDraft('[]')).toBeNull();
    expect(parseSessionJsonDraft('{}')).toBeNull();

    expect(
      parseSessionJsonDraft('{"token":"tok-1","deviceKey":"dk-1","deviceId":"di-1"}'),
    ).toEqual({
      token: 'tok-1',
      deviceKey: 'dk-1',
      deviceId: 'di-1',
    });

    expect(
      parseSessionJsonDraft('{"access_token":"tok-2","ssdk":"dk-2","uudid":"di-2"}'),
    ).toEqual({
      token: 'tok-2',
      deviceKey: 'dk-2',
      deviceId: 'di-2',
    });
  });

  it('generates bookmarklet code and parses session payloads from URL hash fragments', () => {
    const code = generateBookmarkletCode('https://trsin.raverahat.com/');
    expect(code).startsWith('javascript:');
    expect(code).toContain('eticket.railway.gov.bd');
    expect(code).toContain('https://trsin.raverahat.com/');

    expect(parseHashSessionPayload('')).toBeNull();
    expect(parseHashSessionPayload('#invalid')).toBeNull();
    expect(parseHashSessionPayload('#session=not-json')).toBeNull();

    const plain = '#session={"token":"tok-p","deviceKey":"dk-p","deviceId":"di-p"}';
    expect(parseHashSessionPayload(plain)).toEqual({
      token: 'tok-p',
      deviceKey: 'dk-p',
      deviceId: 'di-p',
    });

    const encoded = `#session=${encodeURIComponent(
      JSON.stringify({ token: 'tok-e', deviceKey: 'dk-e', deviceId: 'di-e' }),
    )}`;
    expect(parseHashSessionPayload(encoded)).toEqual({
      token: 'tok-e',
      deviceKey: 'dk-e',
      deviceId: 'di-e',
    });
  });

  it('consumes session from URL hash, saves it to storage, and clears URL hash bar', () => {
    const storage = createMemoryStorage();
    const validJwt = makeMockJwt({ exp: Math.floor((NOW + 600_000) / 1000) });
    const onClearHash = vi.fn();

    const invalidRes = consumeUrlHashSession('#session=invalid', storage, NOW, onClearHash);
    expect(invalidRes.imported).toBe(false);
    expect(onClearHash).not.toHaveBeenCalled();

    const validHash = `#session=${encodeURIComponent(
      JSON.stringify({ token: validJwt, deviceKey: 'dk-hash', deviceId: 'di-hash' }),
    )}`;
    const validRes = consumeUrlHashSession(validHash, storage, NOW, onClearHash);
    expect(validRes.imported).toBe(true);
    expect(validRes.status.connected).toBe(true);
    expect(validRes.status.session?.token).toBe(validJwt);
    expect(onClearHash).toHaveBeenCalledTimes(1);

    expect(getStoredWebSession(storage, NOW).connected).toBe(true);
  });

  it('saves, validates, reads, and clears local web session safely', () => {
    const storage = createMemoryStorage();
    const validJwt = makeMockJwt({ exp: Math.floor((NOW + 600_000) / 1000) });
    const expiredJwt = makeMockJwt({ exp: Math.floor((NOW - 1_000) / 1000) });

    expect(getStoredWebSession(null, NOW).reason).toBe('GUEST_MODE');
    expect(getStoredWebSession(storage, NOW).reason).toBe('GUEST_MODE');
    expect(getStoredWebSessionDraft(null)).toBeNull();
    expect(getStoredWebSessionDraft(storage)).toBeNull();

    const expiredRes = saveWebSession(
      { token: expiredJwt, deviceKey: 'dk', deviceId: 'di' },
      storage,
      NOW,
    );
    expect(expiredRes.reason).toBe('GUEST_MODE');
    expect(storage.data.size).toBe(0);

    const saved = saveWebSession(
      { token: `Bearer ${validJwt}`, deviceKey: 'dk-1', deviceId: 'di-1' },
      storage,
      NOW,
    );
    expect(saved.connected).toBe(true);
    expect(saved.session?.token).toBe(validJwt);

    expect(getStoredWebSessionDraft(storage)).toEqual({
      token: validJwt,
      deviceKey: 'dk-1',
      deviceId: 'di-1',
    });
    expect(getStoredWebSession(storage, NOW).connected).toBe(true);

    clearWebSession(storage);
    expect(getStoredWebSession(storage, NOW).reason).toBe('GUEST_MODE');

    const brokenStorage: WebSessionStorageAdapter = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    expect(getStoredWebSession(brokenStorage, NOW).reason).toBe('SCRIPT_ERROR');
    expect(getStoredWebSessionDraft(brokenStorage)).toBeNull();
    expect(
      saveWebSession({ token: validJwt, deviceKey: 'dk', deviceId: 'di' }, brokenStorage, NOW)
        .reason,
    ).toBe('SCRIPT_ERROR');
    clearWebSession(brokenStorage);
  });

  it('renders session modal, auto-fills quick-paste JSON, validates submit, toggles token, copies snippet, and clears', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const clipboardWriteText = vi.fn().mockResolvedValue(undefined);
    const onOpenOfficialSite = vi.fn();
    const onClear = vi.fn();
    const onClose = vi.fn();
    const onSave = vi.fn((draft: SessionHeaderDraft) => {
      if (!draft.deviceKey || !draft.deviceId) {
        return { connected: false, session: null, reason: 'MISSING_DEVICE_HEADERS' as const };
      }
      return {
        connected: true,
        session: {
          token: draft.token,
          deviceKey: draft.deviceKey,
          deviceId: draft.deviceId,
          expiresAt: null,
        },
        reason: 'OK' as const,
      };
    });

    renderSessionModal({
      host,
      currentStatus: { connected: false, session: null, reason: 'MISSING_TOKEN' },
      clipboardWriteText,
      onOpenOfficialSite,
      onSave,
      onClear,
      onClose,
    });

    expect(formatSessionReasonMessage('OK')).toContain('valid');
    expect(formatSessionReasonMessage('EXPIRED_TOKEN')).toContain('expired');
    expect(formatSessionReasonMessage('MISSING_DEVICE_HEADERS')).toContain('x-device-key');
    expect(formatSessionReasonMessage('MISSING_TOKEN')).toContain('Paste');
    expect(formatSessionReasonMessage('SCRIPT_ERROR')).toContain('storage');
    expect(formatSessionReasonMessage('NO_TAB')).toContain('No saved session');

    // 1-Click Bookmarklet elements rendering & copy
    const bookmarkletLink = document.getElementById(
      'session-bookmarklet-link',
    ) as HTMLAnchorElement;
    expect(bookmarkletLink.href).startsWith('javascript:');
    bookmarkletLink.click();

    const copyBookmarkletBtn = document.getElementById('session-copy-bookmarklet')!;
    copyBookmarkletBtn.click();
    await vi.waitFor(() => {
      expect(clipboardWriteText).toHaveBeenCalledWith(expect.stringStartingWith('javascript:'));
    });

    // Toggle password visibility (both directions)
    const tokenInput = document.getElementById('session-token-input') as HTMLInputElement;
    const toggleBtn = document.getElementById('session-toggle-token')!;
    expect(tokenInput.type).toBe('password');
    toggleBtn.click();
    expect(tokenInput.type).toBe('text');
    toggleBtn.click();
    expect(tokenInput.type).toBe('password');

    // Open official site button inside modal
    const openSiteButton = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Open Site'),
    );
    openSiteButton?.click();
    expect(onOpenOfficialSite).toHaveBeenCalledTimes(1);

    // Copy helper snippet (success path)
    document.getElementById('session-copy-snippet')!.click();
    await vi.waitFor(() => {
      expect(clipboardWriteText).toHaveBeenCalledWith(ETICKET_CONSOLE_SNIPPET);
    });

    // Quick-paste non-JSON / incomplete JSON -> submit shows inline validation error
    const pasteArea = document.getElementById('session-quick-paste') as HTMLTextAreaElement;
    pasteArea.value = 'not-json';
    pasteArea.dispatchEvent(new Event('input'));
    pasteArea.value = '{"token":"tok-only"}';
    pasteArea.dispatchEvent(new Event('input'));
    expect(tokenInput.value).toBe('tok-only');

    const form = document.getElementById('session-modal-form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(document.getElementById('session-modal-error')!.hidden).toBe(false);

    // Quick-paste complete JSON -> submit saves and closes modal
    pasteArea.value = '{"token":"tok-ok","deviceKey":"dk-ok","deviceId":"di-ok"}';
    pasteArea.dispatchEvent(new Event('input'));
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(onSave).toHaveBeenLastCalledWith({
      token: 'tok-ok',
      deviceKey: 'dk-ok',
      deviceId: 'di-ok',
    });
    expect(host.textContent).toBe('');
    expect(onClose).toHaveBeenCalledTimes(1);

    // Re-open with failing clipboard and draft -> test clear, Escape, and backdrop close
    const failingClipboard = vi.fn().mockRejectedValue(new Error('denied'));
    renderSessionModal({
      host,
      currentStatus: {
        connected: true,
        session: {
          token: 'tok-ok',
          deviceKey: 'dk-ok',
          deviceId: 'di-ok',
          expiresAt: NOW + 60_000,
        },
        reason: 'OK',
      },
      currentDraft: { token: 'tok-draft', deviceKey: 'dk-draft', deviceId: 'di-draft' },
      clipboardWriteText: failingClipboard,
      onOpenOfficialSite,
      onSave,
      onClear,
    });
    expect((document.getElementById('session-token-input') as HTMLInputElement).value).toBe(
      'tok-draft',
    );
    document.getElementById('session-copy-snippet')!.click();
    await vi.waitFor(() => {
      expect(document.getElementById('session-copy-snippet')?.textContent).toBe('Copy failed');
    });
    document.getElementById('session-clear-btn')!.click();
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(host.textContent).toBe('');

    // Escape key closes modal
    renderSessionModal({
      host,
      currentStatus: { connected: false, session: null, reason: 'MISSING_TOKEN' },
      clipboardWriteText,
      onOpenOfficialSite,
      onSave,
      onClear,
    });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(host.textContent).toBe('');

    // Backdrop click closes modal
    renderSessionModal({
      host,
      currentStatus: { connected: false, session: null, reason: 'MISSING_TOKEN' },
      clipboardWriteText,
      onOpenOfficialSite,
      onSave,
      onClear,
    });
    document.getElementById('session-modal-backdrop')!.click();
    expect(host.textContent).toBe('');
  });

  it('resolves, applies, and toggles light/dark themes persistently', () => {
    const store = createMemoryStorage();
    expect(resolveInitialTheme(store, false)).toBe('light');
    expect(resolveInitialTheme(store, true)).toBe('dark');

    applyThemeToDocument('dark', document, store);
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(resolveInitialTheme(store, false)).toBe('dark');

    expect(toggleDocumentTheme(document, store)).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    const brokenStore = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(resolveInitialTheme(brokenStore, true)).toBe('dark');
    expect(applyThemeToDocument('dark', document, brokenStore)).toBe('dark');
  });
});
