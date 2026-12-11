import { getAnalytics, isSupported as isAnalyticsSupported, type Analytics } from 'firebase/analytics';
import { getApp, getApps, initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { get, getDatabase, onValue, ref, remove, set } from 'firebase/database';
import type { OrderHistoryEntry, OrderItem, OrderRecord, OrderStatus, TrackingStageConfig } from '../types';
import { formatTableLabel, normalizeTrackingStages } from './orderTracking';

const env = (import.meta.env || {}) as Record<string, string | undefined>;

export const firebaseConfig = {
  apiKey: env['VITE_FIREBASE_API_KEY'] || 'AIzaSyCc6fyzX-xrcf3q8OkBJa2Qjdc77LHMV8o',
  authDomain: env['VITE_FIREBASE_AUTH_DOMAIN'] || 'joy-s-cafe.firebaseapp.com',
  databaseURL:
    env['VITE_FIREBASE_DATABASE_URL'] || 'https://joy-s-cafe-default-rtdb.firebaseio.com',
  projectId: env['VITE_FIREBASE_PROJECT_ID'] || 'joy-s-cafe',
  storageBucket: env['VITE_FIREBASE_STORAGE_BUCKET'] || 'joy-s-cafe.firebasestorage.app',
  messagingSenderId: env['VITE_FIREBASE_MESSAGING_SENDER_ID'] || '885994172450',
  appId: env['VITE_FIREBASE_APP_ID'] || '1:885994172450:web:4b78c1ce37d30bf5309a7b',
  measurementId: env['VITE_FIREBASE_MEASUREMENT_ID'] || 'G-K90RTQ0888',
};

export const firebaseApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const firebaseAuth = getAuth(firebaseApp);
export const rtdb = getDatabase(firebaseApp, firebaseConfig.databaseURL);
export let firebaseAnalytics: Analytics | null = null;

if (typeof window !== 'undefined') {
  console.log('[Firebase RTDB] Connected databaseURL:', rtdb.app.options.databaseURL);
  void isAnalyticsSupported()
    .then((supported) => {
      if (supported) {
        firebaseAnalytics = getAnalytics(firebaseApp);
      }
    })
    .catch(() => {
      // Ignore analytics initialization errors in restricted/offline browsers
    });
}

const VALID_STATUSES: OrderStatus[] = [
  'Order Received',
  'Preparing your food',
  'Plating your food',
  'Served',
  'Served / Ready',
  'Pending Acceptance',
  'Accepted',
  'Preparing',
  'Ready',
  'Completed',
  'Rejected',
  'Cancelled',
];

function sanitizeRtdbKey(raw: unknown): string {
  return String(raw ?? '').replace(/[.#$/[\]]/g, '_').trim();
}

/**
 * Recursively strip undefined values because Firebase Realtime Database rejects undefined fields.
 */
function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        clean[k] = stripUndefined(v);
      }
    }
    return clean as T;
  }
  return value;
}

function normalizePhone(raw: unknown): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  return digits;
}

function normalizeItems(rawItems: unknown, orderId: number): OrderItem[] {
  const list = Array.isArray(rawItems)
    ? rawItems
    : rawItems && typeof rawItems === 'object'
      ? Object.values(rawItems as Record<string, unknown>)
      : [];

  return list
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((item, idx) => {
      const unitPrice = Number(item['unitPrice'] ?? item['price'] ?? 0) || 0;
      const quantity = Math.max(1, Number(item['quantity'] ?? 1) || 1);
      return {
        id: Number(item['id']) || idx + 1,
        orderId: Number(item['orderId']) || orderId,
        foodItemId: Number(item['foodItemId']) || 0,
        foodName: String(item['foodName'] ?? item['name'] ?? 'Cafe Item'),
        optionLabel: String(item['optionLabel'] ?? ''),
        unitPrice,
        quantity,
        lineTotal: Number(item['lineTotal']) || unitPrice * quantity,
      };
    });
}

