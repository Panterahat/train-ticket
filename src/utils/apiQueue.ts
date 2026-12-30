import {
  API_QUEUE_CONFIG,
  UI_STORAGE_KEYS,
  buildAuthHeaders,
  buildSearchTripsUrl,
  isSeatClass,
  isValidIsoDate,
} from '../config/apiConfig';
import type {
  LiveTripSummary,
  RailSession,
  RouteCellResult,
  RoutePair,
  SeatClass,
} from '../types/rail';
import {
  makePairKey,
  mergeTripsByClass,
  parseAllTrainsFromShohozPayload,
} from './matrixEngine';

export interface QueueProgressSnapshot {
  completed: number;
  total: number;
  percentage: number;
  cachedHits: number;
}

export type ScanOutcomeStatus = 'completed' | 'cancelled' | 'auth_expired' | 'rate_limited';

export interface ScanMatrixOutcome {
  status: ScanOutcomeStatus;
  httpStatus?: 401 | 403;
  cooldownSeconds?: number;
  completed: number;
  total: number;
  cachedHits: number;
  results: Map<string, RouteCellResult>;
}

export interface DirectTripsRequest {
  origin: string;
  destination: string;
  dateOfJourney: string;
  seatClass: SeatClass;
  session: RailSession;
  signal?: AbortSignal;
  bypassCache?: boolean;
  onAuthExpired?: (httpStatus: 401 | 403) => void;
  onRateLimit?: (cooldownSeconds: number) => void;
}

export interface DirectTripsOutcome {
  status: ScanOutcomeStatus;
  httpStatus?: 401 | 403;
  cooldownSeconds?: number;
  trips: LiveTripSummary[];
  fromCache: boolean;
  error?: string;
}

export interface MultiTrainScanTarget {
  trainNumber: string;
  pairs: readonly RoutePair[];
}

export interface ScanMultiMatrixRequest {
  dateOfJourney: string;
  seatClass: SeatClass;
  trains: readonly MultiTrainScanTarget[];
  session: RailSession;
  signal?: AbortSignal;
  bypassCache?: boolean;
  onCellUpdate?: (result: RouteCellResult, trainNumber: string, pair: RoutePair) => void;
  onProgress?: (progress: QueueProgressSnapshot) => void;
  onAuthExpired?: (httpStatus: 401 | 403) => void;
  onRateLimit?: (cooldownSeconds: number) => void;
}

export interface ScanMultiMatrixOutcome {
  status: ScanOutcomeStatus;
  httpStatus?: 401 | 403;
  cooldownSeconds?: number;
  completed: number;
  total: number;
  cachedHits: number;
  resultsByTrain: Map<string, Map<string, RouteCellResult>>;
}

export interface UncachedEstimate {
  totalUnique: number;
  uncachedUnique: number;
  estimatedSeconds: number;
}

export interface CacheStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface DayDirectResult {
  dateOfJourney: string;
  status: 'ok' | 'off_day' | 'error';
  trips: LiveTripSummary[];
  fetchedAt: number;
  fromCache: boolean;
  error?: string;
}

export interface CheckNextDaysRequest {
  origin: string;
  destination: string;
  dates: readonly string[];
  seatClass: SeatClass;
  session: RailSession;
  skipDates?: ReadonlySet<string>;
  signal?: AbortSignal;
  bypassCache?: boolean;
  onDayUpdate?: (result: DayDirectResult) => void;
  onProgress?: (progress: QueueProgressSnapshot) => void;
  onAuthExpired?: (httpStatus: 401 | 403) => void;
  onRateLimit?: (cooldownSeconds: number) => void;
}

export interface CheckNextDaysOutcome {
  status: ScanOutcomeStatus;
  httpStatus?: 401 | 403;
  cooldownSeconds?: number;
  completed: number;
  total: number;
  cachedHits: number;
  results: Map<string, DayDirectResult>;
}

export interface MatrixQueueOptions {
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  batchSize?: number;
  batchDelayMs?: number;
  cacheTtlMs?: number;
  requestTimeoutMs?: number;
  maxRetries?: number;
  initialRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  persistStorage?: CacheStorageAdapter | null;
  persistKey?: string;
}

export interface ScanMatrixRequest {
  trainNumber: string;
  dateOfJourney: string;
  seatClass: SeatClass;
  pairs: readonly RoutePair[];
  session: RailSession;
  signal?: AbortSignal;
  bypassCache?: boolean;
  onCellUpdate?: (result: RouteCellResult, pair: RoutePair) => void;
  onProgress?: (progress: QueueProgressSnapshot) => void;
  onAuthExpired?: (httpStatus: 401 | 403) => void;
  onRateLimit?: (cooldownSeconds: number) => void;
}

