import { API_QUEUE_CONFIG, isSeatClass } from '../config/apiConfig';
import type {
  AvailabilityTier,
  ClassAvailability,
  LiveTripSummary,
  RouteCellResult,
  RoutePair,
  SeatClass,
  SplitTicketSuggestion,
} from '../types/rail';

export function makePairKey(origin: string, destination: string): string {
  return `${origin.trim()}__${destination.trim()}`;
}

export function normalizeOrderedStations(stations: readonly string[]): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();

  for (const raw of stations) {
    if (typeof raw !== 'string') {
      continue;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      continue;
    }
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    unique.push(trimmed);
  }

  return unique;
}

export function generateForwardRoutePairs(stations: readonly string[]): RoutePair[] {
  const ordered = normalizeOrderedStations(stations);
  if (ordered.length < 2) {
    return [];
  }

  const pairs: RoutePair[] = [];
  for (let i = 0; i < ordered.length - 1; i += 1) {
    const origin = ordered[i]!;
    for (let j = i + 1; j < ordered.length; j += 1) {
      const destination = ordered[j]!;
      pairs.push({
        key: makePairKey(origin, destination),
        origin,
        destination,
        originIndex: i,
        destinationIndex: j,
      });
    }
  }

  return pairs;
}

export function clampNonNegativeNumber(value: unknown): number {
  const num = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(num) || num < 0) {
    return 0;
  }
  return num;
}

export function classifySeatAvailability(seats: number | null | undefined): AvailabilityTier {
  if (seats === null || seats === undefined || Number.isNaN(seats)) {
    return 'na';
  }
  const safeSeats = Math.floor(clampNonNegativeNumber(seats));
  if (safeSeats >= API_QUEUE_CONFIG.lowSeatThreshold) {
    return 'available';
  }
  if (safeSeats > 0) {
    return 'low';
  }
  return 'sold_out';
}

export function formatCellBadgeText(info: ClassAvailability | null | undefined): string {
  if (!info) {
    return '—';
  }
  const seats = Math.floor(clampNonNegativeNumber(info.seats));
  const fare = Math.round(clampNonNegativeNumber(info.fare));
  const seatUnit = seats === 1 ? 'seat' : 'seats';
  return `${seats} ${seatUnit} / ৳${fare}`;
}

function matchesTargetTrainNumber(record: Record<string, unknown>, targetNumber: string): boolean {
  const cleanTarget = targetNumber.trim();
  if (!cleanTarget) {
    return false;
  }

  const directCodes = [record.train_model, record.train_code, record.train_number];
  for (const code of directCodes) {
    if (
      (typeof code === 'string' || typeof code === 'number') &&
      String(code).trim() === cleanTarget
    ) {
      return true;
    }
  }

  const labelCandidates = [record.trip_number, record.train_name];
  const escaped = cleanTarget.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const boundaryRegex = new RegExp(`(?:^|\\D)${escaped}(?:\\D|$)`);

  for (const label of labelCandidates) {
    if (typeof label === 'string' && boundaryRegex.test(label)) {
      return true;
    }
  }

  return false;
}

function extractTrainsArray(payload: unknown): Array<Record<string, unknown>> {
  if (typeof payload !== 'object' || payload === null) {
    return [];
  }
  const root = payload as Record<string, unknown>;
  const dataObj =
    typeof root.data === 'object' && root.data !== null
      ? (root.data as Record<string, unknown>)
      : root;

  const rawTrains = Array.isArray(dataObj.trains) ? dataObj.trains : [];
  return rawTrains.filter(
    (item): item is Record<string, unknown> => typeof item === 'object' && item !== null,
  );
}

export interface ParseTripsOptions {
  payload: unknown;
  targetTrainNumber: string;
  origin: string;
  destination: string;
  dateOfJourney: string;
  fromCache?: boolean;
  fetchedAt?: number;
}

