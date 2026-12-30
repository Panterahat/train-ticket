import type {
  ClassAvailability,
  LiveTripSummary,
  RouteCellResult,
  SeatClass,
  TrainDefinition,
} from '../types/rail';
import type { UncachedEstimate } from '../utils/apiQueue';
import type { StationTimeInfo } from '../utils/liveRoutes';
import {
  classifySeatAvailability,
  formatCellBadgeText,
  generateForwardRoutePairs,
  makePairKey,
} from '../utils/matrixEngine';
import { formatStationLabel } from '../utils/trainCatalog';
import { createEl } from './dom';
import {
  type MatrixCellClickPayload,
  type MatrixTableController,
  renderMatrixGrid,
} from './renderMatrix';

export interface RouteTrainViewModel {
  trainNumber: string;
  trainName: string;
  stations: string[];
  stationTimes?: Record<string, StationTimeInfo>;
  liveTrip?: LiveTripSummary;
  catalogTrain?: TrainDefinition;
  results: Map<string, RouteCellResult>;
  isExpanded: boolean;
}

export interface RenderRouteResultsOptions {
  container: HTMLElement;
  origin: string;
  destination: string;
  seatClass: SeatClass;
  trains: readonly RouteTrainViewModel[];
  hasLiveDirectData: boolean;
  estimate: UncachedEstimate;
  isScanning: boolean;
  scanningTrainNumber?: string | null;
  rateLimitDisabled?: boolean;
  onScanAll: () => void;
  onCancelScan: () => void;
  onScanSingleTrain: (trainNumber: string) => void;
  onToggleExpand: (trainNumber: string) => void;
  onOpenInTrainMode: (trainNumber: string) => void;
  onCellSelect: (train: RouteTrainViewModel, payload: MatrixCellClickPayload) => void;
}

export interface RouteResultsController {
  updateCell(trainNumber: string, result: RouteCellResult, seatClass: SeatClass): void;
  markTrainPairsLoading(trainNumber: string, pairKeys: readonly string[]): void;
  refreshClass(seatClass: SeatClass): void;
  setEstimate(estimate: UncachedEstimate): void;
  setScanningState(isScanning: boolean, scanningTrainNumber?: string | null): void;
  setRateLimitDisabled(disabled: boolean): void;
}