function normalizeHistory(
  rawHistory: unknown,
  fallbackStatus: OrderStatus,
  fallbackTimestamp: string,
): OrderHistoryEntry[] {
  const list = Array.isArray(rawHistory)
    ? rawHistory
    : rawHistory && typeof rawHistory === 'object'
      ? Object.values(rawHistory as Record<string, unknown>)
      : [];

  const parsed = list
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry) => {
      const st = String(entry['status'] || fallbackStatus);
      const safeStatus: OrderStatus = VALID_STATUSES.includes(st as OrderStatus)
        ? (st as OrderStatus)
        : fallbackStatus;
      const mapped: OrderHistoryEntry = {
        status: safeStatus,
        changedBy: String(entry['changedBy'] || 'System'),
        timestamp: String(entry['timestamp'] || fallbackTimestamp),
      };
      if (entry['note']) {
        mapped.note = String(entry['note']);
      }
      return mapped;
    });

  if (parsed.length === 0) {
    return [
      {
        status: fallbackStatus,
        changedBy: 'System',
        timestamp: fallbackTimestamp,
      },
    ];
  }
  return parsed;
}

export function normalizeRtdbOrder(raw: unknown, fallbackKey?: string): OrderRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;

  const orderNumber = String(d['orderNumber'] || fallbackKey || '').trim();
  if (!orderNumber) return null;

  const rawCreated = d['createdAt'];
  const createdMs =
    typeof rawCreated === 'number'
      ? rawCreated
      : typeof rawCreated === 'string' && /^\d+$/.test(rawCreated.trim())
        ? Number(rawCreated.trim())
        : rawCreated
          ? new Date(String(rawCreated)).getTime()
          : NaN;
  const createdAt = Number.isFinite(createdMs)
    ? new Date(createdMs).toISOString()
    : new Date().toISOString();

  const rawUpdated = d['updatedAt'];
  const updatedMs =
    typeof rawUpdated === 'number'
      ? rawUpdated
      : rawUpdated
        ? new Date(String(rawUpdated)).getTime()
        : NaN;
  const updatedAt = Number.isFinite(updatedMs) ? new Date(updatedMs).toISOString() : createdAt;

  const rawId = Number(d['id']);
  const derivedNumericId =
    Number.isFinite(rawId) && rawId > 0
      ? rawId
      : Math.abs(
          Array.from(orderNumber).reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0, 7),
        ) || Date.now();

  const rawStatus = String(d['orderStatus'] || 'Order Received');
  const orderStatus: OrderStatus =
    rawStatus === 'Pending'
      ? 'Order Received'
      : VALID_STATUSES.includes(rawStatus as OrderStatus)
        ? (rawStatus as OrderStatus)
        : 'Order Received';

  const rawOrderType = String(d['orderType'] || 'dine_in');
  const orderType: 'dine_in' | 'takeaway' | 'delivery' =
    rawOrderType === 'takeaway' || rawOrderType === 'delivery' ? rawOrderType : 'dine_in';

  const items = normalizeItems(d['items'], derivedNumericId);
  const computedSubtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const subtotal = Number(d['subtotal']) || computedSubtotal;
  const discountAmount = Number(d['discountAmount']) || 0;
  const totalAmount = Number(d['totalAmount']) || Math.max(0, subtotal - discountAmount);
  const resolvedTable = String(d['tableNumber'] || d['table'] || '').trim();

  const record: OrderRecord = {
    id: derivedNumericId,
    orderNumber,
    customerId: d['customerId'] ? Number(d['customerId']) : null,
    customerName: String(d['customerName'] || 'Guest Customer'),
    customerPhone: String(d['customerPhone'] || ''),
    orderType,
    tableNumber: resolvedTable,
    table: formatTableLabel(resolvedTable) || resolvedTable,
    deliveryAddress: String(d['deliveryAddress'] || ''),
    specialInstructions: String(d['specialInstructions'] || ''),
    subtotal,
    discountAmount,
    loyaltyPointsRedeemed: Number(d['loyaltyPointsRedeemed']) || 0,
    totalAmount,
    paymentMethod: 'Pay at Counter',
    paymentStatus: d['paymentStatus'] === 'Paid' ? 'Paid' : 'Unpaid',
    orderStatus,
    loyaltyPointsCredited: Boolean(d['loyaltyPointsCredited']),
    whatsappOptIn: d['whatsappOptIn'] !== false,
    items,
    statusHistory: normalizeHistory(d['statusHistory'], orderStatus, createdAt),
    createdAt,
    updatedAt,
  };

  if (d['rejectionReason']) {
    record.rejectionReason = String(d['rejectionReason']);
  }
  if (d['acceptedAt']) {
    record.acceptedAt = String(d['acceptedAt']);
  }
  if (d['rejectedAt']) {
    record.rejectedAt = String(d['rejectedAt']);
  }
  if (typeof d['delayMinutes'] === 'number' && Number.isFinite(d['delayMinutes'])) {
    record.delayMinutes = d['delayMinutes'];
  }

  return record;
}

