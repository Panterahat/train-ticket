import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_QUEUE_CONFIG, UI_STORAGE_KEYS } from '../src/config/apiConfig';
import { mountDashboard } from '../src/dashboard';
import type { RailSession, SessionStatusResponse, TrainDefinition } from '../src/types/rail';
import { type CacheStorageAdapter, MatrixApiQueue } from '../src/utils/apiQueue';
import { generateForwardRoutePairs } from '../src/utils/matrixEngine';

const SAMPLE_TRAIN: TrainDefinition = {
  id: 'subarna-701',
  number: '701',
  name: 'Subarna Express',
  origin: 'Dhaka',
  destination: 'Chattogram',
  classes: ['S_CHAIR', 'SNIGDHA'],
  stations: ['Dhaka', 'Feni', 'Chattogram'], // 3 pairs
};

function makeMemoryStorage(): CacheStorageAdapter & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      data.set(k, v);
    },
    removeItem: (k) => {
      data.delete(k);
    },
  };
}

function makeShohozResponse(seats = 18, fare = 405): Response {
  return new Response(
    JSON.stringify({
      data: {
        trains: [
          {
            trip_number: 'SUBARNA EXPRESS (701)',
            seat_types: [
              {
                type: 'S_CHAIR',
                fare: String(fare),
                vat_amount: 0,
                seat_counts: { online: seats, offline: 0 },
              },
            ],
          },
        ],
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('Persistent 15-Minute Cache', () => {
  it('persists scanned pairs across new MatrixApiQueue instances and clears cleanly', async () => {
    const storage = makeMemoryStorage();
    let now = 1_700_000_000_000;
    const fetch1 = vi.fn<typeof fetch>().mockImplementation(async () => makeShohozResponse(24));

    const queue1 = new MatrixApiQueue({
      fetchFn: fetch1,
      nowFn: () => now,
      batchDelayMs: 0,
      cacheTtlMs: API_QUEUE_CONFIG.persistentCacheTtlMs,
      persistStorage: storage,
    });

    const pairs = generateForwardRoutePairs(SAMPLE_TRAIN.stations);
    const first = await queue1.scanMatrix({
      trainNumber: '701',
      dateOfJourney: '2026-12-31',
      seatClass: 'S_CHAIR',
      pairs,
      session: { token: 't', deviceKey: 'k', deviceId: 'd', expiresAt: null },
    });

    expect(first.completed).toBe(3);
    expect(fetch1).toHaveBeenCalledTimes(3);
    expect(storage.data.has(UI_STORAGE_KEYS.pairCache)).toBe(true);

    // Simulate returning 10 minutes later in a brand-new queue instance
    now += 10 * 60_000;
    const fetch2 = vi.fn<typeof fetch>();
    const queue2 = new MatrixApiQueue({
      fetchFn: fetch2,
      nowFn: () => now,
      batchDelayMs: 0,
      cacheTtlMs: API_QUEUE_CONFIG.persistentCacheTtlMs,
      persistStorage: storage,
    });

    expect(queue2.getCacheSize()).toBe(3);
    const second = await queue2.scanMatrix({
      trainNumber: '701',
      dateOfJourney: '2026-12-31',
      seatClass: 'S_CHAIR',
      pairs,
      session: { token: 't', deviceKey: 'k', deviceId: 'd', expiresAt: null },
    });

    expect(second.cachedHits).toBe(3);
    expect(fetch2).not.toHaveBeenCalled();

    // Clear wipes both memory and persisted storage
    queue2.clearCache();
    expect(queue2.getCacheSize()).toBe(0);
    expect(storage.data.has(UI_STORAGE_KEYS.pairCache)).toBe(false);

    // Simulate expiry after 16 minutes
    await queue1.scanMatrix({
      trainNumber: '701',
      dateOfJourney: '2026-12-31',
      seatClass: 'S_CHAIR',
      pairs,
      session: { token: 't', deviceKey: 'k', deviceId: 'd', expiresAt: null },
      bypassCache: true,
    });
    now += 16 * 60_000;
    const queue3 = new MatrixApiQueue({
      nowFn: () => now,
      cacheTtlMs: API_QUEUE_CONFIG.persistentCacheTtlMs,
      persistStorage: storage,
    });
    expect(queue3.getCacheSize()).toBe(0);
  });
});

describe('Session Expiry Countdown & 10-Day Direct Availability Strip', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.textContent = '';
  });

  it('shows live session expiry countdown and warning state on the top status badge', async () => {
    const root = document.createElement('div');
    root.id = 'dashboard-root';
    document.body.appendChild(root);

    const session14m: RailSession = {
      token: 'jwt-14m',
      deviceKey: 'dk',
      deviceId: 'di',
      expiresAt: Date.now() + 14 * 60_000,
    };

    await mountDashboard(root, {
      trains: [SAMPLE_TRAIN],
      apiQueue: new MatrixApiQueue({ batchDelayMs: 0 }),
      requestSession: async (): Promise<SessionStatusResponse> => ({
        connected: true,
        session: session14m,
        reason: 'OK',
      }),
      loadLiveRoute: async () => null,
    });

    const badge = root.querySelector('#dashboard-status-badge')!;
    expect(badge.textContent).toMatch(/Connected • \d+m left/);
    expect(badge.className).toBe('rm-pill-connected');

    // Warning state under 5m left
    document.body.textContent = '';
    const rootWarn = document.createElement('div');
    rootWarn.id = 'dashboard-root';
    document.body.appendChild(rootWarn);

    await mountDashboard(rootWarn, {
      trains: [SAMPLE_TRAIN],
      apiQueue: new MatrixApiQueue({ batchDelayMs: 0 }),
      requestSession: async (): Promise<SessionStatusResponse> => ({
        connected: true,
        session: { ...session14m, expiresAt: Date.now() + 3 * 60_000 },
        reason: 'OK',
      }),
      loadLiveRoute: async () => null,
    });

    const warnBadge = rootWarn.querySelector('#dashboard-status-badge')!;
    expect(warnBadge.className).toBe('rm-pill-disconnected');
    expect(warnBadge.textContent).toMatch(/Connected • \d+m left/);
  });

  it('checks next 10 days, skips off-days, renders strip, and switches date on click', async () => {
    const root = document.createElement('div');
    root.id = 'dashboard-root';
    document.body.appendChild(root);

    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => makeShohozResponse(15));
    const queue = new MatrixApiQueue({
      fetchFn,
      batchDelayMs: 0,
      cacheTtlMs: API_QUEUE_CONFIG.persistentCacheTtlMs,
    });

    // Skip 2 dates directly via unit call first
    const outcome = await queue.checkNextDaysDirect({
      origin: 'Dhaka',
      destination: 'Chattogram',
      dates: ['2026-12-30', '2026-12-31', '2027-01-01'],
      seatClass: 'S_CHAIR',
      session: { token: 't', deviceKey: 'k', deviceId: 'd', expiresAt: null },
      skipDates: new Set(['2026-12-31']),
    });
    expect(outcome.status).toBe('completed');
    expect(outcome.results.get('2026-12-31')?.status).toBe('off_day');
    expect(fetchFn).toHaveBeenCalledTimes(2); // Off-day skipped!

    // Now test the UI button end-to-end
    fetchFn.mockClear();
    await mountDashboard(root, {
      trains: [SAMPLE_TRAIN],
      apiQueue: queue,
      requestSession: async () => ({
        connected: true,
        session: { token: 't', deviceKey: 'k', deviceId: 'd', expiresAt: null },
        reason: 'OK',
      }),
      loadLiveRoute: async () => null,
    });

    root.querySelector<HTMLButtonElement>('#dashboard-check-10days-btn')!.click();
    await new Promise((r) => setTimeout(r, 80));

    const strip = root.querySelector('#ten-day-strip-panel');
    expect(strip).not.toBeNull();
    const dayBtns = strip!.querySelectorAll<HTMLButtonElement>('button[data-date]');
    expect(dayBtns).toHaveLength(10);
    expect(dayBtns[0]!.textContent).toContain('15 seats');

    // Clicking the 3rd day selects it
    const targetDate = dayBtns[2]!.dataset.date!;
    dayBtns[2]!.click();
    expect(root.querySelector('#ten-day-strip-panel button[aria-pressed="true"]')?.getAttribute('data-date')).toBe(
      targetDate,
    );
  });
});
