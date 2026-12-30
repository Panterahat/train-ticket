import { OFFICIAL_PORTAL_CONFIG } from '../config/apiConfig';
import type { SessionFailureReason, SessionStatusResponse } from '../types/rail';
import {
  ETICKET_CONSOLE_SNIPPET,
  type SessionHeaderDraft,
  generateBookmarkletCode,
  parseSessionJsonDraft,
} from '../utils/webSessionStore';
import { createEl } from './dom';

export interface SessionModalContext {
  host: HTMLElement;
  currentStatus: SessionStatusResponse;
  currentDraft?: SessionHeaderDraft | null;
  clipboardWriteText?: (text: string) => Promise<void>;
  onSave: (draft: SessionHeaderDraft) => SessionStatusResponse;
  onClear: () => void;
  onOpenOfficialSite: (url?: string) => void;
  onClose?: () => void;
}

export function formatSessionReasonMessage(reason: SessionFailureReason): string {
  switch (reason) {
    case 'OK':
      return 'Official account session connected and ready.';
    case 'GUEST_MODE':
      return 'Guest Mode active. Searching seat matrices freely without signing in!';
    case 'EXPIRED_TOKEN':
      return 'This JWT token is expired. Log in again on eticket.railway.gov.bd and copy a fresh session.';
    case 'MISSING_DEVICE_HEADERS':
      return 'Both x-device-key and x-device-id are required along with your token.';
    case 'MISSING_TOKEN':
      return 'Paste your active session JSON or enter token, x-device-key, and x-device-id below.';
    case 'SCRIPT_ERROR':
      return 'Browser storage could not be accessed. Check site storage permissions.';
    case 'NO_TAB':
      return 'No saved session found. Paste your active eticket.railway.gov.bd session headers below.';
  }
}

