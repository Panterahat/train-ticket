import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mountDashboard } from '../src/dashboard';
import type { RailSession, SessionStatusResponse, TrainDefinition } from '../src/types/rail';
import { MatrixApiQueue } from '../src/utils/apiQueue';
import { generateForwardRoutePairs, parseAllTrainsFromShohozPayload } from '../src/utils/matrixEngine';
import {
  findTrainsBetweenStations,
  getAllUniqueStations,
  sliceStationsBetween,
} from '../src/utils/trainCatalog';

const VALID_SESSION: RailSession = {
  token: 'jwt-valid-token',
  deviceKey: 'dev-key-001',
  deviceId: 'dev-id-001',
  expiresAt: null,
};

const CONNECTED_STATUS: SessionStatusResponse = {
  connected: true,
  session: VALID_SESSION,
  reason: 'OK',
};

// Two overlapping trains sharing Dhaka -> Feni -> Chattogram
const SAMPLE_ROUTE_TRAINS: readonly TrainDefinition[] = [
  {
    id: 'subarna-701',
    number: '701',
    name: 'Subarna Express',
    origin: 'Dhaka',
    destination: 'Chattogram',
    classes: ['S_CHAIR', 'SNIGDHA'],
    stations: ['Dhaka', 'Biman_Bandar', 'Feni', 'Chattogram'],
  },
  {
    id: 'turna-742',
    number: '742',
    name: 'Turna Express',
    origin: 'Dhaka',
    destination: 'Chattogram',
    classes: ['S_CHAIR', 'SNIGDHA'],
    stations: ['Dhaka', 'Feni', 'Chattogram'], // All 3 pairs overlap with Subarna!
  },
  {
    id: 'return-702',
    number: '702',
    name: 'Subarna Return',
    origin: 'Chattogram',
    destination: 'Dhaka',
    classes: ['S_CHAIR', 'SNIGDHA'],
    stations: ['Chattogram', 'Feni', 'Dhaka'], // Reverse direction, must NOT match Dhaka -> Chattogram
  },
];

