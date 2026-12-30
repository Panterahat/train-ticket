import {
  API_QUEUE_CONFIG,
  OFFICIAL_PORTAL_CONFIG,
  UI_STORAGE_KEYS,
  getTomorrowIsoDate,
  isSeatClass,
  isValidIsoDate,
} from './config/apiConfig';
import {
  SEAT_CLASSES,
  type DashboardMode,
  type LiveTripSummary,
  type RouteCellResult,
  type SeatClass,
  type SessionStatusResponse,
  type TrainDefinition,
} from './types/rail';
import { createDatePicker } from './ui/datePicker';
import { createEl } from './ui/dom';
import { type MatrixTableController, renderMatrixGrid } from './ui/renderMatrix';
import {
  type RouteResultsController,
  type RouteTrainViewModel,
  renderRouteResultsPanel,
} from './ui/routeResultsView';
import { createSearchableSelect } from './ui/searchableSelect';
import { renderSessionModal } from './ui/sessionModal';
import { renderSplitTicketModal } from './ui/splitTicketModal';
import { getNextAdvanceDates, renderTenDayStrip } from './ui/tenDayStrip';
import { type DayDirectResult, MatrixApiQueue } from './utils/apiQueue';
import {
  buildCsvFilename,
  buildMatrixClipboardTsv,
  buildMatrixCsv,
  triggerCsvDownload,
} from './utils/csvExport';
import { fetchLiveTrainRoute } from './utils/liveRoutes';
import { generateForwardRoutePairs } from './utils/matrixEngine';
import { applyThemeToDocument, resolveInitialTheme, toggleDocumentTheme } from './utils/theme';
import {
  findTrainsBetweenStations,
  formatStationLabel,
  formatTrainOptionLabel,
  getAllTrains,
  getAllUniqueStations,
  getTrainByIdOrNumber,
  searchTrains,
  sliceStationsBetween,
} from './utils/trainCatalog';
import {
  type SessionHeaderDraft,
  clearWebSession,
  consumeUrlHashSession,
  getOrCreateGuestSession,
  getStoredWebSession,
  getStoredWebSessionDraft,
  saveWebSession,
} from './utils/webSessionStore';
import { getAppBanner } from './version';

export interface DashboardDependencies {
  requestSession?: () => Promise<SessionStatusResponse>;
  saveSession?: (draft: SessionHeaderDraft) => SessionStatusResponse;
  clearSession?: () => void;
  getSessionDraft?: () => SessionHeaderDraft | null;
  openOfficialSite?: (url?: string) => void;
  apiQueue?: MatrixApiQueue;
  clipboardWriteText?: (text: string) => Promise<void>;
  downloadCsv?: (csv: string, filename: string) => boolean;
  loadLiveRoute?: (
    trainNumber: string,
    dateOfJourney: string,
  ) => Promise<{
    stations: string[];
    days: string[];
    stationTimes?: Record<string, { arrivalTime?: string; departureTime?: string }>;
  } | null>;
  trains?: readonly TrainDefinition[];
}

function createDefaultDependencies(): Required<DashboardDependencies> {
  return {
    async requestSession(): Promise<SessionStatusResponse> {
      return getStoredWebSession();
    },
    saveSession(draft: SessionHeaderDraft): SessionStatusResponse {
      return saveWebSession(draft);
    },
    clearSession(): void {
      clearWebSession();
    },
    getSessionDraft(): SessionHeaderDraft | null {
      return getStoredWebSessionDraft();
    },
    openOfficialSite(url = OFFICIAL_PORTAL_CONFIG.homeUrl): void {
      globalThis.window?.open?.(url, '_blank', 'noopener,noreferrer');
    },
    apiQueue: new MatrixApiQueue({
      cacheTtlMs: API_QUEUE_CONFIG.persistentCacheTtlMs,
      persistStorage: (() => {
        try {
          return globalThis.localStorage ?? null;
        } catch {
          return null;
        }
      })(),
    }),
    async clipboardWriteText(text: string): Promise<void> {
      await globalThis.navigator.clipboard.writeText(text);
    },
    downloadCsv: (csv, filename) => triggerCsvDownload(csv, filename),
    async loadLiveRoute(
      trainNumber: string,
      dateOfJourney: string,
    ): Promise<{
      stations: string[];
      days: string[];
      stationTimes?: Record<string, { arrivalTime?: string; departureTime?: string }>;
    } | null> {
      return await fetchLiveTrainRoute(trainNumber, dateOfJourney);
    },
    trains: getAllTrains(),
  };
}

function readPref(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writePref(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Ignore storage sandbox errors
  }
}

