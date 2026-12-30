import type { SeatClass } from '../types/rail';
import type { DayDirectResult } from '../utils/apiQueue';
import { classifySeatAvailability, mergeTripsByClass } from '../utils/matrixEngine';
import { formatStationLabel } from '../utils/trainCatalog';
import { createEl } from './dom';

const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export interface TenDayStripOptions {
  host: HTMLElement;
  origin: string;
  destination: string;
  seatClass: SeatClass;
  dates: readonly string[];
  selectedDate: string;
  results: ReadonlyMap<string, DayDirectResult>;
  filterTrainNumber?: string | null;
  loadingDates?: ReadonlySet<string>;
  onSelectDate: (isoDate: string) => void;
  onClose: () => void;
}

export function getNextAdvanceDates(
  count = 10,
  referenceDate: Date = new Date(),
): string[] {
  const dates: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const d = new Date(
      referenceDate.getFullYear(),
      referenceDate.getMonth(),
      referenceDate.getDate() + i,
    );
    const yyyy = String(d.getFullYear());
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    dates.push(`${yyyy}-${mm}-${dd}`);
  }
  return dates;
}

function formatDayChipHeader(isoDate: string): { weekday: string; dayMonth: string } {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return { weekday: '', dayMonth: isoDate };
  const dt = new Date(Date.UTC(y, m - 1, d));
  return {
    weekday: WEEKDAYS_SHORT[dt.getUTCDay()] ?? '',
    dayMonth: `${d} ${MONTHS_SHORT[m - 1] ?? ''}`,
  };
}

function summarizeDayForUi(
  res: DayDirectResult | undefined,
  seatClass: SeatClass,
  filterTrainNumber: string | null | undefined,
  isLoading: boolean,
): { label: string; sub: string; badgeClass: string } {
  if (isLoading) {
    return {
      label: '…',
      sub: 'Checking',
      badgeClass: 'bg-slate-200/70 dark:bg-slate-800 text-slate-500 dark:text-slate-400 animate-pulse',
    };
  }
  if (!res) {
    return {
      label: '—',
      sub: 'Pending',
      badgeClass: 'bg-slate-100 dark:bg-slate-800/80 text-slate-400 dark:text-slate-500',
    };
  }
  if (res.status === 'off_day') {
    return {
      label: 'OFF',
      sub: 'No run',
      badgeClass: 'bg-rose-500/12 text-rose-700 dark:text-rose-300',
    };
  }
  if (res.status === 'error') {
    return {
      label: 'Err',
      sub: res.error ?? 'Failed',
      badgeClass: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
    };
  }

  if (filterTrainNumber) {
    const byClass = mergeTripsByClass(res.trips, filterTrainNumber);
    const info = byClass[seatClass];
    if (!info) {
      return {
        label: 'N/A',
        sub: seatClass,
        badgeClass: 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400',
      };
    }
    const tier = classifySeatAvailability(info.seats);
    const color =
      tier === 'available'
        ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
        : tier === 'low'
          ? 'bg-amber-500/18 text-amber-800 dark:text-amber-300'
          : 'bg-rose-500/15 text-rose-700 dark:text-rose-300';
    return {
      label: info.seats === 0 ? 'Sold Out' : `${info.seats} seat${info.seats === 1 ? '' : 's'}`,
      sub: `৳${info.fare}${res.fromCache ? ' • cached' : ''}`,
      badgeClass: color,
    };
  }

  let totalSeats = 0;
  let matchingTrains = 0;
  for (const trip of res.trips) {
    const info = trip.byClass[seatClass];
    if (info) {
      matchingTrains += 1;
      totalSeats += info.seats;
    }
  }
  if (matchingTrains === 0) {
    return {
      label: 'N/A',
      sub: `${res.trips.length} train${res.trips.length === 1 ? '' : 's'}`,
      badgeClass: 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400',
    };
  }
  const tier = classifySeatAvailability(totalSeats);
  const color =
    tier === 'available'
      ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
      : tier === 'low'
        ? 'bg-amber-500/18 text-amber-800 dark:text-amber-300'
        : 'bg-rose-500/15 text-rose-700 dark:text-rose-300';
  return {
    label: totalSeats === 0 ? 'Sold Out' : `${totalSeats} seat${totalSeats === 1 ? '' : 's'}`,
    sub: `${matchingTrains}t${res.fromCache ? ' • cached' : ''}`,
    badgeClass: color,
  };
}

export function renderTenDayStrip(options: TenDayStripOptions): void {
  const {
    host,
    origin,
    destination,
    seatClass,
    dates,
    selectedDate,
    results,
    filterTrainNumber,
    loadingDates,
    onSelectDate,
    onClose,
  } = options;
  const doc = host.ownerDocument;
  host.textContent = '';

  const card = createEl(
    doc,
    'div',
    'rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-[#0F172A]/70 p-3 flex flex-col gap-2.5',
  );
  card.id = 'ten-day-strip-panel';

  const header = createEl(doc, 'div', 'flex flex-wrap items-center justify-between gap-2');
  const scopeLabel = filterTrainNumber ? `Train ${filterTrainNumber}` : 'All trains';
  header.appendChild(
    createEl(
      doc,
      'div',
      'text-[11px] font-semibold text-slate-700 dark:text-slate-200',
      `Next ${dates.length} Days: ${formatStationLabel(origin)} → ${formatStationLabel(destination)} • ${seatClass} (${scopeLabel})`,
    ),
  );

  const closeBtn = createEl(doc, 'button', 'rm-btn-secondary py-1 px-2 text-[11px]', '✕ Hide');
  closeBtn.type = 'button';
  closeBtn.id = 'ten-day-strip-close';
  closeBtn.addEventListener('click', onClose);
  header.appendChild(closeBtn);

  const row = createEl(doc, 'div', 'flex items-stretch gap-2 overflow-x-auto pb-1');
  row.setAttribute('role', 'list');

  for (const dateIso of dates) {
    const { weekday, dayMonth } = formatDayChipHeader(dateIso);
    const res = results.get(dateIso);
    const summary = summarizeDayForUi(
      res,
      seatClass,
      filterTrainNumber,
      Boolean(loadingDates?.has(dateIso)),
    );
    const isSelected = dateIso === selectedDate;

    const btn = createEl(
      doc,
      'button',
      `shrink-0 min-w-[94px] rounded-xl border px-2.5 py-2 flex flex-col items-center gap-1 text-center transition-colors cursor-pointer ${
        isSelected
          ? 'border-emerald-500 ring-1 ring-emerald-500 bg-white dark:bg-[#111827]'
          : 'border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#111827]/80 hover:border-emerald-400/60'
      }`,
    );
    btn.type = 'button';
    btn.dataset.date = dateIso;
    btn.setAttribute('role', 'listitem');
    btn.setAttribute('aria-pressed', String(isSelected));
    btn.disabled = res?.status === 'off_day';
    btn.addEventListener('click', () => {
      onSelectDate(dateIso);
    });

    btn.append(
      createEl(
        doc,
        'span',
        'text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400',
        `${weekday} • ${dayMonth}`,
      ),
      createEl(
        doc,
        'span',
        `w-full rounded-md px-1.5 py-0.5 text-[11px] font-bold ${summary.badgeClass}`,
        summary.label,
      ),
      createEl(
        doc,
        'span',
        'text-[10px] text-slate-500 dark:text-slate-400 whitespace-nowrap',
        summary.sub,
      ),
    );

    row.appendChild(btn);
  }

  card.append(header, row);
  host.appendChild(card);
}
