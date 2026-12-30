export const SEAT_CLASSES = [
  'S_CHAIR',
  'SNIGDHA',
  'F_BERTH',
  'F_SEAT',
  'F_CHAIR',
  'AC_B',
  'AC_S',
  'AC_CHAIR',
  'SHOVAN',
  'SHULOV',
] as const;

export type SeatClass = (typeof SEAT_CLASSES)[number];

export type ThemeMode = 'light' | 'dark';

export type DashboardMode = 'train' | 'route';

export interface RailSession {
  token: string;
  deviceKey: string;
  deviceId: string;
  expiresAt: number | null;
}

export type SessionFailureReason =
  | 'OK'
  | 'MISSING_TOKEN'
  | 'MISSING_DEVICE_HEADERS'
  | 'EXPIRED_TOKEN'
  | 'SCRIPT_ERROR';

export interface SessionStatusResponse {
  connected: boolean;
  session: RailSession | null;
  reason: SessionFailureReason;
}

export interface TrainDefinition {
  id: string;
  number: string;
  name: string;
  origin: string;
  destination: string;
  offDay?: string;
  classes: SeatClass[];
  stations: string[];
}

export interface RoutePair {
  key: string;
  origin: string;
  destination: string;
  originIndex: number;
  destinationIndex: number;
}

export type AvailabilityTier = 'available' | 'low' | 'sold_out' | 'na' | 'loading' | 'error';

export interface ClassAvailability {
  seatClass: SeatClass;
  seats: number;
  onlineSeats: number;
  offlineSeats: number;
  fare: number;
  vatAmount: number;
}

export interface RouteCellResult {
  key: string;
  origin: string;
  destination: string;
  trainNumber: string;
  dateOfJourney: string;
  byClass: Partial<Record<SeatClass, ClassAvailability>>;
  fetchedAt: number;
  fromCache: boolean;
  error?: string;
}

export interface LiveTripSummary {
  trainNumber: string;
  trainName: string;
  departureDateTime?: string;
  arrivalDateTime?: string;
  travelTime?: string;
  byClass: Partial<Record<SeatClass, ClassAvailability>>;
}

export interface SplitTicketLeg {
  origin: string;
  destination: string;
  seats: number;
  fare: number;
}

export interface SplitTicketSuggestion {
  viaStation: string;
  firstLeg: SplitTicketLeg;
  secondLeg: SplitTicketLeg;
  totalFare: number;
  minSeats: number;
}