export async function mountDashboard(
  root: HTMLElement | null = document.getElementById('dashboard-root'),
  customDeps: DashboardDependencies = {},
): Promise<boolean> {
  if (!root) return false;

  const deps: Required<DashboardDependencies> = {
    ...createDefaultDependencies(),
    ...customDeps,
  };
  const doc = root.ownerDocument;
  const catalog = deps.trains;

  if (catalog.length === 0) {
    root.textContent = 'No train definitions loaded.';
    return false;
  }

  const prefersDark =
    typeof globalThis.matchMedia === 'function' &&
    globalThis.matchMedia('(prefers-color-scheme: dark)').matches;
  const initialTheme = resolveInitialTheme(globalThis.localStorage ?? null, prefersDark);
  applyThemeToDocument(initialTheme, doc, globalThis.localStorage ?? null);

  const savedTrainId = readPref(UI_STORAGE_KEYS.selectedTrainId);
  let selectedTrain: TrainDefinition =
    (savedTrainId ? getTrainByIdOrNumber(savedTrainId, catalog) : undefined) ?? catalog[0]!;

  const savedMode = readPref(UI_STORAGE_KEYS.dashboardMode);
  let activeMode: DashboardMode = savedMode === 'route' ? 'route' : 'train';

  const savedClass = readPref(UI_STORAGE_KEYS.selectedClass);
  let selectedClass: SeatClass = isSeatClass(savedClass) ? savedClass : 'S_CHAIR';
  let selectedDate = getTomorrowIsoDate();
  let isScanning = false;
  let scanningRouteTrainNumber: string | null = null;
  let currentResults = new Map<string, RouteCellResult>();
  let matrixController: MatrixTableController | null = null;
  let routeController: RouteResultsController | null = null;

  const allUniqueStations = getAllUniqueStations(catalog);
  const defaultRouteFrom =
    allUniqueStations.find((s) => s.toLowerCase() === 'dhaka') ?? allUniqueStations[0] ?? '';
  const defaultRouteTo =
    allUniqueStations.find(
      (s) => s.toLowerCase() === 'chattogram' && s.toLowerCase() !== defaultRouteFrom.toLowerCase(),
    ) ??
    allUniqueStations.find((s) => s.toLowerCase() !== defaultRouteFrom.toLowerCase()) ??
    '';
  let routeFromStation = defaultRouteFrom;
  let routeToStation = defaultRouteTo;
  let routeHasLiveDirectData = false;
  let routeLiveTripsByTrain = new Map<string, LiveTripSummary>();
  let routeExpandedTrains = new Set<string>();
  let routeTrains: RouteTrainViewModel[] = [];
  const loadedLiveRouteByTrain = new Map<
    string,
    {
      stations: string[];
      days: string[];
      stationTimes?: Record<string, { arrivalTime?: string; departureTime?: string }>;
    }
  >();

  root.textContent = '';
  root.dataset.app = getAppBanner();

  const shell = createEl(doc, 'div', 'min-h-screen flex flex-col');

  // Top Header
  const topNav = createEl(
    doc,
    'header',
    'border-b border-slate-200 dark:border-slate-800/90 bg-white dark:bg-[#0F1523] px-4 sm:px-6 py-3 shadow-2xs',
  );
  const navInner = createEl(
    doc,
    'div',
    'mx-auto max-w-[1400px] flex flex-wrap items-center justify-between gap-3',
  );
  const brandGroup = createEl(doc, 'div', 'flex flex-wrap items-center gap-3');
  const logoBadge = createEl(doc, 'div', 'flex items-center gap-2');
  logoBadge.append(
    createEl(
      doc,
      'span',
      'inline-flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-bold text-base',
      '🚆',
    ),
    createEl(
      doc,
      'h1',
      'text-lg font-bold tracking-tight text-slate-900 dark:text-white',
      'BD Rail Matrix',
    ),
  );

  const statusBadge = createEl(doc, 'button', 'rm-pill-disconnected', 'Checking session…');
  statusBadge.type = 'button';
  statusBadge.id = 'dashboard-status-badge';
  brandGroup.append(logoBadge, statusBadge);

  const headerActions = createEl(doc, 'div', 'flex flex-wrap items-center gap-2.5');
  const trainSearchInput = createEl(doc, 'input', 'rm-input w-48 sm:w-56 py-1.5');
  trainSearchInput.type = 'search';
  trainSearchInput.id = 'dashboard-train-search';
  trainSearchInput.placeholder = 'Filter trains or stations…';
  trainSearchInput.setAttribute('aria-label', 'Filter trains or stations');

  const themeToggleBtn = createEl(doc, 'button', 'rm-btn-secondary py-1.5');
  themeToggleBtn.type = 'button';
  themeToggleBtn.id = 'dashboard-theme-toggle';
  const syncThemeBtn = (mode: 'light' | 'dark') => {
    themeToggleBtn.textContent = mode === 'dark' ? '☀ / ☾ Dark' : '☀ / ☾ Light';
    themeToggleBtn.dataset.mode = mode;
  };
  syncThemeBtn(initialTheme);

  const openOfficialBtn = createEl(doc, 'button', 'rm-btn-primary py-1.5', '↗ Open Official Site');
  openOfficialBtn.type = 'button';
  openOfficialBtn.id = 'dashboard-open-official';
  openOfficialBtn.addEventListener('click', () =>
    deps.openOfficialSite(OFFICIAL_PORTAL_CONFIG.homeUrl),
  );

  headerActions.append(trainSearchInput, themeToggleBtn, openOfficialBtn);
  navInner.append(brandGroup, headerActions);
  topNav.appendChild(navInner);

  // Main Workspace
  const main = createEl(
    doc,
    'main',
    'mx-auto w-full max-w-[1400px] flex-1 px-4 sm:px-6 py-5 flex flex-col gap-4',
  );

  const controlsCard = createEl(doc, 'section', 'rm-card p-4 flex flex-col gap-3.5');

  // Mode Toggle Bar (By Train vs By Route From -> To)
  const modeBar = createEl(doc, 'div', 'flex flex-wrap items-center justify-between gap-2');
  const modeToggleGroup = createEl(
    doc,
    'div',
    'inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0F172A] p-0.5',
  );
  modeToggleGroup.setAttribute('role', 'tablist');
  modeToggleGroup.setAttribute('aria-label', 'Search mode');

  const modeTrainBtn = createEl(doc, 'button', 'rm-pill-active', 'By Train');
  modeTrainBtn.type = 'button';
  modeTrainBtn.id = 'dashboard-mode-train';
  modeTrainBtn.setAttribute('role', 'tab');

  const modeRouteBtn = createEl(doc, 'button', 'rm-pill-inactive', 'By Route (From → To)');
  modeRouteBtn.type = 'button';
  modeRouteBtn.id = 'dashboard-mode-route';
  modeRouteBtn.setAttribute('role', 'tab');

  modeToggleGroup.append(modeTrainBtn, modeRouteBtn);
  const modeHint = createEl(
    doc,
    'span',
    'text-[11px] text-slate-500 dark:text-slate-400',
    'Pick one train to inspect its full origin × destination matrix.',
  );
  modeHint.id = 'dashboard-mode-hint';
  modeBar.append(modeToggleGroup, modeHint);

  const controlsRow = createEl(doc, 'div', 'flex flex-wrap items-center justify-between gap-3');
  const leftInputs = createEl(doc, 'div', 'flex flex-wrap items-center gap-2.5');

  const trainSelect = createEl(doc, 'select', 'rm-input');
  trainSelect.id = 'dashboard-train-select';
  trainSelect.setAttribute('aria-label', 'Select intercity train');

  const fromSelect = createEl(doc, 'select', 'rm-input');
  fromSelect.id = 'dashboard-from-select';
  fromSelect.setAttribute('aria-label', 'Current boarding station');

  const toSelect = createEl(doc, 'select', 'rm-input');
  toSelect.id = 'dashboard-to-select';
  toSelect.setAttribute('aria-label', 'Destination station');

  const routeFromSelect = createEl(doc, 'select', 'rm-input');
  routeFromSelect.id = 'route-from-select';
  routeFromSelect.setAttribute('aria-label', 'Route starting station');

  const routeToSelect = createEl(doc, 'select', 'rm-input');
  routeToSelect.id = 'route-to-select';
  routeToSelect.setAttribute('aria-label', 'Route ending station');

  for (const station of allUniqueStations) {
    const label = formatStationLabel(station);
    const fromOpt = createEl(doc, 'option', undefined, label);
    fromOpt.value = station;
    routeFromSelect.appendChild(fromOpt);

    const toOpt = createEl(doc, 'option', undefined, label);
    toOpt.value = station;
    routeToSelect.appendChild(toOpt);
  }
  routeFromSelect.value = routeFromStation;
  routeToSelect.value = routeToStation;

  const dateWrap = createEl(doc, 'div', 'inline-flex items-center gap-1.5');
  const datePicker = createDatePicker({
    doc,
    initialDate: selectedDate,
    onSelect: (iso) => {
      if (isScanning) {
        deps.apiQueue.cancelActiveScan();
        isScanning = false;
        scanningRouteTrainNumber = null;
        syncScanButtonUi();
        routeController?.setScanningState(false, null);
      }
      selectedDate = iso;
      if (activeMode === 'route') {
        routeHasLiveDirectData = false;
        routeLiveTripsByTrain = new Map();
        dateOffTag.hidden = true;
        rebuildRouteResults(true);
      } else {
        syncRunningDaysStrip();
        void syncLiveTrainRoute();
      }
    },
  });
  const dateInput = datePicker.input;

  const dateOffTag = createEl(
    doc,
    'span',
    'rounded-full bg-rose-500/15 text-rose-700 dark:text-rose-300 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide',
    'OFF',
  );
  dateOffTag.id = 'dashboard-date-off-tag';
  dateOffTag.hidden = true;
  dateWrap.append(datePicker.root, dateOffTag);

  const classPillsGroup = createEl(
    doc,
    'div',
    'inline-flex flex-wrap items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0F172A] p-0.5',
  );
  classPillsGroup.id = 'dashboard-class-pills';
  classPillsGroup.setAttribute('role', 'group');

  let detectedClasses = new Set<SeatClass>();
  const classButtons = new Map<SeatClass, HTMLButtonElement>();
  const syncClassPillStyles = () => {
    const restrictToDetected = detectedClasses.size > 0;
    if (restrictToDetected && !detectedClasses.has(selectedClass)) {
      const firstAvailable = SEAT_CLASSES.find((cls) => detectedClasses.has(cls));
      if (firstAvailable) {
        selectedClass = firstAvailable;
      }
    }

    const seatTotals = new Map<SeatClass, number>();
    if (activeMode === 'route') {
      for (const rt of routeTrains) {
        if (rt.liveTrip) {
          for (const [cls, info] of Object.entries(rt.liveTrip.byClass) as Array<
            [SeatClass, { seats?: number }]
          >) {
            const seats = info?.seats ?? 0;
            if (seats > 0) {
              seatTotals.set(cls, (seatTotals.get(cls) ?? 0) + seats);
            }
          }
        }
      }
    } else {
      for (const cell of currentResults.values()) {
        for (const [cls, info] of Object.entries(cell.byClass) as Array<
          [SeatClass, { seats?: number }]
        >) {
          const seats = info?.seats ?? 0;
          if (seats > 0) {
            seatTotals.set(cls, (seatTotals.get(cls) ?? 0) + seats);
          }
        }
      }
    }

    for (const cls of SEAT_CLASSES) {
      const btn = classButtons.get(cls);
      if (!btn) continue;
      btn.hidden = restrictToDetected && !detectedClasses.has(cls);
      const active = cls === selectedClass;
      const total = seatTotals.get(cls) ?? 0;
      const label = total > 0 ? `${cls} (${total})` : cls;
      btn.setAttribute('aria-pressed', String(active));
      btn.className = active ? 'rm-pill-active' : 'rm-pill-inactive';
      btn.textContent = active ? `✓ ${label}` : label;
    }
  };

  for (const cls of SEAT_CLASSES) {
    const pill = createEl(doc, 'button');
    pill.type = 'button';
    pill.dataset.seatClass = cls;
    pill.addEventListener('click', () => {
      if (selectedClass === cls) return;
      selectedClass = cls;
      writePref(UI_STORAGE_KEYS.selectedClass, cls);
      syncClassPillStyles();
      if (activeMode === 'route') {
        routeController?.refreshClass(selectedClass);
        updateRouteEstimate();
      } else {
        matrixController?.applyResultsMap(currentResults, selectedClass);
      }
      renderTenDayStripIfVisible();
    });
    classButtons.set(cls, pill);
    classPillsGroup.appendChild(pill);
  }
  syncClassPillStyles();
  const wrapControl = (labelText: string, control: HTMLElement): HTMLElement => {
    const field = createEl(doc, 'div', 'flex flex-col gap-1');
    field.append(
      createEl(
        doc,
        'label',
        'text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400',
        labelText,
      ),
      control,
    );
    return field;
  };

  const trainSearchable = createSearchableSelect({
    doc,
    select: trainSelect,
    placeholder: 'Select train',
    searchPlaceholder: 'Search train name or number...',
    onSearch: () => {
      if (trainSearchInput.value) {
        trainSearchInput.value = '';
        populateTrainOptions('');
      }
    },
    onSelect: () => {
      trainSelect.dispatchEvent(new Event('change'));
    },
  });

  const fromSearchable = createSearchableSelect({
    doc,
    select: fromSelect,
    placeholder: 'Select origin',
    searchPlaceholder: 'Search origin station...',
    onSelect: () => {
      fromSelect.dispatchEvent(new Event('change'));
    },
  });

  const toSearchable = createSearchableSelect({
    doc,
    select: toSelect,
    placeholder: 'Select destination',
    searchPlaceholder: 'Search destination station...',
    onSelect: () => {
      toSelect.dispatchEvent(new Event('change'));
    },
  });

  const routeFromSearchable = createSearchableSelect({
    doc,
    select: routeFromSelect,
    placeholder: 'Starting station',
    searchPlaceholder: 'Search starting station...',
    onSelect: () => {
      routeFromSelect.dispatchEvent(new Event('change'));
    },
  });

  const routeToSearchable = createSearchableSelect({
    doc,
    select: routeToSelect,
    placeholder: 'Ending station',
    searchPlaceholder: 'Search ending station...',
    onSelect: () => {
      routeToSelect.dispatchEvent(new Event('change'));
    },
  });

  const routeSwapBtn = createEl(doc, 'button', 'rm-btn-secondary py-2 px-2.5 self-end', '⇄');
  routeSwapBtn.type = 'button';
  routeSwapBtn.id = 'route-swap-btn';
  routeSwapBtn.title = 'Swap origin and destination stations';
  routeSwapBtn.setAttribute('aria-label', 'Swap origin and destination stations');

  const trainField = wrapControl('Select Train', trainSearchable.root);
  const fromField = wrapControl('Select Origin', fromSearchable.root);
  const toField = wrapControl('Select Destination', toSearchable.root);
  const routeFromField = wrapControl('From Station', routeFromSearchable.root);
  const routeToField = wrapControl('To Station', routeToSearchable.root);

  leftInputs.append(
    trainField,
    fromField,
    toField,
    routeFromField,
    routeSwapBtn,
    routeToField,
    wrapControl('Journey Date', dateWrap),
    wrapControl('Seat Class', classPillsGroup),
  );

  const rightButtons = createEl(doc, 'div', 'flex flex-wrap items-center gap-2');
  const exportCsvBtn = createEl(doc, 'button', 'rm-btn-secondary', '⇩ Export CSV');
  exportCsvBtn.type = 'button';
  exportCsvBtn.id = 'dashboard-export-csv';

  const copyMatrixBtn = createEl(doc, 'button', 'rm-btn-secondary', '⧉ Copy Matrix');
  copyMatrixBtn.type = 'button';
  copyMatrixBtn.id = 'dashboard-copy-matrix';

  const scanBtn = createEl(doc, 'button', 'rm-btn-primary px-4', '⟳ Scan Matrix');
  scanBtn.type = 'button';
  scanBtn.id = 'dashboard-scan-btn';

  const findTrainsBtn = createEl(doc, 'button', 'rm-btn-primary px-4', '🔍 Find Trains');
  findTrainsBtn.type = 'button';
  findTrainsBtn.id = 'route-find-trains-btn';

  const checkTenDaysBtn = createEl(doc, 'button', 'rm-btn-secondary', '📅 Next 10 Days');
  checkTenDaysBtn.type = 'button';
  checkTenDaysBtn.id = 'dashboard-check-10days-btn';
  checkTenDaysBtn.title = 'Check direct seat availability across the next 10 days';

  rightButtons.append(exportCsvBtn, copyMatrixBtn, checkTenDaysBtn, scanBtn, findTrainsBtn);
  controlsRow.append(leftInputs, rightButtons);

  const progressBox = createEl(
    doc,
    'div',
    'rounded-xl bg-emerald-500/8 dark:bg-emerald-500/10 border border-emerald-500/20 px-3.5 py-2.5 flex flex-col gap-2',
  );
  const progressTrack = createEl(
    doc,
    'div',
    'h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800',
  );
  const progressFill = createEl(doc, 'div', 'h-full bg-emerald-500 transition-all duration-150');
  progressFill.id = 'dashboard-progress-fill';
  progressFill.style.width = '0%';
  progressTrack.appendChild(progressFill);

  const progressCaptionRow = createEl(
    doc,
    'div',
    'flex flex-wrap items-center justify-between gap-2',
  );
  const progressCaption = createEl(
    doc,
    'div',
    'text-xs font-medium text-emerald-800 dark:text-emerald-300',
  );
  progressCaption.id = 'dashboard-progress-text';

  const clearCacheBtn = createEl(
    doc,
    'button',
    'text-[11px] font-semibold text-slate-500 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-300 underline cursor-pointer',
    'Clear 15m cache',
  );
  clearCacheBtn.type = 'button';
  clearCacheBtn.id = 'dashboard-clear-cache-btn';
  clearCacheBtn.hidden = deps.apiQueue.getCacheSize() === 0;
  progressCaptionRow.append(progressCaption, clearCacheBtn);

  const runningDaysRow = createEl(doc, 'div', 'flex flex-wrap items-center gap-1.5 text-[11px]');
  runningDaysRow.id = 'dashboard-running-days';
  runningDaysRow.hidden = true;
  runningDaysRow.setAttribute('aria-label', 'Train running and off days');

  const tenDayStripHost = createEl(doc, 'div');
  tenDayStripHost.id = 'dashboard-tenday-host';
  tenDayStripHost.hidden = true;

  progressBox.append(progressTrack, progressCaptionRow);
  controlsCard.append(modeBar, controlsRow, runningDaysRow, tenDayStripHost, progressBox);

  // Inline 401/403 Re-Authentication Banner
  const authBanner = createEl(
    doc,
    'section',
    'rounded-2xl border border-amber-500/40 bg-amber-500/12 dark:bg-amber-500/15 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs',
  );
  authBanner.id = 'dashboard-auth-banner';
  authBanner.hidden = true;
  authBanner.setAttribute('role', 'alert');

  const authMessage = createEl(doc, 'p', 'font-medium text-amber-900 dark:text-amber-200');
  authMessage.id = 'dashboard-auth-message';

  const authActions = createEl(doc, 'div', 'flex flex-wrap items-center gap-2');
  const authConnectBtn = createEl(
    doc,
    'button',
    'rm-btn-primary py-1.5',
    'Connect Session',
  );
  authConnectBtn.type = 'button';
  authConnectBtn.id = 'dashboard-auth-connect';

  const authLoginBtn = createEl(
    doc,
    'button',
    'rm-btn-secondary py-1.5',
    'Log in on eticket.railway.gov.bd ↗',
  );
  authLoginBtn.type = 'button';
  authLoginBtn.id = 'dashboard-auth-login';
  authLoginBtn.addEventListener('click', () =>
    deps.openOfficialSite(OFFICIAL_PORTAL_CONFIG.homeUrl),
  );

  const authRetryBtn = createEl(doc, 'button', 'rm-btn-secondary py-1.5', 'Retry');
  authRetryBtn.type = 'button';
  authRetryBtn.id = 'dashboard-retry-btn';

  authActions.append(authConnectBtn, authLoginBtn, authRetryBtn);
  authBanner.append(authMessage, authActions);

  // Rate-Limit (HTTP 429) Cooldown Banner
  const rateLimitBanner = createEl(
    doc,
    'section',
    'rounded-2xl border border-rose-500/40 bg-rose-500/10 dark:bg-rose-500/15 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs',
  );
  rateLimitBanner.id = 'dashboard-rate-limit-banner';
  rateLimitBanner.hidden = true;
  rateLimitBanner.setAttribute('role', 'alert');

  const rateLimitMessage = createEl(doc, 'p', 'font-medium text-rose-800 dark:text-rose-200');
  rateLimitMessage.id = 'dashboard-rate-limit-message';
  rateLimitBanner.appendChild(rateLimitMessage);

  const matrixCard = createEl(doc, 'section', 'rm-card p-4 sm:p-5');
  matrixCard.id = 'dashboard-matrix-card';

  const modalHost = createEl(doc, 'div');
  modalHost.id = 'dashboard-modal-host';

  main.append(controlsCard, authBanner, rateLimitBanner, matrixCard);

  // Unofficial Read-Only Footer
  const footer = createEl(
    doc,
    'footer',
    'py-4 px-4 text-center text-xs text-slate-500 dark:text-slate-400',
  );
  const createFooterLink = (label: string, href: string) => {
    const link = createEl(
      doc,
      'a',
      'font-semibold text-emerald-600 dark:text-emerald-400 hover:underline',
      label,
    );
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  };

  const disclaimerLine = createEl(doc, 'p');
  disclaimerLine.append(
    createEl(
      doc,
      'span',
      undefined,
      'Disclaimer: This is an unofficial, open-source informational tool. Not affiliated with Bangladesh Railway or Shohoz. Purchase official tickets at ',
    ),
    createFooterLink('eticket.railway.gov.bd', OFFICIAL_PORTAL_CONFIG.homeUrl),
    createEl(doc, 'span', undefined, '. | Repo: '),
    createFooterLink(OFFICIAL_PORTAL_CONFIG.repoSlug, OFFICIAL_PORTAL_CONFIG.repoUrl),
  );

  const developerLine = createEl(doc, 'p', 'mt-1');
  developerLine.append(
    createEl(doc, 'span', undefined, `Developed by ${OFFICIAL_PORTAL_CONFIG.developerName} • `),
    createFooterLink('GitHub', OFFICIAL_PORTAL_CONFIG.developerGithubUrl),
    createEl(doc, 'span', undefined, ' • '),
    createFooterLink('LinkedIn', OFFICIAL_PORTAL_CONFIG.developerLinkedinUrl),
  );

  footer.append(disclaimerLine, developerLine);

  shell.append(topNav, main, footer, modalHost);
  root.appendChild(shell);

  const syncClearCacheBtn = () => {
    clearCacheBtn.hidden = deps.apiQueue.getCacheSize() === 0;
  };

  const setProgressText = (text: string, pct: number) => {
    progressFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    progressCaption.textContent = text;
    syncClearCacheBtn();
  };

  const syncScanButtonUi = () => {
    scanBtn.textContent = isScanning ? '✕ Cancel' : '⟳ Scan Matrix';
    scanBtn.className = isScanning ? 'rm-btn-danger' : 'rm-btn-primary px-4';
  };

  const formatSessionCountdown = (msRemaining: number): string => {
    if (msRemaining <= 0) return 'Expired';
    const totalSec = Math.ceil(msRemaining / 1000);
    if (totalSec < 60) return `${totalSec}s left`;
    const totalMin = Math.ceil(totalSec / 60);
    if (totalMin < 60) return `${totalMin}m left`;
    const hours = Math.floor(totalMin / 60);
    const mins = totalMin % 60;
    return mins === 0 ? `${hours}h left` : `${hours}h ${mins}m left`;
  };

  let sessionCountdownTimerId: ReturnType<typeof setInterval> | null = null;

  const stopSessionCountdown = () => {
    if (sessionCountdownTimerId !== null) {
      clearInterval(sessionCountdownTimerId);
      sessionCountdownTimerId = null;
    }
  };

  const renderSessionBadgeNow = (status: SessionStatusResponse): number | null => {
    if (status.session?.isGuest) {
      statusBadge.className = 'rm-pill-connected';
      statusBadge.textContent = '● Guest Mode (No Login Required)';
      statusBadge.title = 'Searching seat availability in Guest Mode (No sign-in required)';
      return null;
    }
    if (!status.connected) {
      statusBadge.className = 'rm-pill-disconnected';
      statusBadge.textContent = '● Disconnected';
      statusBadge.title = 'Click to configure session headers';
      return null;
    }

    const expiresAt = status.session?.expiresAt ?? null;
    if (expiresAt === null) {
      statusBadge.className = 'rm-pill-connected';
      statusBadge.textContent = '● Connected (Official Session)';
      statusBadge.title = 'Connected with official eticket.railway.gov.bd account headers';
      return null;
    }

    const remaining = expiresAt - Date.now();
    if (remaining <= 0) {
      statusBadge.className = 'rm-pill-disconnected';
      statusBadge.textContent = '● Session expired — Reconnect';
      statusBadge.title = `Session expired at ${new Date(expiresAt).toLocaleString()}. Click to reconnect.`;
      return 0;
    }

    const label = formatSessionCountdown(remaining);
    const isWarning = remaining < 5 * 60_000;
    statusBadge.className = isWarning ? 'rm-pill-disconnected' : 'rm-pill-connected';
    statusBadge.textContent = `● Connected • ${label}`;
    statusBadge.title = `Official session expires at ${new Date(expiresAt).toLocaleString()}`;
    return remaining;
  };

  const syncSessionBadgeUi = (status: SessionStatusResponse) => {
    stopSessionCountdown();
    const remaining = renderSessionBadgeNow(status);
    if (remaining !== null && remaining > 0) {
      const intervalMs = remaining < 2 * 60_000 ? 1_000 : 30_000;
      sessionCountdownTimerId = setInterval(() => {
        const nextRemaining = renderSessionBadgeNow(status);
        if (nextRemaining === null || nextRemaining <= 0) {
          stopSessionCountdown();
          return;
        }
        // Switch from 30s tick to 1s tick once under 2 minutes remaining
        if (intervalMs > 1_000 && nextRemaining < 2 * 60_000) {
          syncSessionBadgeUi(status);
        }
      }, intervalMs);
    }
  };

  const populateTrainOptions = (filterQuery: string) => {
    const matches = searchTrains(filterQuery, catalog);
    const list = matches.length > 0 ? matches : catalog;
    trainSelect.textContent = '';

    for (const train of list) {
      const opt = createEl(doc, 'option', undefined, formatTrainOptionLabel(train));
      opt.value = train.id;
      trainSelect.appendChild(opt);
    }

    selectedTrain = list.find((t) => t.id === selectedTrain.id) ?? list[0]!;
    trainSelect.value = selectedTrain.id;
    trainSearchable.syncFromSelect();
  };

  const getActiveStations = (): string[] => {
    const all = selectedTrain.stations;
    if (all.length < 2) return [...all];
    const fromIdx = Math.max(0, all.indexOf(fromSelect.value));
    const rawToIdx = all.indexOf(toSelect.value);
    const toIdx = rawToIdx > fromIdx ? rawToIdx : all.length - 1;
    return all.slice(fromIdx, toIdx + 1);
  };

  const populateStationRangeOptions = () => {
    const stations = selectedTrain.stations;
    fromSelect.textContent = '';
    toSelect.textContent = '';

    for (let i = 0; i < stations.length - 1; i += 1) {
      const code = stations[i]!;
      const opt = createEl(doc, 'option', undefined, `From: ${formatStationLabel(code)}`);
      opt.value = code;
      fromSelect.appendChild(opt);
    }

    for (let i = 1; i < stations.length; i += 1) {
      const code = stations[i]!;
      const opt = createEl(doc, 'option', undefined, `To: ${formatStationLabel(code)}`);
      opt.value = code;
      toSelect.appendChild(opt);
    }

    fromSelect.value = stations[0] ?? '';
    toSelect.value = stations[stations.length - 1] ?? '';
    fromSearchable.syncFromSelect();
    toSearchable.syncFromSelect();
  };

  const syncToOptionsForFrom = () => {
    const stations = selectedTrain.stations;
    const fromIdx = Math.max(0, stations.indexOf(fromSelect.value));
    const prevTo = toSelect.value;
    toSelect.textContent = '';

    for (let i = fromIdx + 1; i < stations.length; i += 1) {
      const code = stations[i]!;
      const opt = createEl(doc, 'option', undefined, `To: ${formatStationLabel(code)}`);
      opt.value = code;
      toSelect.appendChild(opt);
    }

    const stillValid = stations.indexOf(prevTo) > fromIdx;
    toSelect.value = stillValid ? prevTo : (stations[stations.length - 1] ?? '');
    toSearchable.syncFromSelect();
  };

  let liveStationTimes: Record<string, { arrivalTime?: string; departureTime?: string }> = {};

  let rateLimitTimerId: ReturnType<typeof setInterval> | null = null;
  let rateLimitRemainingSec = 0;

  const formatCountdown = (seconds: number): string => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  const clearRateLimitCooldown = () => {
    if (rateLimitTimerId !== null) {
      clearInterval(rateLimitTimerId);
      rateLimitTimerId = null;
    }
    rateLimitRemainingSec = 0;
    rateLimitBanner.hidden = true;
    scanBtn.disabled = false;
    findTrainsBtn.disabled = false;
    checkTenDaysBtn.disabled = false;
    routeController?.setRateLimitDisabled(false);
  };

  const startRateLimitCooldown = (cooldownSeconds: number) => {
    clearRateLimitCooldown();
    rateLimitRemainingSec = Math.max(1, Math.round(cooldownSeconds));
    scanBtn.disabled = true;
    findTrainsBtn.disabled = true;
    checkTenDaysBtn.disabled = true;
    routeController?.setRateLimitDisabled(true);
    rateLimitBanner.hidden = false;
    rateLimitMessage.textContent = `Too many requests (HTTP 429). Scanning paused to protect your session — please wait ${formatCountdown(rateLimitRemainingSec)} before trying again.`;

    rateLimitTimerId = setInterval(() => {
      rateLimitRemainingSec -= 1;
      if (rateLimitRemainingSec <= 0) {
        clearRateLimitCooldown();
        return;
      }
      rateLimitMessage.textContent = `Too many requests (HTTP 429). Scanning paused to protect your session — please wait ${formatCountdown(rateLimitRemainingSec)} before trying again.`;
    }, 1_000);
  };

  const formatAgeLabel = (oldestFetchedAt: number): string => {
    const mins = Math.floor(Math.max(0, Date.now() - oldestFetchedAt) / 60_000);
    if (mins < 1) return 'just now';
    return `${mins}m ago`;
  };

  const rebuildMatrix = (resetCache = true) => {
    const activeStations = getActiveStations();
    const pairs = generateForwardRoutePairs(activeStations);

    if (resetCache) {
      currentResults = new Map();
      detectedClasses = new Set();
      // Hydrate any valid entries already stored in the persistent shared cache
      for (const pair of pairs) {
        const cached = deps.apiQueue.readCachedCellForTrain(
          selectedTrain.number,
          selectedDate,
          pair,
          selectedClass,
        );
        if (cached) {
          currentResults.set(pair.key, cached);
          for (const cls of Object.keys(cached.byClass) as SeatClass[]) {
            detectedClasses.add(cls);
          }
        }
      }
    }
    syncClassPillStyles();
    matrixController = renderMatrixGrid({
      container: matrixCard,
      stations: activeStations,
      seatClass: selectedClass,
      stationTimes: liveStationTimes,
      onCellSelect: ({ origin, destination }) => {
        renderSplitTicketModal({
          host: modalHost,
          train: { ...selectedTrain, stations: activeStations },
          origin,
          destination,
          dateOfJourney: selectedDate,
          seatClass: selectedClass,
          resultsMap: currentResults,
        });
      },
    });
    if (currentResults.size > 0) {
      matrixController.applyResultsMap(currentResults, selectedClass);
      const cachedPairs = pairs.filter((p) => currentResults.has(p.key));
      const cachedCount = cachedPairs.length;
      const missingCount = pairs.length - cachedCount;
      let oldestTs = Infinity;
      for (const p of cachedPairs) {
        const ts = currentResults.get(p.key)?.fetchedAt ?? Infinity;
        if (ts < oldestTs) oldestTs = ts;
      }
      const ageNote = Number.isFinite(oldestTs) ? ` (saved ${formatAgeLabel(oldestTs)})` : '';
      setProgressText(
        missingCount === 0
          ? `✔ All ${pairs.length} routes loaded from cache${ageNote} • 100%`
          : `${cachedCount}/${pairs.length} routes loaded from cache${ageNote} • Click Scan Matrix to fetch ${missingCount} remaining`,
        pairs.length === 0 ? 0 : Math.round((cachedCount / pairs.length) * 100),
      );
      return;
    }
    setProgressText(
      `Ready to scan ${pairs.length} routes (${activeStations.length} stations) • Click Scan Matrix`,
      0,
    );
  };

  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
  let liveRunningDays: string[] = [];

  const getWeekdayShort = (isoDate: string): string => {
    const [y, m, d] = isoDate.split('-').map(Number);
    if (!y || !m || !d) return '';
    return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? '';
  };

  const addDaysIso = (isoDate: string, days: number): string => {
    const [y, m, d] = isoDate.split('-').map(Number);
    const next = new Date(Date.UTC(y!, m! - 1, d! + days));
    return next.toISOString().slice(0, 10);
  };

  const isRunningOn = (isoDate: string): boolean =>
    liveRunningDays.length === 0 || liveRunningDays.includes(getWeekdayShort(isoDate));

  const findNextRunningDate = (isoDate: string): string | null => {
    for (let i = 1; i <= 7; i += 1) {
      const candidate = addDaysIso(isoDate, i);
      if (isRunningOn(candidate)) return candidate;
    }
    return null;
  };

  const offDayMessage = (isoDate: string): string =>
    `⚠ ${selectedTrain.name} (${selectedTrain.number}) is OFF on ${getWeekdayShort(isoDate)} • Runs: ${liveRunningDays.join(', ')}`;

  const syncRunningDaysStrip = (highlightIso: string = selectedDate) => {
    const selectedDay = getWeekdayShort(highlightIso);
    dateOffTag.hidden = isRunningOn(highlightIso);

    if (liveRunningDays.length === 0) {
      runningDaysRow.hidden = true;
      runningDaysRow.textContent = '';
      return;
    }

    runningDaysRow.hidden = false;
    runningDaysRow.textContent = '';
    runningDaysRow.appendChild(
      createEl(doc, 'span', 'mr-1 font-medium text-slate-500 dark:text-slate-400', 'Schedule:'),
    );

    for (const day of WEEKDAYS) {
      const runs = liveRunningDays.includes(day);
      const isSelected = day === selectedDay;
      const badge = createEl(
        doc,
        'span',
        runs
          ? `rounded-md px-2 py-0.5 font-semibold ${
              isSelected
                ? 'bg-emerald-500 text-white shadow-2xs'
                : 'bg-emerald-500/12 text-emerald-800 dark:text-emerald-300'
            }`
          : 'rounded-md bg-rose-500/12 px-2 py-0.5 font-semibold text-rose-700 dark:text-rose-300 line-through',
        runs ? day : `${day} OFF`,
      );
      badge.dataset.weekday = day;
      badge.dataset.running = String(runs);
      if (!runs) badge.setAttribute('aria-disabled', 'true');
      runningDaysRow.appendChild(badge);
    }
  };

  const syncLiveTrainRoute = async () => {
    const trainIdAtStart = selectedTrain.id;
    const dateAtStart = selectedDate;
    const live = await deps.loadLiveRoute(selectedTrain.number, selectedDate);
    if (
      !live ||
      live.stations.length < 2 ||
      selectedTrain.id !== trainIdAtStart ||
      selectedDate !== dateAtStart
    ) {
      return;
    }

    liveRunningDays = live.days;
    liveStationTimes = live.stationTimes ?? {};
    datePicker.setRunningDays(liveRunningDays);
    selectedTrain = {
      ...selectedTrain,
      stations: live.stations,
      origin: live.stations[0]!,
      destination: live.stations[live.stations.length - 1]!,
    };
    populateStationRangeOptions();
    rebuildMatrix();

    if (!isRunningOn(selectedDate)) {
      const offMessage = offDayMessage(selectedDate);
      const nextDate = findNextRunningDate(selectedDate);
      if (nextDate) {
        selectedDate = nextDate;
        datePicker.setValue(nextDate);
        setProgressText(`${offMessage} → moved to next running date ${nextDate}`, 0);
      } else {
        setProgressText(offMessage, 0);
      }
    }
    syncRunningDaysStrip();
  };

  let lastSessionStatus: SessionStatusResponse = {
    connected: false,
    session: null,
    reason: 'MISSING_TOKEN',
  };

  const refreshSessionState = async (): Promise<SessionStatusResponse> => {
    const latest = await deps.requestSession();
    lastSessionStatus = latest;
    syncSessionBadgeUi(latest);
    return latest;
  };

  const openSessionSetupModal = () => {
    renderSessionModal({
      host: modalHost,
      currentStatus: lastSessionStatus,
      currentDraft: deps.getSessionDraft(),
      clipboardWriteText: deps.clipboardWriteText,
      onOpenOfficialSite: deps.openOfficialSite,
      onSave: (draft) => {
        const saved = deps.saveSession(draft);
        if (saved.connected && saved.session) {
          lastSessionStatus = saved;
          syncSessionBadgeUi(saved);
          authBanner.hidden = true;
        }
        return saved;
      },
      onClear: () => {
        deps.clearSession();
        lastSessionStatus = {
          connected: false,
          session: null,
          reason: 'MISSING_TOKEN',
        };
        syncSessionBadgeUi(lastSessionStatus);
      },
    });
  };

  const runMatrixScan = async () => {
    const candidateDate = dateInput.value.trim();
    if (rateLimitRemainingSec > 0) {
      return;
    }
    if (!isValidIsoDate(candidateDate)) {
      setProgressText('Please select a valid journey date (YYYY-MM-DD) before scanning.', 0);
      return;
    }
    if (!isRunningOn(candidateDate)) {
      setProgressText(offDayMessage(candidateDate), 0);
      return;
    }
    selectedDate = candidateDate;

    const activeSession = await refreshSessionState();
    if (!activeSession.connected || !activeSession.session) {
      authMessage.textContent =
        'Active eticket.railway.gov.bd session headers required. Click Connect Session to paste them locally.';
      authBanner.hidden = false;
      return;
    }

    authBanner.hidden = true;
    const allPairs = generateForwardRoutePairs(getActiveStations());
    const pendingPairs = allPairs.filter((p) => {
      const existing = currentResults.get(p.key);
      return !existing || Boolean(existing.error);
    });
    // Put the longest/direct route first, then keep all remaining pairs in station order
    let longestIdx = -1;
    let maxSpan = -1;
    for (let i = 0; i < pendingPairs.length; i += 1) {
      const span = pendingPairs[i]!.destinationIndex - pendingPairs[i]!.originIndex;
      if (span > maxSpan) {
        maxSpan = span;
        longestIdx = i;
      }
    }
    const pairs =
      longestIdx > 0
        ? [
            pendingPairs[longestIdx]!,
            ...pendingPairs.slice(0, longestIdx),
            ...pendingPairs.slice(longestIdx + 1),
          ]
        : pendingPairs;
    if (pairs.length === 0) {
      setProgressText(`All ${allPairs.length} routes already loaded from memory • 100%`, 100);
      return;
    }
    isScanning = true;
    syncScanButtonUi();
    for (const pair of pairs) {
      const cell = matrixController?.getCellElement(pair.key);
      if (cell) {
        cell.className = 'rm-cell rm-tier-loading';
        cell.textContent = '…';
      }
    }
    setProgressText(`Scanning 0/${pairs.length} routes complete • 0%`, 0);

    try {
      const outcome = await deps.apiQueue.scanMatrix({
        trainNumber: selectedTrain.number,
        dateOfJourney: selectedDate,
        seatClass: selectedClass,
        pairs,
        session: activeSession.session,
        onCellUpdate: (cellResult) => {
          currentResults.set(cellResult.key, cellResult);
          for (const cls of Object.keys(cellResult.byClass) as SeatClass[]) {
            detectedClasses.add(cls);
          }
          syncClassPillStyles();
          matrixController?.updateCell(cellResult.key, cellResult, selectedClass);
        },
        onProgress: ({ completed, total, percentage }) => {
          setProgressText(
            `Scanning ${completed}/${total} routes complete • ${percentage}%`,
            percentage,
          );
        },
        onAuthExpired: () => {
          lastSessionStatus = getOrCreateGuestSession();
          syncSessionBadgeUi(lastSessionStatus);
          authBanner.hidden = true;
          setProgressText('Official session expired — switched automatically to Guest Mode!', 0);
        },
        onRateLimit: (cooldownSeconds) => {
          startRateLimitCooldown(cooldownSeconds);
        },
      });

      const pct = outcome.total === 0 ? 0 : Math.round((outcome.completed / outcome.total) * 100);
      if (outcome.status === 'rate_limited') {
        setProgressText(
          `Scan stopped due to rate limit (HTTP 429) at ${outcome.completed}/${outcome.total} routes • ${pct}%`,
          pct,
        );
        matrixController?.applyResultsMap(currentResults, selectedClass);
      } else if (outcome.status === 'cancelled') {
        setProgressText(
          `Scan cancelled at ${outcome.completed}/${outcome.total} routes • ${pct}%`,
          pct,
        );
        matrixController?.applyResultsMap(currentResults, selectedClass);
      } else if (outcome.status === 'auth_expired') {
        setProgressText(
          `Scan paused (${outcome.completed}/${outcome.total} routes) • Re-authentication required`,
          pct,
        );
        matrixController?.applyResultsMap(currentResults, selectedClass);
      } else {
        setProgressText(
          `✔ Scanning ${outcome.completed}/${outcome.total} routes complete • 100%`,
          100,
        );
      }
    } finally {
      isScanning = false;
      syncScanButtonUi();
    }
  };

  themeToggleBtn.addEventListener('click', () => {
    syncThemeBtn(toggleDocumentTheme(doc, globalThis.localStorage ?? null));
  });
  statusBadge.addEventListener('click', () => {
    openSessionSetupModal();
  });
  authConnectBtn.addEventListener('click', () => {
    openSessionSetupModal();
  });

  trainSearchInput.addEventListener('input', () => {
    trainSearchable.clearSearch();
    const prevId = selectedTrain.id;
    populateTrainOptions(trainSearchInput.value);
    if (selectedTrain.id !== prevId) {
      if (isScanning) {
        deps.apiQueue.cancelActiveScan();
        isScanning = false;
        syncScanButtonUi();
      }
      writePref(UI_STORAGE_KEYS.selectedTrainId, selectedTrain.id);
      populateStationRangeOptions();
      rebuildMatrix();
    }
  });

  trainSelect.addEventListener('change', () => {
    if (isScanning) {
      deps.apiQueue.cancelActiveScan();
      isScanning = false;
      syncScanButtonUi();
    }
    const picked = getTrainByIdOrNumber(trainSelect.value, catalog);
    if (picked) {
      selectedTrain = picked;
      writePref(UI_STORAGE_KEYS.selectedTrainId, selectedTrain.id);
      populateStationRangeOptions();
      rebuildMatrix();
      void syncLiveTrainRoute();
    }
  });

  fromSelect.addEventListener('change', () => {
    if (isScanning) {
      deps.apiQueue.cancelActiveScan();
      isScanning = false;
      syncScanButtonUi();
    }
    syncToOptionsForFrom();
    rebuildMatrix(false);
  });

  toSelect.addEventListener('change', () => {
    if (isScanning) {
      deps.apiQueue.cancelActiveScan();
      isScanning = false;
      syncScanButtonUi();
    }
    rebuildMatrix(false);
  });

  const buildRouteTrainModels = (): RouteTrainViewModel[] => {
    const matchedCatalog = findTrainsBetweenStations(routeFromStation, routeToStation, catalog);
    const byTrainNum = new Map<string, RouteTrainViewModel>();

    for (const train of matchedCatalog) {
      const liveRoute = loadedLiveRouteByTrain.get(train.number);
      const fullStations = liveRoute?.stations ?? train.stations;
      const slice = sliceStationsBetween(fullStations, routeFromStation, routeToStation);
      const stations = slice.length >= 2 ? slice : [routeFromStation, routeToStation];
      const liveTrip = routeLiveTripsByTrain.get(train.number);
      const model: RouteTrainViewModel = {
        trainNumber: train.number,
        trainName: liveTrip?.trainName || train.name,
        stations,
        ...(liveRoute?.stationTimes ? { stationTimes: liveRoute.stationTimes } : {}),
        ...(liveTrip ? { liveTrip } : {}),
        catalogTrain: train,
        results: new Map(),
        isExpanded: routeExpandedTrains.has(train.number),
      };
      // Hydrate any cached cells already in the shared queue cache
      for (const pair of generateForwardRoutePairs(stations)) {
        const cached = deps.apiQueue.readCachedCellForTrain(
          train.number,
          selectedDate,
          pair,
          selectedClass,
        );
        if (cached) {
          model.results.set(pair.key, cached);
        }
      }
      byTrainNum.set(train.number, model);
    }

    // Include any live trains returned by Shohoz that weren't in the offline catalog
    for (const liveTrip of routeLiveTripsByTrain.values()) {
      if (byTrainNum.has(liveTrip.trainNumber)) continue;
      const liveRoute = loadedLiveRouteByTrain.get(liveTrip.trainNumber);
      const slice = liveRoute
        ? sliceStationsBetween(liveRoute.stations, routeFromStation, routeToStation)
        : [];
      const stations = slice.length >= 2 ? slice : [];
      const model: RouteTrainViewModel = {
        trainNumber: liveTrip.trainNumber,
        trainName: liveTrip.trainName,
        stations,
        ...(liveRoute?.stationTimes ? { stationTimes: liveRoute.stationTimes } : {}),
        liveTrip,
        results: new Map(),
        isExpanded: routeExpandedTrains.has(liveTrip.trainNumber),
      };
      if (stations.length >= 2) {
        for (const pair of generateForwardRoutePairs(stations)) {
          const cached = deps.apiQueue.readCachedCellForTrain(
            liveTrip.trainNumber,
            selectedDate,
            pair,
            selectedClass,
          );
          if (cached) {
            model.results.set(pair.key, cached);
          }
        }
      }
      byTrainNum.set(liveTrip.trainNumber, model);
    }

    const list = [...byTrainNum.values()];
    if (routeHasLiveDirectData) {
      // If we got live direct results, prefer trains returned live (while keeping catalog matches that may run on other days hidden)
      const liveOnly = list.filter((item) => Boolean(item.liveTrip));
      if (liveOnly.length > 0) {
        return liveOnly;
      }
    }
    return list;
  };

  const getRouteEstimate = () => {
    const pairLists = routeTrains
      .filter((t) => t.stations.length >= 2)
      .map((t) => generateForwardRoutePairs(t.stations));
    return deps.apiQueue.countUncachedUniquePairs(selectedDate, selectedClass, pairLists);
  };

  const updateRouteEstimate = () => {
    if (activeMode !== 'route') return;
    routeController?.setEstimate(getRouteEstimate());
  };

  const ensureLiveRouteLoadedForTrain = async (trainNumber: string) => {
    if (loadedLiveRouteByTrain.has(trainNumber)) return;
    const dateAtStart = selectedDate;
    const live = await deps.loadLiveRoute(trainNumber, dateAtStart);
    if (!live || live.stations.length < 2 || selectedDate !== dateAtStart) return;
    loadedLiveRouteByTrain.set(trainNumber, live);
    if (activeMode === 'route') {
      rebuildRouteResults(false);
    }
  };

  const rebuildRouteResults = (resetResults: boolean) => {
    if (resetResults) {
      routeExpandedTrains = new Set();
    }
    const prevResultsByTrain = new Map<string, Map<string, RouteCellResult>>();
    if (!resetResults) {
      for (const t of routeTrains) {
        prevResultsByTrain.set(t.trainNumber, t.results);
      }
    }

    routeTrains = buildRouteTrainModels();
    if (!resetResults) {
      for (const t of routeTrains) {
        const prev = prevResultsByTrain.get(t.trainNumber);
        if (prev) {
          for (const [k, v] of prev.entries()) {
            t.results.set(k, v);
          }
        }
      }
    }

    if (routeHasLiveDirectData) {
      detectedClasses = new Set();
      for (const t of routeTrains) {
        for (const cls of Object.keys(t.liveTrip?.byClass ?? {}) as SeatClass[]) {
          detectedClasses.add(cls);
        }
      }
    } else if (resetResults) {
      detectedClasses = new Set();
    }
    syncClassPillStyles();

    const estimate = getRouteEstimate();
    routeController = renderRouteResultsPanel({
      container: matrixCard,
      origin: routeFromStation,
      destination: routeToStation,
      seatClass: selectedClass,
      trains: routeTrains,
      hasLiveDirectData: routeHasLiveDirectData,
      estimate,
      isScanning,
      scanningTrainNumber: scanningRouteTrainNumber,
      rateLimitDisabled: rateLimitRemainingSec > 0,
      onScanAll: () => {
        void runRouteTrainsScan(null);
      },
      onCancelScan: () => {
        deps.apiQueue.cancelActiveScan();
      },
      onScanSingleTrain: (trainNumber) => {
        routeExpandedTrains.add(trainNumber);
        const match = routeTrains.find((t) => t.trainNumber === trainNumber);
        if (match) {
          match.isExpanded = true;
        }
        rebuildRouteResults(false);
        void ensureLiveRouteLoadedForTrain(trainNumber).then(() => {
          void runRouteTrainsScan(trainNumber);
        });
      },
      onToggleExpand: (trainNumber) => {
        if (routeExpandedTrains.has(trainNumber)) {
          routeExpandedTrains.delete(trainNumber);
        } else {
          routeExpandedTrains.add(trainNumber);
          void ensureLiveRouteLoadedForTrain(trainNumber);
        }
        rebuildRouteResults(false);
      },
      onOpenInTrainMode: (trainNumber) => {
        const picked = getTrainByIdOrNumber(trainNumber, catalog);
        if (!picked) return;
        const scanned = routeTrains.find((t) => t.trainNumber === trainNumber)?.results;
        selectedTrain = picked;
        writePref(UI_STORAGE_KEYS.selectedTrainId, picked.id);
        trainSelect.value = picked.id;
        trainSearchable.syncFromSelect();
        populateStationRangeOptions();
        setDashboardMode('train');
        if (scanned && scanned.size > 0) {
          currentResults = new Map(scanned);
          rebuildMatrix(false);
        }
        void syncLiveTrainRoute();
      },
      onCellSelect: (train, { origin, destination }) => {
        const modalTrain: TrainDefinition = train.catalogTrain
          ? { ...train.catalogTrain, stations: train.stations }
          : {
              id: `live-${train.trainNumber}`,
              number: train.trainNumber,
              name: train.trainName,
              origin: train.stations[0] ?? origin,
              destination: train.stations[train.stations.length - 1] ?? destination,
              classes: SEAT_CLASSES.slice(),
              stations: train.stations,
            };
        renderSplitTicketModal({
          host: modalHost,
          train: modalTrain,
          origin,
          destination,
          dateOfJourney: selectedDate,
          seatClass: selectedClass,
          resultsMap: train.results,
        });
      },
    });

    if (resetResults) {
      setProgressText(
        routeTrains.length > 0
          ? `${routeTrains.length} catalog train${routeTrains.length === 1 ? '' : 's'} match ${formatStationLabel(routeFromStation)} → ${formatStationLabel(routeToStation)} • Click Find Trains for live seats (1 API call)`
          : `Select two different stations to find trains and scan matrices`,
        0,
      );
    }
  };

  const runFindDirectTrains = async () => {
    const candidateDate = dateInput.value.trim();
    if (rateLimitRemainingSec > 0) return;
    if (!isValidIsoDate(candidateDate)) {
      setProgressText('Please select a valid journey date (YYYY-MM-DD) before searching.', 0);
      return;
    }
    if (
      !routeFromStation ||
      !routeToStation ||
      routeFromStation.toLowerCase() === routeToStation.toLowerCase()
    ) {
      setProgressText('Please choose two different starting and ending stations.', 0);
      return;
    }
    selectedDate = candidateDate;

    const activeSession = await refreshSessionState();
    if (!activeSession.connected || !activeSession.session) {
      authMessage.textContent =
        'Active eticket.railway.gov.bd session headers required. Click Connect Session to paste them locally.';
      authBanner.hidden = false;
      return;
    }
    authBanner.hidden = true;

    setProgressText(
      `Fetching direct trains for ${formatStationLabel(routeFromStation)} → ${formatStationLabel(routeToStation)} (1 API call)…`,
      25,
    );
    findTrainsBtn.disabled = true;

    try {
      const outcome = await deps.apiQueue.fetchDirectTrips({
        origin: routeFromStation,
        destination: routeToStation,
        dateOfJourney: selectedDate,
        seatClass: selectedClass,
        session: activeSession.session,
        onAuthExpired: () => {
          lastSessionStatus = getOrCreateGuestSession();
          syncSessionBadgeUi(lastSessionStatus);
          authBanner.hidden = true;
          setProgressText('Official session expired — switched automatically to Guest Mode!', 0);
        },
        onRateLimit: (cooldownSeconds) => {
          startRateLimitCooldown(cooldownSeconds);
        },
      });

      if (outcome.status === 'rate_limited') {
        setProgressText('Direct search stopped due to rate limit (HTTP 429).', 0);
        return;
      }
      if (outcome.status === 'auth_expired' || outcome.status === 'cancelled') {
        return;
      }
      if (outcome.error) {
        setProgressText(`Could not fetch direct trains: ${outcome.error}`, 0);
        return;
      }

      routeLiveTripsByTrain = new Map();
      for (const trip of outcome.trips) {
        routeLiveTripsByTrain.set(trip.trainNumber, trip);
      }
      routeHasLiveDirectData = true;
      rebuildRouteResults(false);

      // Load intermediate stops in background (unauthenticated) for any live train missing from catalog
      for (const trip of outcome.trips) {
        if (!getTrainByIdOrNumber(trip.trainNumber, catalog)) {
          void ensureLiveRouteLoadedForTrain(trip.trainNumber);
        }
      }

      const sourceNote = outcome.fromCache ? 'from cache' : '1 API call';
      setProgressText(
        `✔ Found ${outcome.trips.length} live train${outcome.trips.length === 1 ? '' : 's'} for ${formatStationLabel(routeFromStation)} → ${formatStationLabel(routeToStation)} (${sourceNote})`,
        100,
      );
    } finally {
      if (rateLimitRemainingSec <= 0) {
        findTrainsBtn.disabled = false;
      }
    }
  };

  const runRouteTrainsScan = async (singleTrainNumber: string | null) => {
    const candidateDate = dateInput.value.trim();
    if (rateLimitRemainingSec > 0) return;
    if (!isValidIsoDate(candidateDate)) {
      setProgressText('Please select a valid journey date (YYYY-MM-DD) before scanning.', 0);
      return;
    }
    selectedDate = candidateDate;

    const targetModels = singleTrainNumber
      ? routeTrains.filter((t) => t.trainNumber === singleTrainNumber && t.stations.length >= 2)
      : routeTrains.filter((t) => t.stations.length >= 2);

    if (targetModels.length === 0) {
      setProgressText('No trains with station lists available to scan yet.', 0);
      return;
    }

    const activeSession = await refreshSessionState();
    if (!activeSession.connected || !activeSession.session) {
      authMessage.textContent =
        'Active eticket.railway.gov.bd session headers required. Click Connect Session to paste them locally.';
      authBanner.hidden = false;
      return;
    }
    authBanner.hidden = true;

    const scanTargets = targetModels.map((model) => ({
      trainNumber: model.trainNumber,
      pairs: generateForwardRoutePairs(model.stations),
    }));

    const uniqueKeys = new Set<string>();
    for (const target of scanTargets) {
      for (const p of target.pairs) uniqueKeys.add(p.key);
    }

    isScanning = true;
    scanningRouteTrainNumber = singleTrainNumber;
    syncScanButtonUi();
    routeController?.setScanningState(true, singleTrainNumber);

    for (const target of scanTargets) {
      routeController?.markTrainPairsLoading(
        target.trainNumber,
        target.pairs.map((p) => p.key),
      );
    }

    setProgressText(
      `Scanning 0/${uniqueKeys.size} unique route pair${uniqueKeys.size === 1 ? '' : 's'} across ${targetModels.length} train${targetModels.length === 1 ? '' : 's'} • 0%`,
      0,
    );

    try {
      const outcome = await deps.apiQueue.scanMultipleTrains({
        dateOfJourney: selectedDate,
        seatClass: selectedClass,
        trains: scanTargets,
        session: activeSession.session,
        onCellUpdate: (cellResult, trainNumber) => {
          routeController?.updateCell(trainNumber, cellResult, selectedClass);
          for (const cls of Object.keys(cellResult.byClass) as SeatClass[]) {
            detectedClasses.add(cls);
          }
          syncClassPillStyles();
        },
        onProgress: ({ completed, total, percentage, cachedHits }) => {
          const cacheNote = cachedHits > 0 ? ` (${cachedHits} cached)` : '';
          setProgressText(
            `Scanning ${completed}/${total} unique pairs${cacheNote} • ${percentage}%`,
            percentage,
          );
        },
        onAuthExpired: () => {
          lastSessionStatus = getOrCreateGuestSession();
          syncSessionBadgeUi(lastSessionStatus);
          authBanner.hidden = true;
          setProgressText('Official session expired — switched automatically to Guest Mode!', 0);
        },
        onRateLimit: (cooldownSeconds) => {
          startRateLimitCooldown(cooldownSeconds);
        },
      });

      const pct = outcome.total === 0 ? 0 : Math.round((outcome.completed / outcome.total) * 100);
      if (outcome.status === 'rate_limited') {
        setProgressText(
          `Scan stopped due to rate limit (HTTP 429) at ${outcome.completed}/${outcome.total} unique pairs • ${pct}%`,
          pct,
        );
      } else if (outcome.status === 'cancelled') {
        setProgressText(
          `Scan cancelled at ${outcome.completed}/${outcome.total} unique pairs • ${pct}%`,
          pct,
        );
      } else if (outcome.status === 'auth_expired') {
        setProgressText(
          `Scan paused (${outcome.completed}/${outcome.total} unique pairs) • Re-authentication required`,
          pct,
        );
      } else {
        const cacheNote = outcome.cachedHits > 0 ? ` (${outcome.cachedHits} from shared cache)` : '';
        setProgressText(
          `✔ Scanned ${outcome.completed}/${outcome.total} unique pairs across ${targetModels.length} train${targetModels.length === 1 ? '' : 's'}${cacheNote} • 100%`,
          100,
        );
      }
    } finally {
      isScanning = false;
      scanningRouteTrainNumber = null;
      syncScanButtonUi();
      routeController?.setScanningState(false, null);
      updateRouteEstimate();
    }
  };

  const setDashboardMode = (mode: DashboardMode) => {
    if (isScanning) {
      deps.apiQueue.cancelActiveScan();
      isScanning = false;
      scanningRouteTrainNumber = null;
      syncScanButtonUi();
    }
    activeMode = mode;
    writePref(UI_STORAGE_KEYS.dashboardMode, mode);

    const isRoute = mode === 'route';
    modeTrainBtn.className = isRoute ? 'rm-pill-inactive' : 'rm-pill-active';
    modeRouteBtn.className = isRoute ? 'rm-pill-active' : 'rm-pill-inactive';
    modeTrainBtn.setAttribute('aria-selected', String(!isRoute));
    modeRouteBtn.setAttribute('aria-selected', String(isRoute));
    modeHint.textContent = isRoute
      ? 'Pick start & end stations — overlapping pairs are fetched once and shared.'
      : 'Pick one train to inspect its full origin × destination matrix.';

    trainField.hidden = isRoute;
    fromField.hidden = isRoute;
    toField.hidden = isRoute;
    exportCsvBtn.hidden = isRoute;
    copyMatrixBtn.hidden = isRoute;
    scanBtn.hidden = isRoute;
    runningDaysRow.hidden = isRoute || liveRunningDays.length === 0;
    dateOffTag.hidden = isRoute || isRunningOn(selectedDate);

    routeFromField.hidden = !isRoute;
    routeSwapBtn.hidden = !isRoute;
    routeToField.hidden = !isRoute;
    findTrainsBtn.hidden = !isRoute;

    if (isRoute) {
      rebuildRouteResults(true);
    } else {
      rebuildMatrix(false);
    }
  };

  modeTrainBtn.addEventListener('click', () => {
    if (activeMode !== 'train') setDashboardMode('train');
  });
  modeRouteBtn.addEventListener('click', () => {
    if (activeMode !== 'route') setDashboardMode('route');
  });

  routeFromSelect.addEventListener('change', () => {
    if (isScanning) {
      deps.apiQueue.cancelActiveScan();
      isScanning = false;
      scanningRouteTrainNumber = null;
      syncScanButtonUi();
    }
    routeFromStation = routeFromSelect.value;
    routeHasLiveDirectData = false;
    routeLiveTripsByTrain = new Map();
    if (activeMode === 'route') {
      rebuildRouteResults(true);
    }
  });

  routeToSelect.addEventListener('change', () => {
    if (isScanning) {
      deps.apiQueue.cancelActiveScan();
      isScanning = false;
      scanningRouteTrainNumber = null;
      syncScanButtonUi();
    }
    routeToStation = routeToSelect.value;
    routeHasLiveDirectData = false;
    routeLiveTripsByTrain = new Map();
    if (activeMode === 'route') {
      rebuildRouteResults(true);
    }
  });

  routeSwapBtn.addEventListener('click', () => {
    const prevFrom = routeFromStation;
    routeFromStation = routeToStation;
    routeToStation = prevFrom;
    routeFromSelect.value = routeFromStation;
    routeToSelect.value = routeToStation;
    routeFromSearchable.syncFromSelect();
    routeToSearchable.syncFromSelect();
    routeHasLiveDirectData = false;
    routeLiveTripsByTrain = new Map();
    if (activeMode === 'route') {
      rebuildRouteResults(true);
    }
  });

  let tenDayVisible = false;
  let tenDayOrigin = '';
  let tenDayDestination = '';
  let tenDayFilterTrain: string | null = null;
  let tenDayDates: string[] = [];
  let tenDayResults = new Map<string, DayDirectResult>();
  let tenDayLoading = new Set<string>();
  let isCheckingTenDays = false;

  const hideTenDayStrip = () => {
    tenDayVisible = false;
    tenDayStripHost.hidden = true;
    tenDayStripHost.textContent = '';
  };

  const renderTenDayStripIfVisible = () => {
    if (!tenDayVisible || !tenDayOrigin || !tenDayDestination || tenDayDates.length === 0) {
      return;
    }
    tenDayStripHost.hidden = false;
    renderTenDayStrip({
      host: tenDayStripHost,
      origin: tenDayOrigin,
      destination: tenDayDestination,
      seatClass: selectedClass,
      dates: tenDayDates,
      selectedDate,
      results: tenDayResults,
      filterTrainNumber: tenDayFilterTrain,
      loadingDates: tenDayLoading,
      onSelectDate: (isoDate) => {
        if (isScanning) {
          deps.apiQueue.cancelActiveScan();
          isScanning = false;
          scanningRouteTrainNumber = null;
          syncScanButtonUi();
        }
        selectedDate = isoDate;
        datePicker.setValue(isoDate);
        if (activeMode === 'route') {
          routeHasLiveDirectData = false;
          routeLiveTripsByTrain = new Map();
          const dayHit = tenDayResults.get(isoDate);
          if (dayHit?.status === 'ok' && dayHit.trips.length > 0) {
            for (const trip of dayHit.trips) {
              routeLiveTripsByTrain.set(trip.trainNumber, trip);
            }
            routeHasLiveDirectData = true;
          }
          rebuildRouteResults(false);
        } else {
          syncRunningDaysStrip();
          rebuildMatrix(true);
          void syncLiveTrainRoute();
        }
        renderTenDayStripIfVisible();
      },
      onClose: hideTenDayStrip,
    });
  };

  const syncTenDayButtonUi = () => {
    checkTenDaysBtn.textContent = isCheckingTenDays ? '✕ Cancel 10-Day' : '📅 Next 10 Days';
    checkTenDaysBtn.className = isCheckingTenDays ? 'rm-btn-danger' : 'rm-btn-secondary';
  };

  const runCheckNextTenDays = async () => {
    if (isCheckingTenDays) {
      deps.apiQueue.cancelActiveScan();
      return;
    }
    if (rateLimitRemainingSec > 0) return;

    const origin =
      activeMode === 'route'
        ? routeFromStation
        : fromSelect.value || selectedTrain.stations[0] || '';
    const destination =
      activeMode === 'route'
        ? routeToStation
        : toSelect.value || selectedTrain.stations[selectedTrain.stations.length - 1] || '';

    if (!origin || !destination || origin.toLowerCase() === destination.toLowerCase()) {
      setProgressText('Choose two different stations to check the next 10 days.', 0);
      return;
    }

    const activeSession = await refreshSessionState();
    if (!activeSession.connected || !activeSession.session) {
      authMessage.textContent =
        'Active eticket.railway.gov.bd session headers required. Click Connect Session to paste them locally.';
      authBanner.hidden = false;
      return;
    }
    authBanner.hidden = true;

    const dates = getNextAdvanceDates(API_QUEUE_CONFIG.maxAdvanceDays);
    const skipDates = new Set<string>();
    if (activeMode === 'train' && liveRunningDays.length > 0) {
      for (const d of dates) {
        if (!isRunningOn(d)) {
          skipDates.add(d);
        }
      }
    }

    tenDayOrigin = origin;
    tenDayDestination = destination;
    tenDayFilterTrain = activeMode === 'train' ? selectedTrain.number : null;
    tenDayDates = dates;
    tenDayResults = new Map();
    tenDayLoading = new Set(dates.filter((d) => !skipDates.has(d)));
    tenDayVisible = true;

    // Pre-hydrate cached days immediately before network requests run
    for (const d of dates) {
      if (skipDates.has(d)) continue;
      const cached = deps.apiQueue.readCachedTripsForDate(origin, destination, d, selectedClass);
      if (cached) {
        tenDayLoading.delete(d);
        tenDayResults.set(d, {
          dateOfJourney: d,
          status: 'ok',
          trips: cached.trips,
          fetchedAt: cached.fetchedAt,
          fromCache: true,
        });
      }
    }
    renderTenDayStripIfVisible();

    isCheckingTenDays = true;
    syncTenDayButtonUi();
    setProgressText(
      `Checking next ${dates.length} days for ${formatStationLabel(origin)} → ${formatStationLabel(destination)} • 0%`,
      0,
    );

    try {
      const outcome = await deps.apiQueue.checkNextDaysDirect({
        origin,
        destination,
        dates,
        seatClass: selectedClass,
        session: activeSession.session,
        skipDates,
        onDayUpdate: (dayRes) => {
          tenDayLoading.delete(dayRes.dateOfJourney);
          tenDayResults.set(dayRes.dateOfJourney, dayRes);
          renderTenDayStripIfVisible();
        },
        onProgress: ({ completed, total, percentage, cachedHits }) => {
          const cacheNote = cachedHits > 0 ? ` (${cachedHits} cached)` : '';
          setProgressText(
            `Checking 10-day availability: ${completed}/${total} days${cacheNote} • ${percentage}%`,
            percentage,
          );
        },
        onAuthExpired: () => {
          lastSessionStatus = getOrCreateGuestSession();
          syncSessionBadgeUi(lastSessionStatus);
          authBanner.hidden = true;
          setProgressText('Official session expired — switched automatically to Guest Mode!', 0);
        },
        onRateLimit: (cooldownSeconds) => {
          startRateLimitCooldown(cooldownSeconds);
        },
      });

      const pct = outcome.total === 0 ? 0 : Math.round((outcome.completed / outcome.total) * 100);
      if (outcome.status === 'rate_limited') {
        setProgressText(
          `10-day check stopped due to rate limit (HTTP 429) at ${outcome.completed}/${outcome.total} days • ${pct}%`,
          pct,
        );
      } else if (outcome.status === 'cancelled') {
        setProgressText(
          `10-day check cancelled at ${outcome.completed}/${outcome.total} days • ${pct}%`,
          pct,
        );
      } else if (outcome.status === 'auth_expired') {
        setProgressText(
          `10-day check paused (${outcome.completed}/${outcome.total} days) • Re-authentication required`,
          pct,
        );
      } else {
        const cacheNote = outcome.cachedHits > 0 ? ` (${outcome.cachedHits} from cache)` : '';
        setProgressText(
          `✔ Checked ${outcome.completed}/${outcome.total} days for ${formatStationLabel(origin)} → ${formatStationLabel(destination)}${cacheNote} • Click any day to load it`,
          100,
        );
      }
    } finally {
      isCheckingTenDays = false;
      tenDayLoading = new Set();
      syncTenDayButtonUi();
      renderTenDayStripIfVisible();
      if (activeMode === 'route') {
        updateRouteEstimate();
      }
    }
  };

  findTrainsBtn.addEventListener('click', () => {
    void runFindDirectTrains();
  });

  checkTenDaysBtn.addEventListener('click', () => {
    void runCheckNextTenDays();
  });

  clearCacheBtn.addEventListener('click', () => {
    deps.apiQueue.clearCache();
    syncClearCacheBtn();
    hideTenDayStrip();
    if (activeMode === 'route') {
      routeHasLiveDirectData = false;
      routeLiveTripsByTrain = new Map();
      rebuildRouteResults(true);
    } else {
      currentResults = new Map();
      rebuildMatrix(true);
    }
    setProgressText('Cleared saved 15-minute cache. Next scan will fetch fresh live data.', 0);
  });

  dateInput.addEventListener('change', () => {
    const candidate = dateInput.value.trim();
    if (!isValidIsoDate(candidate)) return;

    if (activeMode === 'route') {
      selectedDate = candidate;
      datePicker.setValue(candidate);
      routeHasLiveDirectData = false;
      routeLiveTripsByTrain = new Map();
      dateOffTag.hidden = true;
      rebuildRouteResults(true);
      return;
    }

    if (!isRunningOn(candidate)) {
      datePicker.setValue(selectedDate);
      syncRunningDaysStrip();
      dateOffTag.hidden = false;
      setProgressText(offDayMessage(candidate), 0);
      return;
    }

    selectedDate = candidate;
    datePicker.setValue(candidate);
    syncRunningDaysStrip();
    void syncLiveTrainRoute();
  });

  scanBtn.addEventListener('click', () => {
    if (isScanning) {
      deps.apiQueue.cancelActiveScan();
      return;
    }
    void runMatrixScan();
  });

  authRetryBtn.addEventListener('click', () => {
    if (isScanning) return;
    if (activeMode === 'route') {
      void runFindDirectTrains();
    } else {
      void runMatrixScan();
    }
  });

  exportCsvBtn.addEventListener('click', () => {
    const csv = buildMatrixCsv({
      train: { ...selectedTrain, stations: getActiveStations() },
      dateOfJourney: selectedDate,
      seatClass: selectedClass,
      resultsMap: currentResults,
    });
    deps.downloadCsv(csv, buildCsvFilename(selectedTrain.number, selectedDate, selectedClass));
  });

  copyMatrixBtn.addEventListener('click', () => {
    const tsv = buildMatrixClipboardTsv({
      train: { ...selectedTrain, stations: getActiveStations() },
      dateOfJourney: selectedDate,
      seatClass: selectedClass,
      resultsMap: currentResults,
    });
    void deps
      .clipboardWriteText(tsv)
      .then(() => {
        copyMatrixBtn.textContent = '✓ Copied!';
        setTimeout(() => {
          copyMatrixBtn.textContent = '⧉ Copy Matrix';
        }, 1200);
      })
      .catch(() => {
        copyMatrixBtn.textContent = 'Copy failed';
      });
  });

  populateTrainOptions('');
  populateStationRangeOptions();
  setDashboardMode(activeMode);

  const handleHashSessionImport = (): boolean => {
    const hashImport = consumeUrlHashSession();
    if (hashImport.imported && hashImport.status.connected) {
      lastSessionStatus = hashImport.status;
      syncSessionBadgeUi(hashImport.status);
      authBanner.hidden = true;
      setProgressText('✔ Session connected via 1-click bookmarklet!', 0);
      return true;
    }
    return false;
  };

  const importedViaHash = handleHashSessionImport();
  if (!importedViaHash) {
    await refreshSessionState();
  }

  const onHashChange = () => {
    handleHashSessionImport();
  };
  globalThis.window?.addEventListener('hashchange', onHashChange);

  if (activeMode === 'train') {
    void syncLiveTrainRoute();
  }
  return true;
}

export function initDashboard(
  root: HTMLElement | null = document.getElementById('dashboard-root'),
): boolean {
  if (!root) return false;
  void mountDashboard(root);
  return true;
}

export function bootstrapDashboard(doc: Document | null = globalThis.document ?? null): boolean {
  if (!doc) return false;
  return initDashboard(doc.getElementById('dashboard-root'));
}

bootstrapDashboard();