export function generateCafeOrderId(): string {
  const randomFourDigits = Math.floor(1000 + Math.random() * 9000);
  return `JC-${randomFourDigits}`;
}

export async function saveOrderToRtdb(order: OrderRecord): Promise<string> {
  const rawOrderId = String(order.orderNumber || '').trim().toUpperCase();
  const formattedOrderId = rawOrderId || generateCafeOrderId();
  const key = sanitizeRtdbKey(formattedOrderId) || generateCafeOrderId();
  const parsedCreatedMs = new Date(order.createdAt).getTime();
  const createdAtTimestamp = Number.isFinite(parsedCreatedMs) ? parsedCreatedMs : Date.now();
  const formattedTable = formatTableLabel(order.tableNumber || order.table);

  const orderData = stripUndefined({
    ...order,
    orderId: key,
    orderNumber: key,
    table: formattedTable || order.tableNumber || '',
    tableNumber: order.tableNumber || '',
    createdAt: createdAtTimestamp,
    updatedAt: order.updatedAt || new Date().toISOString(),
  });
  await set(ref(rtdb, `orders/${key}`), orderData);
  return key;
}

export async function updateOrderInRtdb(order: OrderRecord): Promise<void> {
  await saveOrderToRtdb(order);
}

export async function clearOrdersInRtdb(): Promise<void> {
  await remove(ref(rtdb, 'orders'));
}

export interface RtdbCafeLocation {
  lat: number;
  lng: number;
  radius: number;
  enabled: boolean;
  updatedAt?: string;
}

export interface RtdbCafeConfig {
  gpsEnabled?: boolean;
  trackingStages: TrackingStageConfig;
  geoCheckEnabled: boolean;
  cafeLatitude: number;
  cafeLongitude: number;
  geoRadiusMeters: number;
  location?: RtdbCafeLocation;
  updatedAt: string;
}

export async function saveCafeConfigToRtdb(config: RtdbCafeConfig): Promise<void> {
  const gpsEnabled = Boolean(
    typeof config.gpsEnabled === 'boolean' ? config.gpsEnabled : config.geoCheckEnabled,
  );
  const payload: RtdbCafeConfig = {
    ...config,
    gpsEnabled,
    geoCheckEnabled: gpsEnabled,
    location: {
      lat: config.cafeLatitude,
      lng: config.cafeLongitude,
      radius: config.geoRadiusMeters,
      enabled: gpsEnabled,
      updatedAt: config.updatedAt,
    },
  };
  await set(ref(rtdb, 'settings'), stripUndefined(payload));
}

export async function saveGpsEnabledToRtdb(enabled: boolean): Promise<void> {
  await set(ref(rtdb, 'settings/gpsEnabled'), Boolean(enabled));
}