function extractTrainSeatClasses(
  train: Record<string, unknown>,
): Partial<Record<SeatClass, ClassAvailability>> {
  const byClass: Partial<Record<SeatClass, ClassAvailability>> = {};

  // Schema A: nested seat_types[] array from Shohoz search-trips-v2
  if (Array.isArray(train.seat_types)) {
    for (const rawSeatType of train.seat_types) {
      if (typeof rawSeatType !== 'object' || rawSeatType === null) {
        continue;
      }
      const entry = rawSeatType as Record<string, unknown>;
      const classCode = entry.type ?? entry.seat_class;
      if (!isSeatClass(classCode)) {
        continue;
      }

      const counts =
        typeof entry.seat_counts === 'object' && entry.seat_counts !== null
          ? (entry.seat_counts as Record<string, unknown>)
          : null;
      const onlineSeats = Math.floor(
        clampNonNegativeNumber(counts ? counts.online : entry.online_seat),
      );
      const offlineSeats = Math.floor(
        clampNonNegativeNumber(counts ? counts.offline : entry.offline_seat),
      );
      const explicitTotal =
        entry.total_seat_available !== undefined
          ? Math.floor(clampNonNegativeNumber(entry.total_seat_available))
          : onlineSeats + offlineSeats;
      const baseFare = clampNonNegativeNumber(entry.fare);
      const vatAmount = clampNonNegativeNumber(entry.vat_amount);

      byClass[classCode] = {
        seatClass: classCode,
        seats: explicitTotal,
        onlineSeats: counts ? onlineSeats : explicitTotal,
        offlineSeats,
        fare: Math.round(baseFare + vatAmount),
        vatAmount: Math.round(vatAmount),
      };
    }
  }

  // Schema B: flat train entry per seat_class
  if (isSeatClass(train.seat_class)) {
    const seatClass = train.seat_class;
    const totalSeats = Math.floor(clampNonNegativeNumber(train.total_seat_available));
    const baseFare = clampNonNegativeNumber(train.fare);
    const vatAmount = clampNonNegativeNumber(train.vat_amount);

    byClass[seatClass] = {
      seatClass,
      seats: totalSeats,
      onlineSeats: totalSeats,
      offlineSeats: 0,
      fare: Math.round(baseFare + vatAmount),
      vatAmount: Math.round(vatAmount),
    };
  }

  return byClass;
}

function extractTrainNumberFromRecord(record: Record<string, unknown>): string | null {
  const directCodes = [record.train_model, record.train_code, record.train_number];
  for (const code of directCodes) {
    if (typeof code === 'string' || typeof code === 'number') {
      const cleaned = String(code).trim();
      if (cleaned) {
        return cleaned;
      }
    }
  }

  const labelCandidates = [record.trip_number, record.train_name];
  for (const label of labelCandidates) {
    if (typeof label !== 'string') continue;
    const parenMatch = /\((\d{2,5})\)/.exec(label);
    if (parenMatch?.[1]) {
      return parenMatch[1];
    }
    const wordMatches = [...label.matchAll(/\b(\d{2,5})\b/g)];
    const lastMatch = wordMatches[wordMatches.length - 1];
    if (lastMatch?.[1]) {
      return lastMatch[1];
    }
  }

  return null;
}

function extractTrainNameFromRecord(
  record: Record<string, unknown>,
  trainNumber: string,
): string {
  const rawLabel =
    typeof record.trip_number === 'string' && record.trip_number.trim()
      ? record.trip_number.trim()
      : typeof record.train_name === 'string' && record.train_name.trim()
        ? record.train_name.trim()
        : '';

  if (!rawLabel) {
    return `Train ${trainNumber}`;
  }

  const cleaned = rawLabel.replace(/\s*\(\d{2,5}\)\s*$/, '').trim();
  return cleaned || rawLabel;
}

