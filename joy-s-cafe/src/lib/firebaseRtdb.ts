import { getAnalytics, isSupported as isAnalyticsSupported, type Analytics } from 'firebase/analytics';
import { getApp, getApps, initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { get, getDatabase, onValue, ref, remove, set, update } from 'firebase/database';
import { formatTableLabel, normalizeTrackingStages } from './orderTracking';

const env = (import.meta.env || {}) as Record<string, string | undefined>;

export const firebaseConfig = {
  apiKey: env['VITE_FIREBASE_API_KEY'] || 'AIzaSyCcGfyzX-xrcF3q8OkBJa2QjdcT7l8R98o',
  authDomain: env['VITE_FIREBASE_AUTH_DOMAIN'] || 'joy-s-cafe.firebaseapp.com',
  databaseURL:
    env['VITE_FIREBASE_DATABASE_URL'] || 'https://joy-s-cafe-default-rtdb.firebaseio.com',
  projectId: env['VITE_FIREBASE_PROJECT_ID'] || 'joy-s-cafe',
  storageBucket: env['VITE_FIREBASE_STORAGE_BUCKET'] || 'joy-s-cafe.firebasestorage.app',
  messagingSenderId: env['VITE_FIREBASE_MESSAGING_SENDER_ID'] || '885994172450',
  appId: env['VITE_FIREBASE_APP_ID'] || '1:885994172450:web:4b78c1ce37d30bf5309a7b',
  measurementId: env['VITE_FIREBASE_MEASUREMENT_ID'] || 'G-K90RTQ0B88',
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
    .catch(() => {});
}

const VALID_STATUSES = [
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

function sanitizeRtdbKey(raw: string): string {
  return String(raw ?? '').replace(/[.#$/[\]]/g, '_').trim();
}

function stripUndefined(value: any): any {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item));
  }
  if (value && typeof value === 'object') {
    const clean: any = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        clean[k] = stripUndefined(v);
      }
    }
    return clean;
  }
  return value;
}

function normalizePhone(raw: string): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  return digits;
}