export async function getGpsEnabledFromRtdb(fallback = false): Promise<boolean> {
  try {
    const snap = await get(ref(rtdb, 'settings/gpsEnabled'));
    if (snap.exists() && typeof snap.val() === 'boolean') {
      return snap.val() as boolean;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function subscribeToRtdbGpsEnabled(
  onGpsEnabled: (enabled: boolean) => void,
): () => void {
  const gpsRef = ref(rtdb, 'settings/gpsEnabled');
  return onValue(
    gpsRef,
    (snapshot) => {
      if (snapshot.exists() && typeof snapshot.val() === 'boolean') {
        onGpsEnabled(snapshot.val() as boolean);
      }
    },
    () => {
      // Ignore transient listener errors
    },
  );
}

export async function saveCafeLocationToRtdb(location: RtdbCafeLocation): Promise<void> {
  await set(
    ref(rtdb, 'settings/location'),
    stripUndefined({
      ...location,
      updatedAt: location.updatedAt || new Date().toISOString(),
    }),
  );
}

export function subscribeToRtdbCafeLocation(
  onLocation: (loc: RtdbCafeLocation) => void,
): () => void {
  const locRef = ref(rtdb, 'settings/location');
  return onValue(
    locRef,
    (snapshot) => {
      if (!snapshot.exists()) return;
      const val = snapshot.val() as Partial<RtdbCafeLocation> | null;
      if (!val || typeof val !== 'object') return;
      const lat = Number(val.lat);
      const lng = Number(val.lng);
      const radius = Number(val.radius);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        onLocation({
          lat,
          lng,
          radius: Number.isFinite(radius) && radius >= 10 ? Math.round(radius) : 80,
          enabled: typeof val.enabled === 'boolean' ? val.enabled : false,
          updatedAt: val.updatedAt,
        });
      }
    },
    () => {
      // Ignore transient listener errors
    },
  );
}

export function subscribeToRtdbTrackingStages(
  onStages: (stages: TrackingStageConfig) => void,
): () => void {
  const stagesRef = ref(rtdb, 'settings/trackingStages');
  return onValue(
    stagesRef,
    (snapshot) => {
      if (!snapshot.exists()) return;
      const val = snapshot.val() as Partial<TrackingStageConfig> | null;
      if (val && typeof val === 'object') {
        onStages(normalizeTrackingStages(val));
      }
    },
    () => {
      // Ignore transient listener errors
    },
  );
}

export function subscribeToRtdbOrders(
  onOrders: (orders: OrderRecord[]) => void,
  onError?: (err: Error) => void,
): () => void {
  const ordersRef = ref(rtdb, 'orders');
  return onValue(
    ordersRef,
    (snapshot) => {
      if (!snapshot.exists()) {
        onOrders([]);
        return;
      }
      const val = snapshot.val();
      if (val === null || !val || typeof val !== 'object') {
        onOrders([]);
        return;
      }
      const list: OrderRecord[] = [];
      for (const [key, entry] of Object.entries(val as Record<string, unknown>)) {
        const normalized = normalizeRtdbOrder(entry, key);
        if (normalized) {
          list.push(normalized);
        }
      }
      list.sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
      onOrders(list);
    },
    (error) => {
      onOrders([]);
      if (onError) {
        onError(error instanceof Error ? error : new Error('Realtime Database sync error'));
      }
    },
  );
}

function matchesOrderId(candidate: unknown, target: unknown): boolean {
  const cleanCandidate = String(candidate ?? '').trim().toUpperCase();
  const cleanTarget = String(target ?? '').trim().toUpperCase();
  if (!cleanCandidate || !cleanTarget) return false;
  if (cleanCandidate === cleanTarget) return true;
  if (cleanCandidate.replace(/[^A-Z0-9]/g, '') === cleanTarget.replace(/[^A-Z0-9]/g, '')) {
    return true;
  }
  const candDigits = cleanCandidate.replace(/^JC-?/, '');
  const targetDigits = cleanTarget.replace(/^JC-?/, '');
  return Boolean(candDigits && candDigits === targetDigits);
}

export function matchOrderInList(
  orders: OrderRecord[],
  orderIdInput: string,
  optionalPhone?: string,
): OrderRecord | null {
  const trimmedUpper = String(orderIdInput ?? '').trim().toUpperCase();
  if (!trimmedUpper) return null;
  const normalizedTarget = trimmedUpper.startsWith('JC-')
    ? trimmedUpper
    : /^\d{4,}$/.test(trimmedUpper)
      ? `JC-${trimmedUpper}`
      : trimmedUpper;
  const phoneFilter = optionalPhone ? normalizePhone(optionalPhone) : '';

  for (const ord of orders) {
    if (!matchesOrderId(ord.orderNumber, normalizedTarget)) continue;
    if (phoneFilter && normalizePhone(ord.customerPhone) !== phoneFilter) continue;
    return ord;
  }
  return null;
}

export interface FoundRtdbOrder {
  order: OrderRecord;
  rtdbKey: string;
}

/**
 * Fetches `/orders` from Firebase Realtime Database (and direct `/orders/{orderId}`)
 * to match the entered Order ID (trimmed & uppercase, e.g., JC-1002).
 * Mobile number filtering is strictly optional.
 */
export async function findOrderInRtdb(
  orderNumber: string,
  optionalPhone?: string,
): Promise<FoundRtdbOrder | null> {
  const trimmedUpper = String(orderNumber ?? '').trim().toUpperCase();
  if (!trimmedUpper) return null;
  const normalizedTarget = trimmedUpper.startsWith('JC-')
    ? trimmedUpper
    : /^\d{4,}$/.test(trimmedUpper)
      ? `JC-${trimmedUpper}`
      : trimmedUpper;
  const directKey = sanitizeRtdbKey(normalizedTarget);
  const phoneFilter = optionalPhone ? normalizePhone(optionalPhone) : '';

  const phoneMatches = (order: OrderRecord): boolean => {
    if (!phoneFilter) return true;
    return normalizePhone(order.customerPhone) === phoneFilter;
  };

  // 1. Try direct path `/orders/{orderId}` first
  if (directKey) {
    try {
      const directSnap = await get(ref(rtdb, `orders/${directKey}`));
      if (directSnap.exists()) {
        const normalized = normalizeRtdbOrder(directSnap.val(), directKey);
        if (normalized && phoneMatches(normalized)) {
          return { order: normalized, rtdbKey: directKey };
        }
      }
    } catch {
      // Fall through to full `/orders` scan
    }
  }

  // 2. Fetch `/orders` from Firebase and match trimmed uppercase Order ID
  try {
    const allSnap = await get(ref(rtdb, 'orders'));
    if (!allSnap.exists()) return null;
    const val = allSnap.val();
    if (!val || typeof val !== 'object') return null;

    for (const [entryKey, entryVal] of Object.entries(val as Record<string, unknown>)) {
      const normalized = normalizeRtdbOrder(entryVal, entryKey);
      if (!normalized) continue;
      const entryObj = entryVal && typeof entryVal === 'object' ? (entryVal as Record<string, unknown>) : {};
      const embeddedOrderId = String(entryObj['orderId'] || entryObj['orderNumber'] || '');

      const idMatched =
        matchesOrderId(entryKey, normalizedTarget) ||
        matchesOrderId(normalized.orderNumber, normalizedTarget) ||
        (embeddedOrderId ? matchesOrderId(embeddedOrderId, normalizedTarget) : false);

      if (idMatched && phoneMatches(normalized)) {
        return { order: normalized, rtdbKey: entryKey };
      }
    }
  } catch {
    return null;
  }

  return null;
}

export async function lookupOrderInRtdb(
  orderNumber: string,
  customerPhone?: string,
): Promise<OrderRecord | null> {
  const found = await findOrderInRtdb(orderNumber, customerPhone);
  return found ? found.order : null;
}

export async function lookupOrderByIdInRtdb(orderNumber: string): Promise<OrderRecord | null> {
  const found = await findOrderInRtdb(orderNumber);
  return found ? found.order : null;
}

export function subscribeToRtdbOrderById(
  orderKeyOrNumber: string,
  onOrder: (order: OrderRecord) => void,
  onMissing?: () => void,
): () => void {
  const key = sanitizeRtdbKey(String(orderKeyOrNumber ?? '').trim());
  if (!key) return () => {};
  const orderRef = ref(rtdb, `orders/${key}`);
  return onValue(
    orderRef,
    (snapshot) => {
      if (!snapshot.exists()) {
        if (onMissing) onMissing();
        return;
      }
      const normalized = normalizeRtdbOrder(snapshot.val(), key);
      if (normalized) {
        onOrder(normalized);
      }
    },
    () => {
      // Ignore transient listener errors
    },
  );
}

export function subscribeToRtdbOrderByNumber(
  orderNumber: string,
  customerPhone: string,
  onOrder: (order: OrderRecord) => void,
): () => void {
  const key = sanitizeRtdbKey(String(orderNumber ?? '').trim().toUpperCase());
  if (!key) return () => {};
  const orderRef = ref(rtdb, `orders/${key}`);
  return onValue(
    orderRef,
    (snapshot) => {
      if (!snapshot.exists()) return;
      const normalized = normalizeRtdbOrder(snapshot.val(), key);
      if (
        normalized &&
        normalizePhone(normalized.customerPhone) === normalizePhone(customerPhone)
      ) {
        onOrder(normalized);
      }
    },
    () => {
      // Ignore transient listener errors
    },
  );
}

export interface LoyaltyHistoryEntry {
  id: string;
  delta: number;
  type: 'earn' | 'redeem' | 'admin_adjust';
  description: string;
  orderNumber?: string;
  timestamp: string;
}

export interface LoyaltyAccountRecord {
  phone: string;
  name?: string;
  points: number;
  totalSpent: number;
  ordersCount: number;
  lastUpdated: string;
  history: LoyaltyHistoryEntry[];
}

export function normalizeLoyaltyPhone(raw: unknown): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  if (digits.length === 10) {
    return digits;
  }
  return '';
}

function normalizeLoyaltyHistory(rawHistory: unknown): LoyaltyHistoryEntry[] {
  const list = Array.isArray(rawHistory)
    ? rawHistory
    : rawHistory && typeof rawHistory === 'object'
      ? Object.values(rawHistory as Record<string, unknown>)
      : [];

  return list
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => {
      const rawType = String(item['type'] || 'earn');
      const safeType: 'earn' | 'redeem' | 'admin_adjust' =
        rawType === 'redeem' || rawType === 'admin_adjust' ? rawType : 'earn';
      const entry: LoyaltyHistoryEntry = {
        id: String(item['id'] || `tx-${idx + 1}`),
        delta: Math.round(Number(item['delta']) || 0),
        type: safeType,
        description: String(item['description'] || 'Loyalty points update'),
        timestamp: String(item['timestamp'] || new Date().toISOString()),
      };
      if (item['orderNumber']) {
        entry.orderNumber = String(item['orderNumber']);
      }
      return entry;
    })
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
}