function optionalStringField(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

export function parseAllTrainsFromShohozPayload(payload: unknown): LiveTripSummary[] {
  const trains = extractTrainsArray(payload);
  const byNumber = new Map<string, LiveTripSummary>();

  for (const train of trains) {
    const trainNumber = extractTrainNumberFromRecord(train);
    if (!trainNumber) {
      continue;
    }

    const classes = extractTrainSeatClasses(train);
    const existing = byNumber.get(trainNumber);
    if (existing) {
      existing.byClass = {
        ...existing.byClass,
        ...classes,
      };
      if (!existing.departureDateTime) {
        existing.departureDateTime = optionalStringField(train.departure_date_time);
      }
      if (!existing.arrivalDateTime) {
        existing.arrivalDateTime = optionalStringField(train.arrival_date_time);
      }
      if (!existing.travelTime) {
        existing.travelTime = optionalStringField(train.travel_time);
      }
      continue;
    }

    const departureDateTime = optionalStringField(train.departure_date_time);
    const arrivalDateTime = optionalStringField(train.arrival_date_time);
    const travelTime = optionalStringField(train.travel_time);

    byNumber.set(trainNumber, {
      trainNumber,
      trainName: extractTrainNameFromRecord(train, trainNumber),
      ...(departureDateTime ? { departureDateTime } : {}),
      ...(arrivalDateTime ? { arrivalDateTime } : {}),
      ...(travelTime ? { travelTime } : {}),
      byClass: classes,
    });
  }

  return [...byNumber.values()];
}

export function mergeTripsByClass(
  trips: readonly LiveTripSummary[],
  targetTrainNumber: string,
): Partial<Record<SeatClass, ClassAvailability>> {
  const cleanTarget = targetTrainNumber.trim();
  const byClass: Partial<Record<SeatClass, ClassAvailability>> = {};

  for (const trip of trips) {
    if (trip.trainNumber === cleanTarget) {
      Object.assign(byClass, trip.byClass);
    }
  }

  return byClass;
}

export function parseShohozTripsPayload(options: ParseTripsOptions): RouteCellResult {
  const {
    payload,
    targetTrainNumber,
    origin,
    destination,
    dateOfJourney,
    fromCache = false,
    fetchedAt = Date.now(),
  } = options;

  const byClass: Partial<Record<SeatClass, ClassAvailability>> = {};
  const trains = extractTrainsArray(payload);

  for (const train of trains) {
    if (!matchesTargetTrainNumber(train, targetTrainNumber)) {
      continue;
    }

    Object.assign(byClass, extractTrainSeatClasses(train));
  }

  return {
    key: makePairKey(origin, destination),
    origin: origin.trim(),
    destination: destination.trim(),
    trainNumber: targetTrainNumber.trim(),
    dateOfJourney,
    byClass,
    fetchedAt,
    fromCache,
  };
}

export function findSplitTicketSuggestions(
  stations: readonly string[],
  origin: string,
  destination: string,
  seatClass: SeatClass,
  resultsMap: ReadonlyMap<string, RouteCellResult>,
): SplitTicketSuggestion[] {
  const ordered = normalizeOrderedStations(stations);
  const originIdx = ordered.findIndex((s) => s.toLowerCase() === origin.trim().toLowerCase());
  const destIdx = ordered.findIndex((s) => s.toLowerCase() === destination.trim().toLowerCase());

  if (originIdx < 0 || destIdx <= originIdx + 1) {
    return [];
  }

  const cleanOrigin = ordered[originIdx]!;
  const cleanDest = ordered[destIdx]!;
  const suggestions: SplitTicketSuggestion[] = [];

  for (let midIdx = originIdx + 1; midIdx < destIdx; midIdx += 1) {
    const viaStation = ordered[midIdx]!;
    const leg1Cell = resultsMap.get(makePairKey(cleanOrigin, viaStation));
    const leg2Cell = resultsMap.get(makePairKey(viaStation, cleanDest));

    const leg1Info = leg1Cell?.byClass[seatClass];
    const leg2Info = leg2Cell?.byClass[seatClass];

    if (!leg1Info || !leg2Info) {
      continue;
    }

    const leg1Seats = Math.floor(clampNonNegativeNumber(leg1Info.seats));
    const leg2Seats = Math.floor(clampNonNegativeNumber(leg2Info.seats));

    if (leg1Seats <= 0 || leg2Seats <= 0) {
      continue;
    }

    const leg1Fare = Math.round(clampNonNegativeNumber(leg1Info.fare));
    const leg2Fare = Math.round(clampNonNegativeNumber(leg2Info.fare));

    suggestions.push({
      viaStation,
      firstLeg: {
        origin: cleanOrigin,
        destination: viaStation,
        seats: leg1Seats,
        fare: leg1Fare,
      },
      secondLeg: {
        origin: viaStation,
        destination: cleanDest,
        seats: leg2Seats,
        fare: leg2Fare,
      },
      totalFare: leg1Fare + leg2Fare,
      minSeats: Math.min(leg1Seats, leg2Seats),
    });
  }

  return suggestions.sort((a, b) => {
    if (b.minSeats !== a.minSeats) {
      return b.minSeats - a.minSeats;
    }
    return a.totalFare - b.totalFare;
  });
}