function formatDurationLabel(seconds: number): string {
  if (seconds <= 0) return '0s';
  if (seconds < 60) return `~${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return secs === 0 ? `~${mins}m` : `~${mins}m ${secs}s`;
}

function getDirectClassBadge(
  train: RouteTrainViewModel,
  origin: string,
  destination: string,
  seatClass: SeatClass,
): { text: string; className: string } {
  const directKey = makePairKey(origin, destination);
  const fromResults = train.results.get(directKey)?.byClass[seatClass];
  const info: ClassAvailability | undefined =
    fromResults ?? train.liveTrip?.byClass[seatClass];

  if (!info) {
    if (!train.liveTrip && !train.results.has(directKey)) {
      return {
        text: 'Direct: not checked',
        className:
          'inline-flex items-center rounded-full bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-slate-500 dark:text-slate-400',
      };
    }
    return {
      text: `${seatClass}: N/A`,
      className:
        'inline-flex items-center rounded-full bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-slate-500 dark:text-slate-400',
    };
  }

  const tier = classifySeatAvailability(info.seats);
  const text = formatCellBadgeText(info);
  const colorClass =
    tier === 'available'
      ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
      : tier === 'low'
        ? 'bg-amber-500/18 text-amber-800 dark:text-amber-300'
        : 'bg-rose-500/15 text-rose-700 dark:text-rose-300';

  return {
    text: `Direct ${seatClass}: ${text}`,
    className: `inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${colorClass}`,
  };
}

function countScannedPairs(train: RouteTrainViewModel): { scanned: number; total: number } {
  const pairs = generateForwardRoutePairs(train.stations);
  let scanned = 0;
  for (const pair of pairs) {
    const existing = train.results.get(pair.key);
    if (existing && !existing.error) {
      scanned += 1;
    }
  }
  return { scanned, total: pairs.length };
}

function buildScanAllLabel(estimate: UncachedEstimate, isScanning: boolean): string {
  if (isScanning) return '✕ Cancel Scan';
  if (estimate.totalUnique === 0) return '⟳ Scan All Trains';
  if (estimate.uncachedUnique === 0) return '✓ All Pairs Cached';
  return `⟳ Scan All Trains (${estimate.uncachedUnique} req • ${formatDurationLabel(estimate.estimatedSeconds)})`;
}

function buildEstimateSummary(estimate: UncachedEstimate, trainCount: number): string {
  if (trainCount === 0 || estimate.totalUnique === 0) {
    return 'Select origin and destination stations to preview matching trains.';
  }
  const cachedCount = Math.max(0, estimate.totalUnique - estimate.uncachedUnique);
  const cacheNote = cachedCount > 0 ? ` (${cachedCount} already cached)` : '';
  return `${estimate.totalUnique} unique station pair${estimate.totalUnique === 1 ? '' : 's'} across ${trainCount} train${trainCount === 1 ? '' : 's'}${cacheNote} • Overlapping stops are fetched once and shared.`;
}

interface TrainCardRefs {
  model: RouteTrainViewModel;
  directBadge: HTMLSpanElement;
  progressPill: HTMLSpanElement;
  scanBtn: HTMLButtonElement;
  matrixController: MatrixTableController | null;
}

export function renderRouteResultsPanel(
  options: RenderRouteResultsOptions,
): RouteResultsController {
  const { container, origin, destination, trains, hasLiveDirectData } = options;
  const doc = container.ownerDocument;
  let currentSeatClass = options.seatClass;
  let currentEstimate = options.estimate;
  let currentScanning = options.isScanning;
  let currentScanningTrain = options.scanningTrainNumber ?? null;
  let currentRateLimitDisabled = options.rateLimitDisabled ?? false;

  const cardRefs = new Map<string, TrainCardRefs>();

  container.textContent = '';

  const wrapper = createEl(doc, 'div', 'flex flex-col gap-3.5');
  wrapper.id = 'route-results-panel';

  // Summary Header
  const headerBar = createEl(
    doc,
    'div',
    'flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3',
  );
  const titleGroup = createEl(doc, 'div', 'flex flex-col gap-1');

  const titleRow = createEl(doc, 'div', 'flex flex-wrap items-center gap-2');
  const routeHeading =
    origin && destination
      ? `${formatStationLabel(origin)} → ${formatStationLabel(destination)}`
      : 'Route Search';
  titleRow.appendChild(
    createEl(doc, 'h2', 'text-sm font-bold text-slate-900 dark:text-white', routeHeading),
  );
  titleRow.appendChild(
    createEl(
      doc,
      'span',
      'rounded-full bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200',
      `${trains.length} train${trains.length === 1 ? '' : 's'}`,
    ),
  );
  titleRow.appendChild(
    createEl(
      doc,
      'span',
      hasLiveDirectData
        ? 'rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300'
        : 'rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300',
      hasLiveDirectData ? 'Live direct seats' : 'Catalog preview',
    ),
  );

  const estimateText = createEl(
    doc,
    'p',
    'text-[11px] text-slate-500 dark:text-slate-400',
    buildEstimateSummary(currentEstimate, trains.length),
  );
  estimateText.id = 'route-estimate-text';
  titleGroup.append(titleRow, estimateText);

  const scanAllBtn = createEl(
    doc,
    'button',
    currentScanning ? 'rm-btn-danger' : 'rm-btn-primary px-4',
    buildScanAllLabel(currentEstimate, currentScanning),
  );
  scanAllBtn.type = 'button';
  scanAllBtn.id = 'route-scan-all-btn';
  scanAllBtn.disabled =
    currentRateLimitDisabled ||
    (!currentScanning && (trains.length === 0 || currentEstimate.totalUnique === 0));
  scanAllBtn.addEventListener('click', () => {
    if (currentScanning) {
      options.onCancelScan();
      return;
    }
    options.onScanAll();
  });

  headerBar.append(titleGroup, scanAllBtn);
  wrapper.appendChild(headerBar);

  // Empty State
  if (trains.length === 0) {
    wrapper.appendChild(
      createEl(
        doc,
        'div',
        'rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-sm text-slate-500 dark:text-slate-400',
        origin && destination && origin.toLowerCase() === destination.toLowerCase()
          ? 'Origin and destination stations must be different.'
          : 'No matching trains found between these stations in the catalog. Click Find Trains to query Shohoz live.',
      ),
    );
    container.appendChild(wrapper);
  } else {
    const listEl = createEl(doc, 'div', 'flex flex-col gap-3');
    listEl.id = 'route-trains-list';

    for (const train of trains) {
      const card = createEl(
        doc,
        'article',
        'rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-[#0F172A]/60 overflow-hidden',
      );
      card.dataset.trainNumber = train.trainNumber;

      const cardHeader = createEl(
        doc,
        'div',
        'flex flex-wrap items-center justify-between gap-3 px-4 py-3',
      );

      const infoCol = createEl(doc, 'div', 'flex flex-col gap-1 min-w-[200px]');
      const nameRow = createEl(doc, 'div', 'flex flex-wrap items-center gap-2');
      nameRow.appendChild(
        createEl(
          doc,
          'span',
          'text-xs sm:text-sm font-bold text-slate-900 dark:text-white',
          `${train.trainName} (${train.trainNumber})`,
        ),
      );

      const badgeSpec = getDirectClassBadge(train, origin, destination, currentSeatClass);
      const directBadge = createEl(doc, 'span', badgeSpec.className, badgeSpec.text);
      directBadge.dataset.role = 'direct-badge';
      nameRow.appendChild(directBadge);

      const metaRow = createEl(
        doc,
        'div',
        'flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400',
      );

      const timingParts: string[] = [];
      if (train.liveTrip?.departureDateTime) {
        timingParts.push(`Dep ${train.liveTrip.departureDateTime}`);
      }
      if (train.liveTrip?.arrivalDateTime) {
        timingParts.push(`Arr ${train.liveTrip.arrivalDateTime}`);
      }
      if (train.liveTrip?.travelTime) {
        timingParts.push(train.liveTrip.travelTime);
      }
      if (timingParts.length > 0) {
        metaRow.appendChild(createEl(doc, 'span', undefined, timingParts.join(' • ')));
      } else if (train.stations.length >= 2) {
        metaRow.appendChild(
          createEl(doc, 'span', undefined, `${train.stations.length} stops on this route`),
        );
      }

      const { scanned, total } = countScannedPairs(train);
      const progressPill = createEl(
        doc,
        'span',
        scanned === total && total > 0
          ? 'rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300'
          : 'rounded-full bg-slate-200/70 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300',
        total > 0
          ? scanned === total
            ? `✓ ${scanned}/${total} scanned`
            : `${scanned}/${total} matrix pairs`
          : 'Matrix needs route stops',
      );
      progressPill.dataset.role = 'progress-pill';
      metaRow.appendChild(progressPill);

      infoCol.append(nameRow, metaRow);

      const actionsCol = createEl(doc, 'div', 'flex flex-wrap items-center gap-2');

      const scanThisBtn = createEl(
        doc,
        'button',
        currentScanning && currentScanningTrain === train.trainNumber
          ? 'rm-btn-danger py-1.5 px-3'
          : 'rm-btn-primary py-1.5 px-3',
        currentScanning && currentScanningTrain === train.trainNumber
          ? '✕ Cancel'
          : '⟳ Scan Matrix',
      );
      scanThisBtn.type = 'button';
      scanThisBtn.dataset.action = 'scan-train';
      scanThisBtn.disabled =
        currentRateLimitDisabled ||
        train.stations.length < 2 ||
        (currentScanning && currentScanningTrain !== train.trainNumber);
      scanThisBtn.addEventListener('click', () => {
        if (currentScanning && currentScanningTrain === train.trainNumber) {
          options.onCancelScan();
          return;
        }
        options.onScanSingleTrain(train.trainNumber);
      });

      const toggleBtn = createEl(
        doc,
        'button',
        'rm-btn-secondary py-1.5 px-3',
        train.isExpanded ? 'Hide Matrix' : 'Show Matrix',
      );
      toggleBtn.type = 'button';
      toggleBtn.dataset.action = 'toggle-train';
      toggleBtn.setAttribute('aria-expanded', String(train.isExpanded));
      toggleBtn.addEventListener('click', () => {
        options.onToggleExpand(train.trainNumber);
      });

      actionsCol.append(scanThisBtn, toggleBtn);

      if (train.catalogTrain) {
        const focusBtn = createEl(doc, 'button', 'rm-btn-secondary py-1.5 px-2.5', 'Focus ↗');
        focusBtn.type = 'button';
        focusBtn.dataset.action = 'focus-train';
        focusBtn.title = 'Open this train in By Train mode';
        focusBtn.addEventListener('click', () => {
          options.onOpenInTrainMode(train.trainNumber);
        });
        actionsCol.appendChild(focusBtn);
      }

      cardHeader.append(infoCol, actionsCol);
      card.appendChild(cardHeader);

      let matrixController: MatrixTableController | null = null;
      if (train.isExpanded) {
        const body = createEl(
          doc,
          'div',
          'border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-3.5',
        );
        body.dataset.role = 'matrix-body';

        if (train.stations.length < 2) {
          body.appendChild(
            createEl(
              doc,
              'div',
              'rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-5 text-center text-xs text-slate-500 dark:text-slate-400',
              'Loading intermediate stops for this train…',
            ),
          );
        } else {
          const gridHost = createEl(doc, 'div');
          body.appendChild(gridHost);
          matrixController = renderMatrixGrid({
            container: gridHost,
            stations: train.stations,
            seatClass: currentSeatClass,
            ...(train.stationTimes ? { stationTimes: train.stationTimes } : {}),
            onCellSelect: (payload) => options.onCellSelect(train, payload),
          });
          matrixController.applyResultsMap(train.results, currentSeatClass);
        }
        card.appendChild(body);
      }

      cardRefs.set(train.trainNumber, {
        model: train,
        directBadge,
        progressPill,
        scanBtn: scanThisBtn,
        matrixController,
      });

      listEl.appendChild(card);
    }

    wrapper.appendChild(listEl);
    container.appendChild(wrapper);
  }

  const refreshTrainProgress = (ref: TrainCardRefs) => {
    const { scanned, total } = countScannedPairs(ref.model);
    ref.progressPill.className =
      scanned === total && total > 0
        ? 'rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300'
        : 'rounded-full bg-slate-200/70 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300';
    ref.progressPill.textContent =
      total > 0
        ? scanned === total
          ? `✓ ${scanned}/${total} scanned`
          : `${scanned}/${total} matrix pairs`
        : 'Matrix needs route stops';
  };

  const syncButtons = () => {
    scanAllBtn.className = currentScanning ? 'rm-btn-danger' : 'rm-btn-primary px-4';
    scanAllBtn.textContent = buildScanAllLabel(currentEstimate, currentScanning);
    scanAllBtn.disabled =
      currentRateLimitDisabled ||
      (!currentScanning && (trains.length === 0 || currentEstimate.totalUnique === 0));

    for (const ref of cardRefs.values()) {
      const isThisScanning = currentScanning && currentScanningTrain === ref.model.trainNumber;
      ref.scanBtn.className = isThisScanning
        ? 'rm-btn-danger py-1.5 px-3'
        : 'rm-btn-primary py-1.5 px-3';
      ref.scanBtn.textContent = isThisScanning ? '✕ Cancel' : '⟳ Scan Matrix';
      ref.scanBtn.disabled =
        currentRateLimitDisabled ||
        ref.model.stations.length < 2 ||
        (currentScanning && !isThisScanning);
    }
  };

  return {
    updateCell(trainNumber: string, result: RouteCellResult, seatClass: SeatClass) {
      const ref = cardRefs.get(trainNumber);
      if (!ref) return;
      ref.model.results.set(result.key, result);
      ref.matrixController?.updateCell(result.key, result, seatClass);
      const badgeSpec = getDirectClassBadge(ref.model, origin, destination, seatClass);
      ref.directBadge.className = badgeSpec.className;
      ref.directBadge.textContent = badgeSpec.text;
      refreshTrainProgress(ref);
    },
    markTrainPairsLoading(trainNumber: string, pairKeys: readonly string[]) {
      const ref = cardRefs.get(trainNumber);
      if (!ref?.matrixController) return;
      for (const key of pairKeys) {
        const cell = ref.matrixController.getCellElement(key);
        if (cell) {
          cell.className = 'rm-cell rm-tier-loading';
          cell.textContent = '…';
        }
      }
    },
    refreshClass(seatClass: SeatClass) {
      currentSeatClass = seatClass;
      for (const ref of cardRefs.values()) {
        const badgeSpec = getDirectClassBadge(ref.model, origin, destination, seatClass);
        ref.directBadge.className = badgeSpec.className;
        ref.directBadge.textContent = badgeSpec.text;
        ref.matrixController?.applyResultsMap(ref.model.results, seatClass);
      }
    },
    setEstimate(estimate: UncachedEstimate) {
      currentEstimate = estimate;
      estimateText.textContent = buildEstimateSummary(currentEstimate, trains.length);
      syncButtons();
    },
    setScanningState(isScanning: boolean, scanningTrainNumber?: string | null) {
      currentScanning = isScanning;
      currentScanningTrain = scanningTrainNumber ?? null;
      syncButtons();
    },
    setRateLimitDisabled(disabled: boolean) {
      currentRateLimitDisabled = disabled;
      syncButtons();
    },
  };
}