export function normalizeRtdbLoyaltyAccount(
  raw: unknown,
  fallbackPhone?: string,
): LoyaltyAccountRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const phone = normalizeLoyaltyPhone(String(d['phone'] || fallbackPhone || ''));
  if (!phone) return null;

  const rawLastUpdated = d['lastUpdated'];
  const parsedMs =
    typeof rawLastUpdated === 'number'
      ? rawLastUpdated
      : rawLastUpdated
        ? new Date(String(rawLastUpdated)).getTime()
        : NaN;
  const lastUpdated = Number.isFinite(parsedMs)
    ? new Date(parsedMs).toISOString()
    : new Date().toISOString();

  return {
    phone,
    name: d['name'] ? String(d['name']) : undefined,
    points: Math.max(0, Math.round(Number(d['points']) || 0)),
    totalSpent: Math.max(0, Math.round(Number(d['totalSpent']) || 0)),
    ordersCount: Math.max(0, Math.round(Number(d['ordersCount']) || 0)),
    lastUpdated,
    history: normalizeLoyaltyHistory(d['history']),
  };
}

export async function getLoyaltyAccountFromRtdb(
  phone: string,
): Promise<LoyaltyAccountRecord | null> {
  const cleanPhone = normalizeLoyaltyPhone(phone);
  if (!cleanPhone) return null;
  const snap = await get(ref(rtdb, `loyalty/${cleanPhone}`));
  if (!snap.exists()) return null;
  return normalizeRtdbLoyaltyAccount(snap.val(), cleanPhone);
}