interface SharedPairCacheRecord {
  trips: Map<string, LiveTripSummary>;
  fetchedAt: number;
  expiresAt: number;
  coversAllClasses: boolean;
  queriedClasses: Set<SeatClass>;
}

interface RawPairFetchResult {
  trips: LiveTripSummary[];
  fetchedAt: number;
  fromCache: boolean;
  error?: string;
}

class AuthExpiredHttpError extends Error {
  public readonly httpStatus: 401 | 403;

  constructor(httpStatus: 401 | 403) {
    super(`Authentication rejected with HTTP ${httpStatus}`);
    this.name = 'AuthExpiredHttpError';
    this.httpStatus = httpStatus;
  }
}

class RateLimitExceededError extends Error {
  public readonly cooldownSeconds: number;

  constructor(cooldownSeconds: number) {
    super(`Rate limit exceeded; cooldown ${cooldownSeconds}s`);
    this.name = 'RateLimitExceededError';
    this.cooldownSeconds = cooldownSeconds;
  }
}

function computeRateLimitCooldownSeconds(retryAfterHeader: string | null): number {
  if (retryAfterHeader) {
    const parsed = Number(retryAfterHeader.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.ceil(parsed) + API_QUEUE_CONFIG.rateLimitBufferSec;
    }
  }
  return API_QUEUE_CONFIG.rateLimitDefaultCooldownSec;
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }

  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function payloadHasNestedSeatTypes(payload: unknown): boolean {
  if (typeof payload !== 'object' || payload === null) {
    return false;
  }
  const root = payload as Record<string, unknown>;
  const dataObj =
    typeof root.data === 'object' && root.data !== null
      ? (root.data as Record<string, unknown>)
      : root;
  if (!Array.isArray(dataObj.trains)) {
    return false;
  }
  return dataObj.trains.some(
    (train) =>
      typeof train === 'object' &&
      train !== null &&
      Array.isArray((train as Record<string, unknown>).seat_types),
  );
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

function buildCellFromTrips(
  pair: RoutePair,
  trainNumber: string,
  dateOfJourney: string,
  raw: RawPairFetchResult,
): RouteCellResult {
  if (raw.error) {
    return {
      key: pair.key,
      origin: pair.origin,
      destination: pair.destination,
      trainNumber,
      dateOfJourney,
      byClass: {},
      fetchedAt: raw.fetchedAt,
      fromCache: false,
      error: raw.error,
    };
  }

  return {
    key: pair.key,
    origin: pair.origin,
    destination: pair.destination,
    trainNumber,
    dateOfJourney,
    byClass: mergeTripsByClass(raw.trips, trainNumber),
    fetchedAt: raw.fetchedAt,
    fromCache: raw.fromCache,
  };
}

function cloneTripSummary(trip: LiveTripSummary): LiveTripSummary {
  return {
    ...trip,
    byClass: { ...trip.byClass },
  };
}

const MAX_PERSISTED_CACHE_ENTRIES = 250;

export class MatrixApiQueue {
  private readonly fetchFn: typeof fetch;
  private readonly nowFn: () => number;
  private readonly batchSize: number;
  private readonly batchDelayMs: number;
  private readonly cacheTtlMs: number;
  private readonly requestTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly initialRetryDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly persistStorage: CacheStorageAdapter | null;
  private readonly persistKey: string;
  private readonly cache = new Map<string, SharedPairCacheRecord>();
  private activeController: AbortController | null = null;

  constructor(options: MatrixQueueOptions = {}) {
    this.fetchFn = options.fetchFn ?? ((...args) => globalThis.fetch(...args));
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.batchSize = Math.max(1, options.batchSize ?? API_QUEUE_CONFIG.batchSize);
    this.batchDelayMs = Math.max(0, options.batchDelayMs ?? API_QUEUE_CONFIG.batchDelayMs);
    this.cacheTtlMs = Math.max(0, options.cacheTtlMs ?? API_QUEUE_CONFIG.cacheTtlMs);
    this.requestTimeoutMs = Math.max(
      50,
      options.requestTimeoutMs ?? API_QUEUE_CONFIG.requestTimeoutMs,
    );
    this.maxRetries = Math.max(0, options.maxRetries ?? API_QUEUE_CONFIG.maxRetries);
    this.initialRetryDelayMs = Math.max(
      0,
      options.initialRetryDelayMs ?? API_QUEUE_CONFIG.initialRetryDelayMs,
    );
    this.maxRetryDelayMs = Math.max(
      this.initialRetryDelayMs,
      options.maxRetryDelayMs ?? API_QUEUE_CONFIG.maxRetryDelayMs,
    );
    this.persistStorage = options.persistStorage ?? null;
    this.persistKey = options.persistKey ?? UI_STORAGE_KEYS.pairCache;
    this.loadPersistedCache();
  }

  private loadPersistedCache(): void {
    if (!this.persistStorage || this.cacheTtlMs <= 0) {
      return;
    }

    let raw: string | null;
    try {
      raw = this.persistStorage.getItem(this.persistKey);
    } catch {
      return;
    }
    if (!raw) return;

    try {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed !== 'object' || parsed === null) return;
      const root = parsed as { v?: unknown; entries?: unknown };
      if (root.v !== 1 || !Array.isArray(root.entries)) return;

      const now = this.nowFn();
      for (const item of root.entries) {
        if (!Array.isArray(item) || item.length !== 2) continue;
        const [cacheKey, record] = item as [unknown, unknown];
        if (typeof cacheKey !== 'string' || typeof record !== 'object' || record === null) {
          continue;
        }
        const rec = record as {
          trips?: unknown;
          fetchedAt?: unknown;
          expiresAt?: unknown;
          coversAllClasses?: unknown;
          queriedClasses?: unknown;
        };
        if (
          typeof rec.expiresAt !== 'number' ||
          !Number.isFinite(rec.expiresAt) ||
          rec.expiresAt <= now
        ) {
          continue;
        }
        if (typeof rec.fetchedAt !== 'number' || !Number.isFinite(rec.fetchedAt)) {
          continue;
        }
        if (!Array.isArray(rec.trips)) continue;

        const tripsMap = new Map<string, LiveTripSummary>();
        for (const trip of rec.trips) {
          if (typeof trip !== 'object' || trip === null) continue;
          const t = trip as LiveTripSummary;
          if (typeof t.trainNumber !== 'string' || !t.trainNumber.trim()) continue;
          if (typeof t.byClass !== 'object' || t.byClass === null) continue;
          tripsMap.set(t.trainNumber, cloneTripSummary(t));
        }

        const queriedClasses = new Set<SeatClass>();
        if (Array.isArray(rec.queriedClasses)) {
          for (const cls of rec.queriedClasses) {
            if (isSeatClass(cls)) {
              queriedClasses.add(cls);
            }
          }
        }

        this.cache.set(cacheKey, {
          trips: tripsMap,
          fetchedAt: rec.fetchedAt,
          expiresAt: rec.expiresAt,
          coversAllClasses: Boolean(rec.coversAllClasses),
          queriedClasses,
        });
      }
    } catch {
      // Ignore corrupt cache blobs
    }
  }

  private savePersistedCache(): void {
    if (!this.persistStorage || this.cacheTtlMs <= 0) {
      return;
    }

    this.pruneExpiredCache();
    let entries = [...this.cache.entries()];
    if (entries.length > MAX_PERSISTED_CACHE_ENTRIES) {
      entries = entries
        .sort((a, b) => b[1].fetchedAt - a[1].fetchedAt)
        .slice(0, MAX_PERSISTED_CACHE_ENTRIES);
      this.cache.clear();
      for (const [k, v] of entries) {
        this.cache.set(k, v);
      }
    }

    try {
      const payload = {
        v: 1,
        entries: entries.map(([key, rec]) => [
          key,
          {
            trips: [...rec.trips.values()],
            fetchedAt: rec.fetchedAt,
            expiresAt: rec.expiresAt,
            coversAllClasses: rec.coversAllClasses,
            queriedClasses: [...rec.queriedClasses],
          },
        ]),
      };
      this.persistStorage.setItem(this.persistKey, JSON.stringify(payload));
    } catch {
      // Ignore storage quota or sandbox errors
    }
  }

  public cancelActiveScan(): void {
    this.activeController?.abort();
    this.activeController = null;
  }

  public clearCache(): void {
    this.cache.clear();
    if (this.persistStorage) {
      try {
        this.persistStorage.removeItem(this.persistKey);
      } catch {
        // Ignore storage errors
      }
    }
  }

  public getCacheSize(): number {
    this.pruneExpiredCache();
    return this.cache.size;
  }

  public readCachedTripsForDate(
    origin: string,
    destination: string,
    dateOfJourney: string,
    seatClass: SeatClass,
  ): { trips: LiveTripSummary[]; fetchedAt: number } | null {
    const pairKey = makePairKey(origin, destination);
    const cached = this.readCachedTrips(dateOfJourney, pairKey, seatClass);
    if (!cached) {
      return null;
    }
    return {
      trips: cached.trips,
      fetchedAt: cached.fetchedAt,
    };
  }

  public countUncachedUniquePairs(
    dateOfJourney: string,
    seatClass: SeatClass,
    pairLists: readonly (readonly RoutePair[])[],
  ): UncachedEstimate {
    const uniqueKeys = new Set<string>();
    let uncachedUnique = 0;

    for (const list of pairLists) {
      for (const pair of list) {
        if (uniqueKeys.has(pair.key)) {
          continue;
        }
        uniqueKeys.add(pair.key);
        if (!this.readCachedTrips(dateOfJourney, pair.key, seatClass)) {
          uncachedUnique += 1;
        }
      }
    }

    const estimatedSeconds =
      uncachedUnique === 0 ? 0 : Math.max(1, Math.round(uncachedUnique * (this.batchDelayMs / 1000)));

    return {
      totalUnique: uniqueKeys.size,
      uncachedUnique,
      estimatedSeconds,
    };
  }

  public readCachedCellForTrain(
    trainNumber: string,
    dateOfJourney: string,
    pair: RoutePair,
    seatClass: SeatClass,
  ): RouteCellResult | null {
    const cached = this.readCachedTrips(dateOfJourney, pair.key, seatClass);
    if (!cached) {
      return null;
    }
    return buildCellFromTrips(pair, trainNumber, dateOfJourney, cached);
  }

  private makeCacheKey(dateOfJourney: string, pairKey: string): string {
    return `${dateOfJourney}::${pairKey}`;
  }

  private pruneExpiredCache(): void {
    const now = this.nowFn();
    for (const [key, entry] of this.cache.entries()) {
      if (entry.expiresAt <= now) {
        this.cache.delete(key);
      }
    }
  }

  private readCachedTrips(
    dateOfJourney: string,
    pairKey: string,
    seatClass: SeatClass,
  ): RawPairFetchResult | null {
    if (this.cacheTtlMs <= 0) {
      return null;
    }

    const cacheKey = this.makeCacheKey(dateOfJourney, pairKey);
    const entry = this.cache.get(cacheKey);
    if (!entry) {
      return null;
    }

    if (entry.expiresAt <= this.nowFn()) {
      this.cache.delete(cacheKey);
      return null;
    }

    if (!entry.coversAllClasses && !entry.queriedClasses.has(seatClass)) {
      return null;
    }

    return {
      trips: [...entry.trips.values()].map(cloneTripSummary),
      fetchedAt: entry.fetchedAt,
      fromCache: true,
    };
  }

  private writeCachedTrips(
    dateOfJourney: string,
    pairKey: string,
    seatClass: SeatClass,
    freshTrips: readonly LiveTripSummary[],
    coversAllClasses: boolean,
    fetchedAt: number,
  ): void {
    if (this.cacheTtlMs <= 0) {
      return;
    }

    const now = this.nowFn();
    const cacheKey = this.makeCacheKey(dateOfJourney, pairKey);
    const existing = this.cache.get(cacheKey);

    if (existing && existing.expiresAt > now) {
      for (const trip of freshTrips) {
        const prev = existing.trips.get(trip.trainNumber);
        if (prev) {
          existing.trips.set(trip.trainNumber, {
            ...prev,
            ...trip,
            byClass: {
              ...prev.byClass,
              ...trip.byClass,
            },
          });
        } else {
          existing.trips.set(trip.trainNumber, cloneTripSummary(trip));
        }
      }
      existing.coversAllClasses = existing.coversAllClasses || coversAllClasses;
      existing.queriedClasses.add(seatClass);
      existing.fetchedAt = fetchedAt;
      existing.expiresAt = now + this.cacheTtlMs;
      this.savePersistedCache();
      return;
    }

    const tripsMap = new Map<string, LiveTripSummary>();
    for (const trip of freshTrips) {
      tripsMap.set(trip.trainNumber, cloneTripSummary(trip));
    }

    this.cache.set(cacheKey, {
      trips: tripsMap,
      fetchedAt,
      expiresAt: now + this.cacheTtlMs,
      coversAllClasses,
      queriedClasses: new Set([seatClass]),
    });
    this.savePersistedCache();
  }

  private computeRetryDelayMs(attempt: number, retryAfterHeader: string | null): number {
    if (retryAfterHeader) {
      const parsedSeconds = Number(retryAfterHeader);
      if (Number.isFinite(parsedSeconds) && parsedSeconds > 0) {
        return Math.min(this.maxRetryDelayMs, Math.round(parsedSeconds * 1000));
      }
    }
    return Math.min(this.maxRetryDelayMs, this.initialRetryDelayMs * 2 ** attempt);
  }

  private async fetchSinglePairRawWithRetry(
    pair: RoutePair,
    dateOfJourney: string,
    seatClass: SeatClass,
    headers: Record<string, string>,
    scanSignal: AbortSignal,
    onRateLimitHit?: (retryAfterHeader: string | null) => void,
  ): Promise<RawPairFetchResult> {
    const url = buildSearchTripsUrl({
      origin: pair.origin,
      destination: pair.destination,
      dateOfJourney,
      seatClass,
    });

    let lastErrorMessage = 'Request failed';

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      if (scanSignal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const attemptController = new AbortController();
      let timedOut = false;
      const onParentAbort = () => attemptController.abort();
      scanSignal.addEventListener('abort', onParentAbort, { once: true });

      const timeoutId = setTimeout(() => {
        timedOut = true;
        attemptController.abort();
      }, this.requestTimeoutMs);

      try {
        const response = await this.fetchFn(url, {
          method: 'GET',
          headers,
          signal: attemptController.signal,
          credentials: 'omit',
          cache: 'no-store',
        });

        if (response.status === 401 || response.status === 403) {
          throw new AuthExpiredHttpError(response.status);
        }

        if (isRetryableStatus(response.status)) {
          lastErrorMessage = `HTTP ${response.status}`;
          if (response.status === 429) {
            onRateLimitHit?.(response.headers?.get?.('Retry-After') ?? null);
          }
          if (attempt < this.maxRetries) {
            const delayMs = this.computeRetryDelayMs(
              attempt,
              response.headers?.get?.('Retry-After') ?? null,
            );
            await abortableDelay(delayMs, scanSignal);
            continue;
          }
          return {
            trips: [],
            fetchedAt: this.nowFn(),
            fromCache: false,
            error: lastErrorMessage,
          };
        }

        if (!response.ok) {
          return {
            trips: [],
            fetchedAt: this.nowFn(),
            fromCache: false,
            error: `HTTP ${response.status}`,
          };
        }

        const payload: unknown = await response.json();
        const fetchedAt = this.nowFn();
        const trips = parseAllTrainsFromShohozPayload(payload);

        this.writeCachedTrips(
          dateOfJourney,
          pair.key,
          seatClass,
          trips,
          payloadHasNestedSeatTypes(payload),
          fetchedAt,
        );

        return {
          trips,
          fetchedAt,
          fromCache: false,
        };
      } catch (err) {
        if (err instanceof AuthExpiredHttpError || err instanceof RateLimitExceededError) {
          throw err;
        }
        if (scanSignal.aborted && !timedOut) {
          throw new DOMException('Aborted', 'AbortError');
        }

        lastErrorMessage = timedOut
          ? 'Request timed out'
          : err instanceof SyntaxError
            ? 'Malformed JSON response'
            : err instanceof Error
              ? err.message
              : 'Network error';

        // Malformed JSON is deterministic for a 200 payload; only retry timeouts/network failures
        const shouldRetry = !(err instanceof SyntaxError) && attempt < this.maxRetries;
        if (shouldRetry) {
          const delayMs = this.computeRetryDelayMs(attempt, null);
          await abortableDelay(delayMs, scanSignal);
          continue;
        }

        return {
          trips: [],
          fetchedAt: this.nowFn(),
          fromCache: false,
          error: lastErrorMessage,
        };
      } finally {
        clearTimeout(timeoutId);
        scanSignal.removeEventListener('abort', onParentAbort);
      }
    }

    /* v8 ignore next 7 -- defensive fallback unreachable because loop returns on final attempt */
    return {
      trips: [],
      fetchedAt: this.nowFn(),
      fromCache: false,
      error: lastErrorMessage,
    };
  }

  public async fetchDirectTrips(request: DirectTripsRequest): Promise<DirectTripsOutcome> {
    if (!isValidIsoDate(request.dateOfJourney)) {
      throw new Error(`Invalid journey date: "${request.dateOfJourney}"`);
    }

    const headers = buildAuthHeaders(request.session);
    const pair: RoutePair = {
      key: makePairKey(request.origin, request.destination),
      origin: request.origin.trim(),
      destination: request.destination.trim(),
      originIndex: 0,
      destinationIndex: 1,
    };

    if (!request.bypassCache) {
      const cached = this.readCachedTrips(request.dateOfJourney, pair.key, request.seatClass);
      if (cached) {
        return {
          status: 'completed',
          trips: cached.trips,
          fromCache: true,
        };
      }
    }

    this.cancelActiveScan();
    const internalController = new AbortController();
    this.activeController = internalController;

    const onExternalAbort = () => internalController.abort();
    if (request.signal) {
      if (request.signal.aborted) {
        internalController.abort();
      } else {
        request.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    let rateLimitHits = 0;
    const handleRateLimitHit = (retryAfterHeader: string | null) => {
      rateLimitHits += 1;
      if (rateLimitHits >= API_QUEUE_CONFIG.rateLimitMaxHits) {
        throw new RateLimitExceededError(computeRateLimitCooldownSeconds(retryAfterHeader));
      }
    };

    try {
      const raw = await this.fetchSinglePairRawWithRetry(
        pair,
        request.dateOfJourney,
        request.seatClass,
        headers,
        internalController.signal,
        handleRateLimitHit,
      );

      if (raw.error) {
        return {
          status: 'completed',
          trips: [],
          fromCache: false,
          error: raw.error,
        };
      }

      return {
        status: 'completed',
        trips: raw.trips,
        fromCache: false,
      };
    } catch (err) {
      if (err instanceof AuthExpiredHttpError) {
        internalController.abort();
        request.onAuthExpired?.(err.httpStatus);
        return {
          status: 'auth_expired',
          httpStatus: err.httpStatus,
          trips: [],
          fromCache: false,
        };
      }

      if (err instanceof RateLimitExceededError) {
        internalController.abort();
        request.onRateLimit?.(err.cooldownSeconds);
        return {
          status: 'rate_limited',
          cooldownSeconds: err.cooldownSeconds,
          trips: [],
          fromCache: false,
        };
      }

      if (internalController.signal.aborted) {
        return {
          status: 'cancelled',
          trips: [],
          fromCache: false,
        };
      }

      throw err;
    } finally {
      if (request.signal) {
        request.signal.removeEventListener('abort', onExternalAbort);
      }
      if (this.activeController === internalController) {
        this.activeController = null;
      }
    }
  }

  public async scanMatrix(request: ScanMatrixRequest): Promise<ScanMatrixOutcome> {
    const multiOutcome = await this.scanMultipleTrains({
      dateOfJourney: request.dateOfJourney,
      seatClass: request.seatClass,
      trains: [{ trainNumber: request.trainNumber, pairs: request.pairs }],
      session: request.session,
      ...(request.signal ? { signal: request.signal } : {}),
      ...(request.bypassCache !== undefined ? { bypassCache: request.bypassCache } : {}),
      onCellUpdate: (result, _trainNumber, pair) => {
        request.onCellUpdate?.(result, pair);
      },
      ...(request.onProgress ? { onProgress: request.onProgress } : {}),
      ...(request.onAuthExpired ? { onAuthExpired: request.onAuthExpired } : {}),
      ...(request.onRateLimit ? { onRateLimit: request.onRateLimit } : {}),
    });

    const results =
      multiOutcome.resultsByTrain.get(request.trainNumber.trim()) ??
      new Map<string, RouteCellResult>();

    return {
      status: multiOutcome.status,
      ...(multiOutcome.httpStatus ? { httpStatus: multiOutcome.httpStatus } : {}),
      ...(multiOutcome.cooldownSeconds !== undefined
        ? { cooldownSeconds: multiOutcome.cooldownSeconds }
        : {}),
      completed: multiOutcome.completed,
      total: multiOutcome.total,
      cachedHits: multiOutcome.cachedHits,
      results,
    };
  }

  public async scanMultipleTrains(
    request: ScanMultiMatrixRequest,
  ): Promise<ScanMultiMatrixOutcome> {
    if (!isValidIsoDate(request.dateOfJourney)) {
      throw new Error(`Invalid journey date: "${request.dateOfJourney}"`);
    }

    const headers = buildAuthHeaders(request.session);

    // Abort any prior in-flight scan before starting a new one
    this.cancelActiveScan();
    const internalController = new AbortController();
    this.activeController = internalController;

    const onExternalAbort = () => internalController.abort();
    if (request.signal) {
      if (request.signal.aborted) {
        internalController.abort();
      } else {
        request.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    const resultsByTrain = new Map<string, Map<string, RouteCellResult>>();
    const uniquePairs = new Map<string, { pair: RoutePair; trainRefs: Array<{ trainNumber: string; pair: RoutePair }> }>();

    for (const target of request.trains) {
      const cleanNumber = target.trainNumber.trim();
      if (!resultsByTrain.has(cleanNumber)) {
        resultsByTrain.set(cleanNumber, new Map());
      }
      for (const pair of target.pairs) {
        const existing = uniquePairs.get(pair.key);
        if (existing) {
          existing.trainRefs.push({ trainNumber: cleanNumber, pair });
        } else {
          uniquePairs.set(pair.key, {
            pair,
            trainRefs: [{ trainNumber: cleanNumber, pair }],
          });
        }
      }
    }

    const entries = [...uniquePairs.values()];
    const total = entries.length;
    let completed = 0;
    let cachedHits = 0;
    let rateLimitHits = 0;

    const handleRateLimitHit = (retryAfterHeader: string | null) => {
      rateLimitHits += 1;
      if (rateLimitHits >= API_QUEUE_CONFIG.rateLimitMaxHits) {
        throw new RateLimitExceededError(computeRateLimitCooldownSeconds(retryAfterHeader));
      }
    };

    const reportProgress = () => {
      const percentage = total === 0 ? 100 : Math.round((completed / total) * 100);
      request.onProgress?.({
        completed,
        total,
        percentage,
        cachedHits,
      });
    };

    const emitRawForRefs = (
      trainRefs: ReadonlyArray<{ trainNumber: string; pair: RoutePair }>,
      raw: RawPairFetchResult,
    ) => {
      for (const ref of trainRefs) {
        const cell = buildCellFromTrips(ref.pair, ref.trainNumber, request.dateOfJourney, raw);
        resultsByTrain.get(ref.trainNumber)?.set(ref.pair.key, cell);
        request.onCellUpdate?.(cell, ref.trainNumber, ref.pair);
      }
    };

    try {
      if (total === 0) {
        reportProgress();
        return {
          status: internalController.signal.aborted ? 'cancelled' : 'completed',
          completed: 0,
          total: 0,
          cachedHits: 0,
          resultsByTrain,
        };
      }

      const pendingNetworkEntries: typeof entries = [];

      // Phase 1: Resolve valid 60-second shared cache hits immediately with zero latency
      if (!request.bypassCache) {
        for (const entry of entries) {
          if (internalController.signal.aborted) {
            return {
              status: 'cancelled',
              completed,
              total,
              cachedHits,
              resultsByTrain,
            };
          }

          const cached = this.readCachedTrips(
            request.dateOfJourney,
            entry.pair.key,
            request.seatClass,
          );
          if (cached) {
            emitRawForRefs(entry.trainRefs, cached);
            completed += 1;
            cachedHits += 1;
            reportProgress();
          } else {
            pendingNetworkEntries.push(entry);
          }
        }
      } else {
        pendingNetworkEntries.push(...entries);
      }

      // Phase 2: Execute paced network requests once per unique (origin, destination) pair
      for (let offset = 0; offset < pendingNetworkEntries.length; offset += this.batchSize) {
        if (internalController.signal.aborted) {
          return {
            status: 'cancelled',
            completed,
            total,
            cachedHits,
            resultsByTrain,
          };
        }

        const batch = pendingNetworkEntries.slice(offset, offset + this.batchSize);

        try {
          await Promise.all(
            batch.map(async (entry) => {
              const raw = await this.fetchSinglePairRawWithRetry(
                entry.pair,
                request.dateOfJourney,
                request.seatClass,
                headers,
                internalController.signal,
                handleRateLimitHit,
              );
              emitRawForRefs(entry.trainRefs, raw);
              completed += 1;
              reportProgress();
            }),
          );
        } catch (err) {
          if (err instanceof AuthExpiredHttpError) {
            internalController.abort();
            request.onAuthExpired?.(err.httpStatus);
            return {
              status: 'auth_expired',
              httpStatus: err.httpStatus,
              completed,
              total,
              cachedHits,
              resultsByTrain,
            };
          }

          if (err instanceof RateLimitExceededError) {
            internalController.abort();
            request.onRateLimit?.(err.cooldownSeconds);
            return {
              status: 'rate_limited',
              cooldownSeconds: err.cooldownSeconds,
              completed,
              total,
              cachedHits,
              resultsByTrain,
            };
          }

          if (internalController.signal.aborted) {
            return {
              status: 'cancelled',
              completed,
              total,
              cachedHits,
              resultsByTrain,
            };
          }

          throw err;
        }

        const hasMoreBatches = offset + this.batchSize < pendingNetworkEntries.length;
        if (hasMoreBatches && this.batchDelayMs > 0) {
          try {
            await abortableDelay(this.batchDelayMs, internalController.signal);
          } catch {
            return {
              status: 'cancelled',
              completed,
              total,
              cachedHits,
              resultsByTrain,
            };
          }
        }
      }

      return {
        status: internalController.signal.aborted ? 'cancelled' : 'completed',
        completed,
        total,
        cachedHits,
        resultsByTrain,
      };
    } finally {
      if (request.signal) {
        request.signal.removeEventListener('abort', onExternalAbort);
      }
      if (this.activeController === internalController) {
        this.activeController = null;
      }
    }
  }

  public async checkNextDaysDirect(
    request: CheckNextDaysRequest,
  ): Promise<CheckNextDaysOutcome> {
    const validDates = request.dates.filter((d) => isValidIsoDate(d));
    const headers = buildAuthHeaders(request.session);
    const pair: RoutePair = {
      key: makePairKey(request.origin, request.destination),
      origin: request.origin.trim(),
      destination: request.destination.trim(),
      originIndex: 0,
      destinationIndex: 1,
    };

    this.cancelActiveScan();
    const internalController = new AbortController();
    this.activeController = internalController;

    const onExternalAbort = () => internalController.abort();
    if (request.signal) {
      if (request.signal.aborted) {
        internalController.abort();
      } else {
        request.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    const total = validDates.length;
    const results = new Map<string, DayDirectResult>();
    let completed = 0;
    let cachedHits = 0;
    let rateLimitHits = 0;

    const handleRateLimitHit = (retryAfterHeader: string | null) => {
      rateLimitHits += 1;
      if (rateLimitHits >= API_QUEUE_CONFIG.rateLimitMaxHits) {
        throw new RateLimitExceededError(computeRateLimitCooldownSeconds(retryAfterHeader));
      }
    };

    const reportProgress = () => {
      const percentage = total === 0 ? 100 : Math.round((completed / total) * 100);
      request.onProgress?.({ completed, total, percentage, cachedHits });
    };

    try {
      const pendingDates: string[] = [];

      for (const dateIso of validDates) {
        if (internalController.signal.aborted) {
          return { status: 'cancelled', completed, total, cachedHits, results };
        }

        if (request.skipDates?.has(dateIso)) {
          const offRes: DayDirectResult = {
            dateOfJourney: dateIso,
            status: 'off_day',
            trips: [],
            fetchedAt: this.nowFn(),
            fromCache: false,
          };
          results.set(dateIso, offRes);
          completed += 1;
          request.onDayUpdate?.(offRes);
          reportProgress();
          continue;
        }

        if (!request.bypassCache) {
          const cached = this.readCachedTrips(dateIso, pair.key, request.seatClass);
          if (cached) {
            const okRes: DayDirectResult = {
              dateOfJourney: dateIso,
              status: 'ok',
              trips: cached.trips,
              fetchedAt: cached.fetchedAt,
              fromCache: true,
            };
            results.set(dateIso, okRes);
            completed += 1;
            cachedHits += 1;
            request.onDayUpdate?.(okRes);
            reportProgress();
            continue;
          }
        }

        pendingDates.push(dateIso);
      }

      for (let i = 0; i < pendingDates.length; i += 1) {
        if (internalController.signal.aborted) {
          return { status: 'cancelled', completed, total, cachedHits, results };
        }

        const dateIso = pendingDates[i]!;
        try {
          const raw = await this.fetchSinglePairRawWithRetry(
            pair,
            dateIso,
            request.seatClass,
            headers,
            internalController.signal,
            handleRateLimitHit,
          );
          const dayRes: DayDirectResult = raw.error
            ? {
                dateOfJourney: dateIso,
                status: 'error',
                trips: [],
                fetchedAt: raw.fetchedAt,
                fromCache: false,
                error: raw.error,
              }
            : {
                dateOfJourney: dateIso,
                status: 'ok',
                trips: raw.trips,
                fetchedAt: raw.fetchedAt,
                fromCache: false,
              };
          results.set(dateIso, dayRes);
          completed += 1;
          request.onDayUpdate?.(dayRes);
          reportProgress();
        } catch (err) {
          if (err instanceof AuthExpiredHttpError) {
            internalController.abort();
            request.onAuthExpired?.(err.httpStatus);
            return {
              status: 'auth_expired',
              httpStatus: err.httpStatus,
              completed,
              total,
              cachedHits,
              results,
            };
          }
          if (err instanceof RateLimitExceededError) {
            internalController.abort();
            request.onRateLimit?.(err.cooldownSeconds);
            return {
              status: 'rate_limited',
              cooldownSeconds: err.cooldownSeconds,
              completed,
              total,
              cachedHits,
              results,
            };
          }
          if (internalController.signal.aborted) {
            return { status: 'cancelled', completed, total, cachedHits, results };
          }
          throw err;
        }

        if (i + 1 < pendingDates.length && this.batchDelayMs > 0) {
          try {
            await abortableDelay(this.batchDelayMs, internalController.signal);
          } catch {
            return { status: 'cancelled', completed, total, cachedHits, results };
          }
        }
      }

      return {
        status: internalController.signal.aborted ? 'cancelled' : 'completed',
        completed,
        total,
        cachedHits,
        results,
      };
    } finally {
      if (request.signal) {
        request.signal.removeEventListener('abort', onExternalAbort);
      }
      if (this.activeController === internalController) {
        this.activeController = null;
      }
    }
  }
}
