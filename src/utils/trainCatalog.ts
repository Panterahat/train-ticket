import rawTrains from '../data/trains.json';
import { isSeatClass } from '../config/apiConfig';
import type { TrainDefinition } from '../types/rail';

const TRAINS_CATALOG: readonly TrainDefinition[] = Object.freeze(rawTrains as TrainDefinition[]);

export function formatStationLabel(stationCode: string): string {
  return stationCode.trim().replace(/_/g, ' ');
}

export function formatTrainOptionLabel(train: TrainDefinition): string {
  return `${train.name} (${train.number}) • ${formatStationLabel(train.origin)} to ${formatStationLabel(train.destination)}`;
}

export function getAllTrains(): readonly TrainDefinition[] {
  return TRAINS_CATALOG;
}

export function getTrainByIdOrNumber(
  identifier: string,
  catalog: readonly TrainDefinition[] = TRAINS_CATALOG,
): TrainDefinition | undefined {
  const normalized = identifier.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  return catalog.find(
    (train) => train.id.toLowerCase() === normalized || train.number.toLowerCase() === normalized,
  );
}

export function searchTrains(
  query: string,
  catalog: readonly TrainDefinition[] = TRAINS_CATALOG,
): TrainDefinition[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return [...catalog];
  }

  return catalog.filter((train) => {
    if (
      train.name.toLowerCase().includes(normalizedQuery) ||
      train.number.toLowerCase().includes(normalizedQuery) ||
      train.id.toLowerCase().includes(normalizedQuery)
    ) {
      return true;
    }

    return train.stations.some((station) => {
      const codeLower = station.toLowerCase();
      const labelLower = formatStationLabel(station).toLowerCase();
      return codeLower.includes(normalizedQuery) || labelLower.includes(normalizedQuery);
    });
  });
}

export function getAllUniqueStations(
  catalog: readonly TrainDefinition[] = TRAINS_CATALOG,
): string[] {
  const seen = new Set<string>();
  const stations: string[] = [];

  for (const train of catalog) {
    for (const station of train.stations) {
      const trimmed = station.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      stations.push(trimmed);
    }
  }

  return stations.sort((a, b) => formatStationLabel(a).localeCompare(formatStationLabel(b)));
}

export function sliceStationsBetween(
  stations: readonly string[],
  origin: string,
  destination: string,
): string[] {
  const originLower = origin.trim().toLowerCase();
  const destLower = destination.trim().toLowerCase();
  if (!originLower || !destLower || originLower === destLower) {
    return [];
  }

  const originIdx = stations.findIndex((s) => s.trim().toLowerCase() === originLower);
  const destIdx = stations.findIndex((s) => s.trim().toLowerCase() === destLower);
  if (originIdx < 0 || destIdx <= originIdx) {
    return [];
  }

  return stations.slice(originIdx, destIdx + 1);
}

export function findTrainsBetweenStations(
  origin: string,
  destination: string,
  catalog: readonly TrainDefinition[] = TRAINS_CATALOG,
): TrainDefinition[] {
  const originLower = origin.trim().toLowerCase();
  const destLower = destination.trim().toLowerCase();
  if (!originLower || !destLower || originLower === destLower) {
    return [];
  }

  return catalog.filter((train) => sliceStationsBetween(train.stations, origin, destination).length >= 2);
}

export interface TrainValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateTrainDefinition(train: TrainDefinition): TrainValidationResult {
  const errors: string[] = [];

  if (!train.id.trim()) {
    errors.push('Train id must be non-empty.');
  }

  if (!/^\d{2,5}$/.test(train.number.trim())) {
    errors.push(`Invalid train number "${train.number}".`);
  }

  if (!train.name.trim()) {
    errors.push('Train name must be non-empty.');
  }

  if (train.stations.length < 2) {
    errors.push(`Train "${train.id}" must include at least 2 ordered stations.`);
  } else {
    if (train.stations[0] !== train.origin) {
      errors.push(`Train "${train.id}" first station must match origin "${train.origin}".`);
    }
    if (train.stations[train.stations.length - 1] !== train.destination) {
      errors.push(
        `Train "${train.id}" last station must match destination "${train.destination}".`,
      );
    }
  }

  const seenStations = new Set<string>();
  for (const station of train.stations) {
    const trimmed = station.trim();
    if (!trimmed) {
      errors.push(`Train "${train.id}" contains an empty station entry.`);
      continue;
    }
    const key = trimmed.toLowerCase();
    if (seenStations.has(key)) {
      errors.push(`Train "${train.id}" contains duplicate station "${station}".`);
    }
    seenStations.add(key);
  }

  if (train.classes.length === 0 || train.classes.some((cls) => !isSeatClass(cls))) {
    errors.push(`Train "${train.id}" must declare at least one supported SeatClass.`);
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