export function subscribeToRtdbLoyaltyAccountByPhone(
  phone: string,
  onAccount: (account: LoyaltyAccountRecord | null) => void,
  onError?: (err: Error) => void,
): () => void {
  const cleanPhone = normalizeLoyaltyPhone(phone);
  if (!cleanPhone) return () => {};
  const accountRef = ref(rtdb, `loyalty/${cleanPhone}`);
  return onValue(
    accountRef,
    (snapshot) => {
      if (!snapshot.exists()) {
        onAccount(null);
        return;
      }
      onAccount(normalizeRtdbLoyaltyAccount(snapshot.val(), cleanPhone));
    },
    (error) => {
      if (onError) {
        onError(error instanceof Error ? error : new Error('Firebase loyalty lookup error'));
      }
    },
  );
}

export function subscribeToRtdbLoyaltyAccounts(
  onAccounts: (accounts: LoyaltyAccountRecord[]) => void,
  onError?: (err: Error) => void,
): () => void {
  const loyaltyRef = ref(rtdb, 'loyalty');
  return onValue(
    loyaltyRef,
    (snapshot) => {
      const val = snapshot.val();
      if (!val || typeof val !== 'object') {
        onAccounts([]);
        return;
      }
      const list: LoyaltyAccountRecord[] = [];
      for (const [key, entry] of Object.entries(val as Record<string, unknown>)) {
        const normalized = normalizeRtdbLoyaltyAccount(entry, key);
        if (normalized) {
          list.push(normalized);
        }
      }
      list.sort(
        (a, b) => new Date(b.lastUpdated).getTime() - new Date(a.lastUpdated).getTime(),
      );
      onAccounts(list);
    },
    (error) => {
      if (onError) {
        onError(error instanceof Error ? error : new Error('Loyalty Realtime Database sync error'));
      }
    },
  );
}