export function renderSessionModal(context: SessionModalContext): () => void {
  const {
    host,
    currentStatus,
    currentDraft,
    clipboardWriteText = (text) => globalThis.navigator.clipboard.writeText(text),
    onSave,
    onClear,
    onOpenOfficialSite,
    onClose,
  } = context;
  const doc = host.ownerDocument;
  host.textContent = '';

  const backdrop = createEl(
    doc,
    'div',
    'fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-[2px] p-4',
  );
  backdrop.id = 'session-modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', 'session-modal-title');

  const panel = createEl(
    doc,
    'div',
    'rm-card w-full max-w-xl p-5 shadow-2xl text-slate-900 dark:text-slate-100',
  );

  const closeModal = () => {
    doc.removeEventListener('keydown', onKeyDown);
    host.textContent = '';
    onClose?.();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') closeModal();
  };
  doc.addEventListener('keydown', onKeyDown);
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) closeModal();
  });

  // Header
  const header = createEl(
    doc,
    'div',
    'flex items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3.5',
  );
  const titleWrap = createEl(doc, 'div');
  const title = createEl(
    doc,
    'h2',
    'text-base font-bold text-slate-900 dark:text-white',
    'Connect Official Session',
  );
  title.id = 'session-modal-title';
  titleWrap.append(
    title,
    createEl(
      doc,
      'p',
      'mt-0.5 text-xs text-slate-500 dark:text-slate-400',
      'Stored only in this browser’s localStorage; API requests go through /api/shohoz on this site.',
    ),
  );

  const closeBtn = createEl(doc, 'button', 'rm-btn-secondary px-2.5 py-1', '✕ Close');
  closeBtn.type = 'button';
  closeBtn.id = 'session-modal-close';
  closeBtn.addEventListener('click', closeModal);
  header.append(titleWrap, closeBtn);

  // Status Row
  const statusBox = createEl(
    doc,
    'div',
    currentStatus.connected
      ? 'mt-4 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-800 dark:text-emerald-200'
      : 'mt-4 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200',
  );
  statusBox.id = 'session-modal-status';
  const expiryNote =
    currentStatus.connected && currentStatus.session?.expiresAt
      ? ` (Expires ${new Date(currentStatus.session.expiresAt).toLocaleString()})`
      : '';
  statusBox.textContent = `${formatSessionReasonMessage(currentStatus.reason)}${expiryNote}`;

  // 1-Click Bookmarklet Card
  const bookmarkletCard = createEl(
    doc,
    'div',
    'mt-4 rounded-xl border border-emerald-500/35 bg-emerald-500/8 dark:bg-emerald-500/10 p-3.5 text-xs',
  );

  const bookmarkletTop = createEl(doc, 'div', 'flex flex-wrap items-center justify-between gap-2');
  bookmarkletTop.appendChild(
    createEl(
      doc,
      'span',
      'font-bold text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5',
      '⚡ 1-Click Bookmarklet (No DevTools F12 Required!)',
    ),
  );

  const bookmarkletCode = generateBookmarkletCode(
    typeof globalThis.location?.href === 'string'
      ? globalThis.location.href.split('#')[0]
      : 'https://trsin.raverahat.com/',
  );

  const bookmarkletActions = createEl(doc, 'div', 'flex items-center gap-1.5');

  const bookmarkletLink = createEl(
    doc,
    'a',
    'rm-btn-primary py-1 px-2.5 text-xs inline-flex items-center gap-1 font-semibold cursor-grab',
    '🚆 Sync BD Rail Session',
  ) as HTMLAnchorElement;
  bookmarkletLink.href = bookmarkletCode;
  bookmarkletLink.id = 'session-bookmarklet-link';
  bookmarkletLink.title = 'Drag this button to your browser bookmarks bar!';
  bookmarkletLink.setAttribute('aria-label', '1-Click Bookmarklet link for syncing session');
  bookmarkletLink.addEventListener('click', (event) => {
    if (globalThis.location?.hostname !== 'eticket.railway.gov.bd') {
      event.preventDefault();
      alert(
        'To use this 1-click sync:\n\n1. Drag this "🚆 Sync BD Rail Session" button to your Bookmarks Bar (or copy code below).\n2. Open eticket.railway.gov.bd and sign in.\n3. Click the bookmark in your browser bookmarks bar to sync your session here instantly!',
      );
    }
  });

  const copyBookmarkletBtn = createEl(
    doc,
    'button',
    'rm-btn-secondary py-1 px-2.5',
    '⧉ Copy Bookmarklet Code',
  );
  copyBookmarkletBtn.type = 'button';
  copyBookmarkletBtn.id = 'session-copy-bookmarklet';
  copyBookmarkletBtn.addEventListener('click', () => {
    void clipboardWriteText(bookmarkletCode)
      .then(() => {
        copyBookmarkletBtn.textContent = '✓ Bookmarklet Copied!';
        setTimeout(() => {
          copyBookmarkletBtn.textContent = '⧉ Copy Bookmarklet Code';
        }, 1500);
      })
      .catch(() => {
        copyBookmarkletBtn.textContent = 'Copy failed';
      });
  });

  bookmarkletActions.append(bookmarkletLink, copyBookmarkletBtn);
  bookmarkletTop.appendChild(bookmarkletActions);

  const bookmarkletInstructions = createEl(
    doc,
    'p',
    'mt-2 text-[11px] leading-relaxed text-emerald-800 dark:text-emerald-300',
    'Drag the button to your Bookmarks Bar. When logged in on eticket.railway.gov.bd, click the bookmark once — it extracts your token, x-device-key, and x-device-id and redirects back here securely via URL hash (#session=...) without sending headers to any server.',
  );

  bookmarkletCard.append(bookmarkletTop, bookmarkletInstructions);

  // Quick-Paste Helper
  const helperCard = createEl(
    doc,
    'div',
    'mt-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-3.5 text-xs',
  );
  const helperTop = createEl(doc, 'div', 'flex flex-wrap items-center justify-between gap-2');
  helperTop.appendChild(
    createEl(
      doc,
      'span',
      'font-semibold text-slate-700 dark:text-slate-200',
      'Manual Copy from eticket.railway.gov.bd DevTools Console',
    ),
  );
  const helperButtons = createEl(doc, 'div', 'flex items-center gap-1.5');
  const openSiteBtn = createEl(doc, 'button', 'rm-btn-secondary py-1 px-2.5', 'Open Site ↗');
  openSiteBtn.type = 'button';
  openSiteBtn.addEventListener('click', () => onOpenOfficialSite(OFFICIAL_PORTAL_CONFIG.homeUrl));

  const copySnippetBtn = createEl(
    doc,
    'button',
    'rm-btn-secondary py-1 px-2.5',
    '⧉ Copy Helper Snippet',
  );
  copySnippetBtn.type = 'button';
  copySnippetBtn.id = 'session-copy-snippet';
  copySnippetBtn.addEventListener('click', () => {
    void clipboardWriteText(ETICKET_CONSOLE_SNIPPET)
      .then(() => {
        copySnippetBtn.textContent = '✓ Snippet Copied!';
        setTimeout(() => {
          copySnippetBtn.textContent = '⧉ Copy Helper Snippet';
        }, 1500);
      })
      .catch(() => {
        copySnippetBtn.textContent = 'Copy failed';
      });
  });
  helperButtons.append(openSiteBtn, copySnippetBtn);
  helperTop.appendChild(helperButtons);

  const quickPasteArea = createEl(
    doc,
    'textarea',
    'rm-input mt-2.5 w-full min-h-[60px] font-mono text-[11px] font-normal resize-y',
  );
  quickPasteArea.id = 'session-quick-paste';
  quickPasteArea.placeholder =
    'Paste JSON output here: {"token":"...","deviceKey":"...","deviceId":"..."}';
  helperCard.append(
    helperTop,
    createEl(
      doc,
      'p',
      'mt-1 text-[11px] text-slate-500 dark:text-slate-400',
      '1. Sign in on eticket.railway.gov.bd  2. Open Console (F12) & run the copied snippet  3. Paste below.',
    ),
    quickPasteArea,
  );

  // Individual Inputs
  const form = createEl(doc, 'form', 'mt-4 flex flex-col gap-3');
  form.id = 'session-modal-form';

  const makeFieldLabel = (text: string, htmlFor: string) => {
    const lbl = createEl(
      doc,
      'label',
      'text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400',
      text,
    );
    lbl.htmlFor = htmlFor;
    return lbl;
  };

  const tokenWrap = createEl(doc, 'div', 'flex flex-col gap-1');
  const tokenRow = createEl(doc, 'div', 'flex items-center gap-2');
  const tokenInput = createEl(doc, 'input', 'rm-input flex-1 font-mono font-normal');
  tokenInput.type = 'password';
  tokenInput.id = 'session-token-input';
  tokenInput.placeholder = 'Bearer token or raw JWT';
  tokenInput.autocomplete = 'off';
  tokenInput.value = currentDraft?.token ?? currentStatus.session?.token ?? '';

  const toggleTokenBtn = createEl(doc, 'button', 'rm-btn-secondary py-2 px-2.5', 'Show');
  toggleTokenBtn.type = 'button';
  toggleTokenBtn.id = 'session-toggle-token';
  toggleTokenBtn.addEventListener('click', () => {
    const hidden = tokenInput.type === 'password';
    tokenInput.type = hidden ? 'text' : 'password';
    toggleTokenBtn.textContent = hidden ? 'Hide' : 'Show';
  });
  tokenRow.append(tokenInput, toggleTokenBtn);
  tokenWrap.append(makeFieldLabel('Token', tokenInput.id), tokenRow);

  const deviceGrid = createEl(doc, 'div', 'grid grid-cols-1 sm:grid-cols-2 gap-3');
  const keyWrap = createEl(doc, 'div', 'flex flex-col gap-1');
  const deviceKeyInput = createEl(doc, 'input', 'rm-input w-full font-mono font-normal');
  deviceKeyInput.type = 'text';
  deviceKeyInput.id = 'session-device-key-input';
  deviceKeyInput.placeholder = 'ssdk / x-device-key';
  deviceKeyInput.autocomplete = 'off';
  deviceKeyInput.value = currentDraft?.deviceKey ?? currentStatus.session?.deviceKey ?? '';
  keyWrap.append(makeFieldLabel('x-device-key', deviceKeyInput.id), deviceKeyInput);

  const idWrap = createEl(doc, 'div', 'flex flex-col gap-1');
  const deviceIdInput = createEl(doc, 'input', 'rm-input w-full font-mono font-normal');
  deviceIdInput.type = 'text';
  deviceIdInput.id = 'session-device-id-input';
  deviceIdInput.placeholder = 'uudid / x-device-id';
  deviceIdInput.autocomplete = 'off';
  deviceIdInput.value = currentDraft?.deviceId ?? currentStatus.session?.deviceId ?? '';
  idWrap.append(makeFieldLabel('x-device-id', deviceIdInput.id), deviceIdInput);

  deviceGrid.append(keyWrap, idWrap);

  const errorBox = createEl(
    doc,
    'p',
    'rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-700 dark:text-rose-300',
  );
  errorBox.id = 'session-modal-error';
  errorBox.hidden = true;
  errorBox.setAttribute('role', 'alert');

  quickPasteArea.addEventListener('input', () => {
    const parsed = parseSessionJsonDraft(quickPasteArea.value);
    if (!parsed) return;
    if (parsed.token) tokenInput.value = parsed.token;
    if (parsed.deviceKey) deviceKeyInput.value = parsed.deviceKey;
    if (parsed.deviceId) deviceIdInput.value = parsed.deviceId;
    errorBox.hidden = true;
  });

  // Action Buttons
  const actionsRow = createEl(
    doc,
    'div',
    'mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 dark:border-slate-800 pt-3.5',
  );
  const clearBtn = createEl(
    doc,
    'button',
    'rm-btn-secondary text-rose-600 dark:text-rose-400',
    'Clear Session',
  );
  clearBtn.type = 'button';
  clearBtn.id = 'session-clear-btn';
  clearBtn.addEventListener('click', () => {
    onClear();
    closeModal();
  });

  const rightActions = createEl(doc, 'div', 'flex items-center gap-2');
  const cancelBtn = createEl(doc, 'button', 'rm-btn-secondary', 'Cancel');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', closeModal);

  const saveBtn = createEl(doc, 'button', 'rm-btn-primary px-4', 'Save Session');
  saveBtn.type = 'submit';
  saveBtn.id = 'session-save-btn';

  rightActions.append(cancelBtn, saveBtn);
  actionsRow.append(clearBtn, rightActions);

  form.append(tokenWrap, deviceGrid, errorBox, actionsRow);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const res = onSave({
      token: tokenInput.value,
      deviceKey: deviceKeyInput.value,
      deviceId: deviceIdInput.value,
    });
    if (!res.connected || !res.session) {
      errorBox.textContent = formatSessionReasonMessage(res.reason);
      errorBox.hidden = false;
      return;
    }
    closeModal();
  });

  panel.append(header, statusBox, bookmarkletCard, helperCard, form);
  backdrop.appendChild(panel);
  host.appendChild(backdrop);

  return closeModal;
}