function makeMultiTrainResponse(seats701 = 25, seats742 = 6): Response {
  return new Response(
    JSON.stringify({
      data: {
        trains: [
          {
            trip_number: 'SUBARNA EXPRESS (701)',
            departure_date_time: '07:00 AM',
            arrival_date_time: '12:15 PM',
            travel_time: '5h 15m',
            seat_types: [
              {
                type: 'S_CHAIR',
                fare: '405',
                vat_amount: 0,
                seat_counts: { online: seats701, offline: 0 },
              },
              {
                type: 'SNIGDHA',
                fare: '777',
                vat_amount: 0,
                seat_counts: { online: 12, offline: 0 },
              },
            ],
          },
          {
            trip_number: 'TURNA EXPRESS (742)',
            departure_date_time: '11:15 PM',
            arrival_date_time: '05:10 AM',
            travel_time: '5h 55m',
            seat_types: [
              {
                type: 'S_CHAIR',
                fare: '405',
                vat_amount: 0,
                seat_counts: { online: seats742, offline: 0 },
              },
            ],
          },
        ],
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('By Route Mode: Multi-Train Parsing & Catalog Matching', () => {
  it('parses multiple trains (nested + flat schemas) with timings from one Shohoz payload', () => {
    const parsed = parseAllTrainsFromShohozPayload({
      data: {
        trains: [
          {
            trip_number: 'SUBARNA EXPRESS (701)',
            departure_date_time: '07:00 AM',
            arrival_date_time: '12:15 PM',
            travel_time: '5h 15m',
            seat_types: [
              {
                type: 'S_CHAIR',
                fare: '400',
                vat_amount: 5,
                seat_counts: { online: 18, offline: 2 },
              },
            ],
          },
          {
            train_model: '742',
            train_name: 'Turna Express',
            seat_class: 'SNIGDHA',
            total_seat_available: 4,
            fare: 700,
            vat_amount: 77,
          },
          {
            train_model: '742',
            train_name: 'Turna Express',
            seat_class: 'S_CHAIR',
            total_seat_available: 0,
            fare: 405,
            vat_amount: 0,
          },
        ],
      },
    });

    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      trainNumber: '701',
      trainName: 'SUBARNA EXPRESS',
      departureDateTime: '07:00 AM',
      arrivalDateTime: '12:15 PM',
      travelTime: '5h 15m',
      byClass: {
        S_CHAIR: { seats: 20, onlineSeats: 18, offlineSeats: 2, fare: 405, vatAmount: 5 },
      },
    });
    expect(parsed[1]?.byClass.SNIGDHA?.seats).toBe(4);
    expect(parsed[1]?.byClass.SNIGDHA?.fare).toBe(777);
    expect(parsed[1]?.byClass.S_CHAIR?.seats).toBe(0);
  });

  it('finds only forward-matching trains and slices stations between origin and destination', () => {
    expect(getAllUniqueStations(SAMPLE_ROUTE_TRAINS)).toEqual([
      'Biman_Bandar',
      'Chattogram',
      'Dhaka',
      'Feni',
    ]);

    const matches = findTrainsBetweenStations('dhaka', 'chattogram', SAMPLE_ROUTE_TRAINS);
    expect(matches.map((t) => t.number)).toEqual(['701', '742']);

    expect(sliceStationsBetween(SAMPLE_ROUTE_TRAINS[0]!.stations, 'Biman_Bandar', 'Feni')).toEqual([
      'Biman_Bandar',
      'Feni',
    ]);
    expect(sliceStationsBetween(SAMPLE_ROUTE_TRAINS[0]!.stations, 'Feni', 'Dhaka')).toEqual([]);
    expect(sliceStationsBetween(SAMPLE_ROUTE_TRAINS[0]!.stations, 'Dhaka', 'Dhaka')).toEqual([]);
  });
});

describe('By Route Mode: Shared Pair Cache & Multi-Train Queue', () => {
  it('shares cached pair responses across different trains and deduplicates scanMultipleTrains', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => makeMultiTrainResponse());
    const queue = new MatrixApiQueue({
      fetchFn,
      batchSize: 1,
      batchDelayMs: 0,
      cacheTtlMs: 60_000,
    });

    const pairs701 = generateForwardRoutePairs(SAMPLE_ROUTE_TRAINS[0]!.stations); // 6 pairs
    const pairs742 = generateForwardRoutePairs(SAMPLE_ROUTE_TRAINS[1]!.stations); // 3 overlapping pairs

    // Step 1: 1 single direct call populates the shared cache for both trains
    const direct = await queue.fetchDirectTrips({
      origin: 'Dhaka',
      destination: 'Chattogram',
      dateOfJourney: '2026-12-25',
      seatClass: 'S_CHAIR',
      session: VALID_SESSION,
    });
    expect(direct.status).toBe('completed');
    expect(direct.fromCache).toBe(false);
    expect(direct.trips).toHaveLength(2);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Repeating direct call hits shared cache immediately
    const directCached = await queue.fetchDirectTrips({
      origin: 'Dhaka',
      destination: 'Chattogram',
      dateOfJourney: '2026-12-25',
      seatClass: 'S_CHAIR',
      session: VALID_SESSION,
    });
    expect(directCached.fromCache).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Estimate shows 6 unique pairs total, 5 uncached (Dhaka__Chattogram already cached!)
    const estimate = queue.countUncachedUniquePairs('2026-12-25', 'S_CHAIR', [pairs701, pairs742]);
    expect(estimate.totalUnique).toBe(6);
    expect(estimate.uncachedUnique).toBe(5);

    // Step 2: Scan both trains — should fetch only the 5 remaining unique pairs
    const updatesByTrain = new Map<string, number>();
    const multiOutcome = await queue.scanMultipleTrains({
      dateOfJourney: '2026-12-25',
      seatClass: 'S_CHAIR',
      trains: [
        { trainNumber: '701', pairs: pairs701 },
        { trainNumber: '742', pairs: pairs742 },
      ],
      session: VALID_SESSION,
      onCellUpdate: (_result, trainNumber) => {
        updatesByTrain.set(trainNumber, (updatesByTrain.get(trainNumber) ?? 0) + 1);
      },
    });

    expect(multiOutcome.status).toBe('completed');
    expect(multiOutcome.total).toBe(6);
    expect(multiOutcome.cachedHits).toBe(1);
    expect(fetchFn).toHaveBeenCalledTimes(6); // 1 direct + 5 remaining = 6 total (NOT 9!)
    expect(updatesByTrain.get('701')).toBe(6);
    expect(updatesByTrain.get('742')).toBe(3);
    expect(multiOutcome.resultsByTrain.get('701')?.get('Dhaka__Feni')?.byClass.S_CHAIR?.seats).toBe(
      25,
    );
    expect(multiOutcome.resultsByTrain.get('742')?.get('Dhaka__Feni')?.byClass.S_CHAIR?.seats).toBe(
      6,
    );
  });
});

describe('Dashboard UI: By Route (From -> To) End-to-End Flow', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.textContent = '';
  });

  it('switches to By Route mode, fetches direct trips in 1 call, expands matrices, and scans all trains with deduplicated pairs', async () => {
    const root = document.createElement('div');
    root.id = 'dashboard-root';
    document.body.appendChild(root);

    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => makeMultiTrainResponse());
    const queue = new MatrixApiQueue({
      fetchFn,
      batchSize: 1,
      batchDelayMs: 0,
      cacheTtlMs: 60_000,
    });

    await mountDashboard(root, {
      trains: SAMPLE_ROUTE_TRAINS,
      apiQueue: queue,
      requestSession: async () => CONNECTED_STATUS,
      loadLiveRoute: async () => null,
    });

    // Switch to By Route mode
    root.querySelector<HTMLButtonElement>('#dashboard-mode-route')!.click();
    expect(root.querySelector('#route-results-panel')).not.toBeNull();
    expect(root.querySelectorAll('article[data-train-number]')).toHaveLength(2);
    expect(root.querySelector('#route-estimate-text')?.textContent).toContain(
      '6 unique station pairs across 2 trains',
    );

    // 1 single live direct call
    root.querySelector<HTMLButtonElement>('#route-find-trains-btn')!.click();
    await new Promise((r) => setTimeout(r, 40));

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const badge701 = root.querySelector(
      'article[data-train-number="701"] [data-role="direct-badge"]',
    );
    const badge742 = root.querySelector(
      'article[data-train-number="742"] [data-role="direct-badge"]',
    );
    expect(badge701?.textContent).toContain('25 seats');
    expect(badge742?.textContent).toContain('6 seats');

    // Expand Train 701 matrix
    root
      .querySelector<HTMLButtonElement>(
        'article[data-train-number="701"] [data-action="toggle-train"]',
      )!
      .click();
    const matrixBody = root.querySelector(
      'article[data-train-number="701"] [data-role="matrix-body"]',
    );
    expect(matrixBody).not.toBeNull();
    expect(matrixBody?.querySelector('td[data-pair="Dhaka__Chattogram"]')?.textContent).toContain(
      '25 seats',
    );

    // Scan All Trains -> fetches only 5 remaining unique pairs (1 direct was cached!)
    root.querySelector<HTMLButtonElement>('#route-scan-all-btn')!.click();
    await new Promise((r) => setTimeout(r, 60));

    expect(fetchFn).toHaveBeenCalledTimes(6);
    expect(
      root.querySelector('article[data-train-number="701"] [data-role="progress-pill"]')
        ?.textContent,
    ).toContain('6/6 scanned');
    expect(
      root.querySelector('article[data-train-number="742"] [data-role="progress-pill"]')
        ?.textContent,
    ).toContain('3/3 scanned');

    // Clicking Focus switches back to By Train mode with scanned cells preserved
    root
      .querySelector<HTMLButtonElement>(
        'article[data-train-number="742"] [data-action="focus-train"]',
      )!
      .click();
    expect(root.querySelector('#dashboard-train-select')).not.toBeNull();
    expect(
      root.querySelector('#dashboard-matrix-card td[data-pair="Dhaka__Feni"]')?.textContent,
    ).toContain('6 seats');
  });
});