export async function recordOrderLoyaltyInRtdb(params: {
  phone: string;
  name?: string;
  orderNumber: string;
  finalTotal: number;
  redeemedPoints?: number;
}): Promise<{
  account: LoyaltyAccountRecord;
  earnedPoints: number;
  redeemedPoints: number;
} | null> {
  const cleanPhone = normalizeLoyaltyPhone(params.phone);
  if (!cleanPhone) return null;

  const existing = await getLoyaltyAccountFromRtdb(cleanPhone).catch(() => null);
  const prevPoints = existing?.points ?? 0;
  const requestedRedeem = Math.max(0, Math.floor(Number(params.redeemedPoints) || 0));
  const safeRedeemed = Math.min(prevPoints, requestedRedeem);
  const safeTotal = Math.max(0, Math.round(Number(params.finalTotal) || 0));
  const earnedPoints = Math.floor(safeTotal / 10);
  const nextPoints = Math.max(0, prevPoints - safeRedeemed) + earnedPoints;
  const nowIso = new Date().toISOString();

  const nextHistory: LoyaltyHistoryEntry[] = [...(existing?.history || [])];
  if (safeRedeemed > 0) {
    nextHistory.unshift({
      id: `redeem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      delta: -safeRedeemed,
      type: 'redeem',
      description: `Redeemed ₹${safeRedeemed} off on Order ${params.orderNumber}`,
      orderNumber: params.orderNumber,
      timestamp: nowIso,
    });
  }
  if (earnedPoints > 0) {
    nextHistory.unshift({
      id: `earn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      delta: earnedPoints,
      type: 'earn',
      description: `Earned on Order ${params.orderNumber} (₹${safeTotal})`,
      orderNumber: params.orderNumber,
      timestamp: nowIso,
    });
  }

  const nextAccount: LoyaltyAccountRecord = {
    phone: cleanPhone,
    name: String(params.name || existing?.name || 'Guest Customer').trim(),
    points: nextPoints,
    totalSpent: (existing?.totalSpent ?? 0) + safeTotal,
    ordersCount: (existing?.ordersCount ?? 0) + 1,
    lastUpdated: nowIso,
    history: nextHistory.slice(0, 50),
  };

  await set(ref(rtdb, `loyalty/${cleanPhone}`), stripUndefined(nextAccount));
  return {
    account: nextAccount,
    earnedPoints,
    redeemedPoints: safeRedeemed,
  };
}