function normalizeItems(rawItems: any, orderId: number): any[] {
  const list = Array.isArray(rawItems)
    ? rawItems
    : rawItems && typeof rawItems === 'object'
      ? Object.values(rawItems)
      : [];

  return list
    .filter((entry: any) => Boolean(entry && typeof entry === 'object'))
    .map((item: any, idx: number) => {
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
  rawHistory: any,
  fallbackStatus: any,
  fallbackTimestamp: string,
): any[] {
  const list = Array.isArray(rawHistory)
    ? rawHistory
    : rawHistory && typeof rawHistory === 'object'
      ? Object.values(rawHistory)
      : [];

  const parsed = list
    .filter((entry: any) => Boolean(entry && typeof entry === 'object'))
    .map((entry: any) => {
      const st = String(entry['status'] || fallbackStatus);
      const safeStatus = VALID_STATUSES.includes(st) ? st : fallbackStatus;
      const mapped: any = {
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

export function normalizeRtdbOrder(raw: any, fallbackKey?: string): any {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw;

  const orderNumber = String(d['orderNumber'] || d['orderId'] || fallbackKey || '').trim();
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
  const orderStatus =
    rawStatus === 'Pending'
      ? 'Order Received'
      : VALID_STATUSES.includes(rawStatus)
        ? rawStatus
        : 'Order Received';

  const rawOrderType = String(d['orderType'] || 'dine_in');
  const orderType =
    rawOrderType === 'takeaway' || rawOrderType === 'delivery' ? rawOrderType : 'dine_in';

  const items = normalizeItems(d['items'], derivedNumericId);
  const computedSubtotal = items.reduce((sum: number, item: any) => sum + item.lineTotal, 0);
  const subtotal = Number(d['subtotal']) || computedSubtotal;
  const discountAmount = Number(d['discountAmount']) || 0;
  const totalAmount = Number(d['totalAmount']) || Math.max(0, subtotal - discountAmount);
  const resolvedTable = String(d['tableNumber'] || d['table'] || '').trim();

  const record: any = {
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

export async function saveOrderToRtdb(order: any): Promise<string> {
  const existing = order.orderNumber ? await findOrderInRtdb(order.orderNumber).catch(() => null) : null;
  const rawOrderId = String(existing?.rtdbKey || order.orderNumber || '').trim().toUpperCase();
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

export async function updateOrderInRtdb(order: any): Promise<void> {
  const existing = order.orderNumber
    ? await findOrderInRtdb(order.orderNumber).catch(() => null)
    : null;
  const rawOrderId = String(existing?.rtdbKey || order.orderNumber || '')
    .trim()
    .toUpperCase();
  const key = sanitizeRtdbKey(rawOrderId);
  if (!key) {
    throw new Error('Missing order key for Realtime Database update.');
  }

  const patch = stripUndefined({
    ...order,
    orderId: key,
    orderNumber: key,
    updatedAt: order.updatedAt || new Date().toISOString(),
  });

  await update(ref(rtdb, `orders/${key}`), patch);
}

export async function clearOrdersInRtdb(): Promise<void> {
  await remove(ref(rtdb, 'orders'));
}

export async function saveCafeConfigToRtdb(config: any): Promise<void> {
  const gpsEnabled = Boolean(
    typeof config.gpsEnabled === 'boolean' ? config.gpsEnabled : config.geoCheckEnabled,
  );
  const payload = {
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
  await update(ref(rtdb, 'settings'), stripUndefined(payload));
}

export function subscribeToRtdbSettings(onSettings: (settings: Record<string, any>) => void): () => void {
  const settingsRef = ref(rtdb, 'settings');
  return onValue(
    settingsRef,
    (snapshot) => {
      if (!snapshot.exists()) return;
      const val = snapshot.val();
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        onSettings(val as Record<string, any>);
      }
    },
    () => {},
  );
}

export async function saveGpsEnabledToRtdb(enabled: boolean): Promise<void> {
  await set(ref(rtdb, 'settings/gpsEnabled'), Boolean(enabled));
}

export async function getGpsEnabledFromRtdb(fallback = false): Promise<boolean> {
  try {
    const snap = await get(ref(rtdb, 'settings/gpsEnabled'));
    if (snap.exists() && typeof snap.val() === 'boolean') {
      return snap.val();
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export async function getOwnerWhatsappFromRtdb(fallback = ''): Promise<string> {
  try {
    const snap = await get(ref(rtdb, 'settings'));
    if (snap.exists() && snap.val() && typeof snap.val() === 'object') {
      const s = snap.val() as Record<string, unknown>;
      const e164 = String(s.waOwnerE164 || '').replace(/\D/g, '');
      if (e164.length >= 10) return e164;

      const cc = String(s.waOwnerCountryCode || '+91').replace(/\D/g, '') || '91';
      let num = String(
        s.waOwnerNumber || s.whatsappNumber || fallback || '',
      ).replace(/\D/g, '');
      if (num.startsWith(cc) && num.length > 10) {
        num = num.slice(cc.length);
      }
      num = num.replace(/^0+/, '');
      if (num) return `${cc}${num}`;
    }
  } catch {
    // Ignore and fall back
  }
  return fallback;
}

export function subscribeToRtdbGpsEnabled(onGpsEnabled: any): () => void {
  const gpsRef = ref(rtdb, 'settings/gpsEnabled');
  return onValue(
    gpsRef,
    (snapshot) => {
      if (snapshot.exists() && typeof snapshot.val() === 'boolean') {
        onGpsEnabled(snapshot.val());
      }
    },
    () => {},
  );
}

export async function saveCafeLocationToRtdb(location: any): Promise<void> {
  await set(
    ref(rtdb, 'settings/location'),
    stripUndefined({
      ...location,
      updatedAt: location.updatedAt || new Date().toISOString(),
    }),
  );
}

export function subscribeToRtdbCafeLocation(onLocation: any): () => void {
  const locRef = ref(rtdb, 'settings/location');
  return onValue(
    locRef,
    (snapshot) => {
      if (!snapshot.exists()) return;
      const val = snapshot.val();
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
    () => {},
  );
}

export function subscribeToRtdbTrackingStages(onStages: any): () => void {
  const stagesRef = ref(rtdb, 'settings/trackingStages');
  return onValue(
    stagesRef,
    (snapshot) => {
      if (!snapshot.exists()) return;
      const val = snapshot.val();
      if (val && typeof val === 'object') {
        onStages(normalizeTrackingStages(val));
      }
    },
    () => {},
  );
}

export function subscribeToRtdbOrders(onOrders: any, onError?: any): () => void {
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
      const list: any[] = [];
      for (const [key, entry] of Object.entries(val)) {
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

function matchesOrderId(candidate: string, target: string): boolean {
  const cleanCandidate = String(candidate ?? '').trim().toUpperCase();
  const cleanTarget = String(target ?? '').trim().toUpperCase();
  if (!cleanCandidate || !cleanTarget) return false;
  if (cleanCandidate === cleanTarget) return true;
  if (
    String(cleanCandidate ?? '').replace(/[^A-Z0-9]/g, '') ===
    String(cleanTarget ?? '').replace(/[^A-Z0-9]/g, '')
  ) {
    return true;
  }
  const candDigits = String(cleanCandidate ?? '').replace(/^JC-?/, '');
  const targetDigits = String(cleanTarget ?? '').replace(/^JC-?/, '');
  return Boolean(candDigits && candDigits === targetDigits);
}

export function matchOrderInList(
  orders: any[],
  orderIdInput: string,
  optionalPhone?: string,
): any {
  const trimmedUpper = orderIdInput.trim().toUpperCase();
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

export async function findOrderInRtdb(
  orderNumber: string,
  optionalPhone?: string,
): Promise<any> {
  const trimmedUpper = orderNumber.trim().toUpperCase();
  if (!trimmedUpper) return null;
  const normalizedTarget = trimmedUpper.startsWith('JC-')
    ? trimmedUpper
    : /^\d{4,}$/.test(trimmedUpper)
      ? `JC-${trimmedUpper}`
      : trimmedUpper;
  const directKey = sanitizeRtdbKey(normalizedTarget);
  const phoneFilter = optionalPhone ? normalizePhone(optionalPhone) : '';

  const phoneMatches = (order: any): boolean => {
    if (!phoneFilter) return true;
    return normalizePhone(order.customerPhone) === phoneFilter;
  };

  if (directKey) {
    try {
      const directSnap = await get(ref(rtdb, `orders/${directKey}`));
      if (directSnap.exists()) {
        const normalized = normalizeRtdbOrder(directSnap.val(), directKey);
        if (normalized && phoneMatches(normalized)) {
          return { order: normalized, rtdbKey: directKey };
        }
      }
    } catch {}
  }

  try {
    const allSnap = await get(ref(rtdb, 'orders'));
    if (!allSnap.exists()) return null;
    const val = allSnap.val();
    if (!val || typeof val !== 'object') return null;

    for (const [entryKey, entryVal] of Object.entries(val)) {
      const normalized = normalizeRtdbOrder(entryVal, entryKey);
      if (!normalized) continue;
      const entryObj: any = entryVal && typeof entryVal === 'object' ? entryVal : {};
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
): Promise<any> {
  const found = await findOrderInRtdb(orderNumber, customerPhone);
  return found ? found.order : null;
}

export async function lookupOrderByIdInRtdb(orderNumber: string): Promise<any> {
  const found = await findOrderInRtdb(orderNumber);
  return found ? found.order : null;
}

export function subscribeToRtdbOrderById(
  orderKeyOrNumber: string,
  onOrder: any,
  onMissing?: any,
): () => void {
  const key = sanitizeRtdbKey(orderKeyOrNumber.trim());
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
    () => {},
  );
}

export function subscribeToRtdbOrderByNumber(
  orderNumber: string,
  customerPhone: string,
  onOrder: any,
): () => void {
  const key = sanitizeRtdbKey(orderNumber.trim().toUpperCase());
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
    () => {},
  );
}

export function normalizeLoyaltyPhone(raw: string): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  if (digits.length === 10) {
    return digits;
  }
  return '';
}

function normalizeLoyaltyHistory(rawHistory: any): any[] {
  const list = Array.isArray(rawHistory)
    ? rawHistory
    : rawHistory && typeof rawHistory === 'object'
      ? Object.values(rawHistory)
      : [];

  return list
    .filter((item: any) => Boolean(item && typeof item === 'object'))
    .map((item: any, idx: number) => {
      const rawType = String(item['type'] || 'earn');
      const safeType =
        rawType === 'redeem' || rawType === 'admin_adjust' ? rawType : 'earn';
      const entry: any = {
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
    .sort((a: any, b: any) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
}

export function normalizeRtdbLoyaltyAccount(raw: any, fallbackPhone?: string): any {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw;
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

export async function getLoyaltyAccountFromRtdb(phone: string): Promise<any> {
  const cleanPhone = normalizeLoyaltyPhone(phone);
  if (!cleanPhone) return null;
  const snap = await get(ref(rtdb, `loyalty/${cleanPhone}`));
  if (!snap.exists()) return null;
  return normalizeRtdbLoyaltyAccount(snap.val(), cleanPhone);
}

export function subscribeToRtdbLoyaltyAccountByPhone(
  phone: string,
  onAccount: any,
  onError?: any,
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

export function subscribeToRtdbLoyaltyAccounts(onAccounts: any, onError?: any): () => void {
  const loyaltyRef = ref(rtdb, 'loyalty');
  return onValue(
    loyaltyRef,
    (snapshot) => {
      const val = snapshot.val();
      if (!val || typeof val !== 'object') {
        onAccounts([]);
        return;
      }
      const list: any[] = [];
      for (const [key, entry] of Object.entries(val)) {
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

export async function recordOrderLoyaltyInRtdb(params: any): Promise<any> {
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

  const nextHistory: any[] = [...(existing?.history || [])];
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

  const nextAccount = {
    phone: cleanPhone,
    name: (params.name || existing?.name || 'Guest Customer').trim(),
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

export async function adjustLoyaltyPointsInRtdb(params: any): Promise<any> {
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

  const nextHistory = [
    {
      id: `admin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      delta: appliedDelta,
      type: 'admin_adjust',
      description: params.reason.trim() || 'Admin loyalty adjustment',
      timestamp: nowIso,
    },
    ...(existing?.history || []),
  ].slice(0, 50);

  const nextAccount = {
    phone: cleanPhone,
    name: (params.name || existing?.name || 'Cafe Guest').trim(),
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
  order: any,
): string {
  const rawDigits = String(ownerWhatsappNumber ?? '').replace(/\D/g, '');
  const e164 =
    rawDigits.length === 10
      ? `91${rawDigits}`
      : rawDigits.length >= 11
        ? rawDigits
        : '918376990095';

  const itemsText = (order.items || [])
    .map(
      (i: any) =>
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