export async function adjustLoyaltyPointsInRtdb(params: {
  phone: string;
  name?: string;
  pointsDelta: number;
  reason: string;
}): Promise<LoyaltyAccountRecord> {
  const cleanPhone = normalizeLoyaltyPhone(params.phone);
  if (!cleanPhone) {
    throw new Error('Please enter a valid 10-digit mobile number.');
  }
  const delta = Math.round(Number(params.pointsDelta));
  if (!Number.isFinite(delta) || delta === 0) {
    throw new Error('Please enter a non-zero points adjustment.');
  }

  const existing = await getLoyaltyAccountFromRtdb(cleanPhone).catch(() => null);
  const prevPoints = existing?.points ?? 0;
  const nextPoints = Math.max(0, prevPoints + delta);
  const appliedDelta = nextPoints - prevPoints;
  const nowIso = new Date().toISOString();

  const nextHistory: LoyaltyHistoryEntry[] = [
    {
      id: `admin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      delta: appliedDelta,
      type: 'admin_adjust' as const,
      description: String(params.reason ?? '').trim() || 'Admin loyalty adjustment',
      timestamp: nowIso,
    },
    ...(existing?.history || []),
  ].slice(0, 50);

  const nextAccount: LoyaltyAccountRecord = {
    phone: cleanPhone,
    name: String(params.name || existing?.name || 'Cafe Guest').trim(),
    points: nextPoints,
    totalSpent: existing?.totalSpent ?? 0,
    ordersCount: existing?.ordersCount ?? 0,
    lastUpdated: nowIso,
    history: nextHistory,
  };

  await set(ref(rtdb, `loyalty/${cleanPhone}`), stripUndefined(nextAccount));
  return nextAccount;
}

export function buildDirectWhatsappOrderUrl(
  cafeName: string,
  ownerWhatsappNumber: string,
  order: OrderRecord,
): string {
  const rawDigits = String(ownerWhatsappNumber ?? '').replace(/\D/g, '');
  const e164 =
    rawDigits.length === 10
      ? `91${rawDigits}`
      : rawDigits.length >= 11
        ? rawDigits
        : '918595326853';

  const itemsText = (order.items || [])
    .map(
      (i) =>
        `• ${i.foodName}${i.optionLabel ? ` (${i.optionLabel})` : ''} × ${i.quantity} (₹${i.lineTotal})`,
    )
    .join('\n');

  const tableLabel = formatTableLabel(order.tableNumber);
  const orderTypeLabel =
    order.orderType === 'dine_in'
      ? tableLabel
        ? `Dine-in (${tableLabel})`
        : 'Dine-in'
      : order.orderType === 'delivery'
        ? 'Delivery'
        : 'Takeaway';

  const lines = [
    `*${cafeName} – NEW ORDER RECEIVED!*`,
    '',
    'A new customer order has arrived.',
    '',
    `Order ID: *${order.orderNumber}*`,
    tableLabel ? `Table: *${tableLabel}*` : '',
    `Customer: ${order.customerName}`,
    order.customerPhone ? `Mobile: ${order.customerPhone}` : '',
    `Items:\n${itemsText}`,
    order.discountAmount > 0
      ? `Loyalty Discount: -₹${order.discountAmount} (${order.loyaltyPointsRedeemed || order.discountAmount} pts)`
      : '',
    `Total: *₹${order.totalAmount}*`,
    `Order Type: ${orderTypeLabel}`,
    order.orderType === 'delivery' && order.deliveryAddress
      ? `Delivery Address: ${order.deliveryAddress}`
      : '',
    order.specialInstructions ? `Special Instructions: ${order.specialInstructions}` : '',
    `Payment: ${order.paymentMethod}`,
    `Status: ${order.orderStatus}`,
    '',
    `Live kitchen tracking has started automatically in ${cafeName}.`,
  ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''));

  return `https://wa.me/${e164}?text=${encodeURIComponent(lines.join('\n'))}`;
}
