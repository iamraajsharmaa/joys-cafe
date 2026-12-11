import type { OrderRecord, OrderStatus, TrackingStageConfig } from '../types.ts';
import { formatTableLabel, normalizeTrackingStages } from '../lib/orderTracking.ts';
import type { CafeDatabase } from './cafeStore.ts';

const RTDB_BASE_URL = String(
  process.env['FIREBASE_DATABASE_URL'] ||
    process.env['VITE_FIREBASE_DATABASE_URL'] ||
    'https://joy-s-cafe-default-rtdb.firebaseio.com',
).replace(/\/+$/, '');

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

function sanitizeRtdbKey(raw: string): string {
  return String(raw ?? '').replace(/[.#$/[\]]/g, '_').trim();
}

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

function normalizeIsoTimestamp(value: unknown, fallback: string): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return fallback;
}

function normalizeServerRtdbOrder(raw: unknown, fallbackKey?: string): OrderRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const orderNumber = String(d['orderNumber'] || fallbackKey || '').trim();
  if (!orderNumber) return null;

  const now = new Date().toISOString();
  const createdAt = normalizeIsoTimestamp(d['createdAt'], now);
  const updatedAt = normalizeIsoTimestamp(d['updatedAt'], createdAt);

  const rawItems = Array.isArray(d['items'])
    ? d['items']
    : d['items'] && typeof d['items'] === 'object'
      ? Object.values(d['items'] as Record<string, unknown>)
      : [];

  const items = rawItems
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((item, idx) => {
      const unitPrice = Number(item['unitPrice'] ?? item['price'] ?? 0) || 0;
      const quantity = Math.max(1, Number(item['quantity'] ?? 1) || 1);
      return {
        id: Number(item['id']) || idx + 1,
        orderId: Number(item['orderId']) || Number(d['id']) || 0,
        foodItemId: Number(item['foodItemId']) || 0,
        foodName: String(item['foodName'] ?? item['name'] ?? 'Cafe Item'),
        optionLabel: String(item['optionLabel'] ?? ''),
        unitPrice,
        quantity,
        lineTotal: Number(item['lineTotal']) || unitPrice * quantity,
      };
    });

  const subtotal = Number(d['subtotal']) || items.reduce((s, i) => s + i.lineTotal, 0);
  const discountAmount = Number(d['discountAmount']) || 0;
  const totalAmount = Number(d['totalAmount']) || Math.max(0, subtotal - discountAmount);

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

  const rawHistory = Array.isArray(d['statusHistory'])
    ? d['statusHistory']
    : d['statusHistory'] && typeof d['statusHistory'] === 'object'
      ? Object.values(d['statusHistory'] as Record<string, unknown>)
      : [];

  const statusHistory = rawHistory
    .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === 'object'))
    .map((h) => ({
      status: String(h['status'] || orderStatus),
      changedBy: String(h['changedBy'] || 'System'),
      ...(h['note'] ? { note: String(h['note']) } : {}),
      timestamp: normalizeIsoTimestamp(h['timestamp'], createdAt),
    }));

  const resolvedTable = String(d['tableNumber'] || d['table'] || '').trim();

  return {
    id: Number(d['id']) || 0,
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
    ...(d['idempotencyKey'] ? { idempotencyKey: String(d['idempotencyKey']) } : {}),
    ...(d['acceptedAt'] ? { acceptedAt: normalizeIsoTimestamp(d['acceptedAt'], updatedAt) } : {}),
    ...(d['rejectedAt'] ? { rejectedAt: normalizeIsoTimestamp(d['rejectedAt'], updatedAt) } : {}),
    ...(d['rejectionReason'] ? { rejectionReason: String(d['rejectionReason']) } : {}),
    ...(typeof d['delayMinutes'] === 'number' && Number.isFinite(d['delayMinutes'])
      ? { delayMinutes: d['delayMinutes'] }
      : {}),
    statusHistory:
      statusHistory.length > 0
        ? statusHistory
        : [{ status: orderStatus, changedBy: 'System', timestamp: createdAt }],
    createdAt,
    updatedAt,
    items,
  };
}

export async function mirrorOrderToRtdb(order: OrderRecord): Promise<boolean> {
  const key = sanitizeRtdbKey(order.orderNumber || `JC-${order.id}`);
  const parsedCreatedMs = new Date(order.createdAt).getTime();
  const createdAtTimestamp = Number.isFinite(parsedCreatedMs) ? parsedCreatedMs : Date.now();
  const formattedTable = formatTableLabel(order.tableNumber || order.table);

  try {
    const res = await fetch(`${RTDB_BASE_URL}/orders/${encodeURIComponent(key)}.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        stripUndefined({
          ...order,
          table: formattedTable || order.tableNumber || '',
          tableNumber: order.tableNumber || '',
          createdAt: createdAtTimestamp,
        }),
      ),
      signal: AbortSignal.timeout(5000),
    });
    return res.ok;
  } catch (err) {
    console.warn('RTDB mirror write failed:', err);
    return false;
  }
}

export async function clearRtdbOrders(): Promise<boolean> {
  try {
    const res = await fetch(`${RTDB_BASE_URL}/orders.json`, {
      method: 'DELETE',
      signal: AbortSignal.timeout(5000),
    });
    return res.ok;
  } catch (err) {
    console.warn('RTDB clear orders failed:', err);
    return false;
  }
}

export async function fetchRtdbOrders(): Promise<OrderRecord[] | null> {
  try {
    const res = await fetch(`${RTDB_BASE_URL}/orders.json`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown> | null;
    if (!data || typeof data !== 'object') return [];
    const list: OrderRecord[] = [];
    for (const [key, entry] of Object.entries(data)) {
      const normalized = normalizeServerRtdbOrder(entry, key);
      if (normalized) list.push(normalized);
    }
    return list;
  } catch {
    return null;
  }
}

export async function fetchRtdbOrderByNumber(orderNumber: string): Promise<OrderRecord | null> {
  const key = sanitizeRtdbKey(orderNumber.trim().toUpperCase());
  if (!key) return null;
  try {
    const res = await fetch(`${RTDB_BASE_URL}/orders/${encodeURIComponent(key)}.json`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return normalizeServerRtdbOrder(data, key);
  } catch {
    return null;
  }
}

let lastSyncMs = 0;

/**
 * Strictly mirrors Firebase Realtime Database `/orders` into the local DB.
 * When `/orders` in Firebase is empty or deleted, local orders are cleared to match.
 * Never re-pushes deleted local orders back into Firebase.
 */
export async function syncOrdersWithRtdb(
  db: CafeDatabase,
  options: { force?: boolean } = {},
): Promise<boolean> {
  const nowMs = Date.now();
  if (!options.force && nowMs - lastSyncMs < 4000) {
    return false;
  }
  lastSyncMs = nowMs;

  const rtdbOrders = await fetchRtdbOrders();
  if (rtdbOrders === null) {
    // Firebase read unavailable on unauthenticated server; do not invent or overwrite orders
    return false;
  }

  let changed = false;

  const localByNumber = new Map<string, OrderRecord>();
  for (const ord of db.orders) {
    localByNumber.set(ord.orderNumber.toUpperCase(), ord);
  }

  const rtdbNumbers = new Set<string>();

  for (const rOrd of rtdbOrders) {
    const key = rOrd.orderNumber.toUpperCase();
    rtdbNumbers.add(key);

    const seqMatch = /JC-(\d+)/i.exec(rOrd.orderNumber);
    if (seqMatch) {
      const seqNum = Number(seqMatch[1]) || 1000;
      if (seqNum >= db.counters.nextOrderSeq) {
        db.counters.nextOrderSeq = seqNum + 1;
        changed = true;
      }
    }

    const existing = localByNumber.get(key);
    if (!existing) {
      let customerId = rOrd.customerId;
      const phone = String(rOrd.customerPhone ?? '')
        .replace(/\D/g, '')
        .replace(/^91(?=\d{10}$)/, '');
      if (phone) {
        let cust = db.customers.find((c) => c.phone === phone);
        if (!cust) {
          cust = {
            id: db.counters.nextCustomerId++,
            name: rOrd.customerName,
            phone,
            email: '',
            totalOrders: 1,
            totalSpent: rOrd.paymentStatus === 'Paid' ? rOrd.totalAmount : 0,
            lastOrderAt: rOrd.createdAt,
            pointsBalance: 0,
            lifetimeEarned: 0,
            lifetimeRedeemed: 0,
            createdAt: rOrd.createdAt,
          };
          db.customers.unshift(cust);
        } else {
          cust.totalOrders += 1;
          if (
            !cust.lastOrderAt ||
            new Date(rOrd.createdAt).getTime() > new Date(cust.lastOrderAt).getTime()
          ) {
            cust.lastOrderAt = rOrd.createdAt;
            cust.name = rOrd.customerName;
          }
        }
        customerId = cust.id;
      }

      const assignedId = db.counters.nextOrderId++;
      const imported: OrderRecord = {
        ...rOrd,
        id: assignedId,
        customerId,
        items: rOrd.items.map((it) => ({
          ...it,
          id: db.counters.nextOrderItemId++,
          orderId: assignedId,
        })),
      };
      db.orders.unshift(imported);
      localByNumber.set(key, imported);
      changed = true;
    } else {
      const rtdbTs = new Date(rOrd.updatedAt || rOrd.createdAt).getTime();
      const localTs = new Date(existing.updatedAt || existing.createdAt).getTime();
      if (rtdbTs > localTs) {
        existing.orderStatus = rOrd.orderStatus;
        existing.paymentStatus = rOrd.paymentStatus;
        existing.createdAt = rOrd.createdAt;
        existing.updatedAt = rOrd.updatedAt;
        if (typeof rOrd.delayMinutes === 'number') existing.delayMinutes = rOrd.delayMinutes;
        if (rOrd.acceptedAt) existing.acceptedAt = rOrd.acceptedAt;
        if (rOrd.rejectedAt) existing.rejectedAt = rOrd.rejectedAt;
        if (rOrd.rejectionReason) existing.rejectionReason = rOrd.rejectionReason;
        if (Array.isArray(rOrd.statusHistory) && rOrd.statusHistory.length > 0) {
          existing.statusHistory = rOrd.statusHistory;
        }
        changed = true;
      }
    }
  }

  // Strictly remove any local orders that no longer exist in Firebase /orders
  const beforeCount = db.orders.length;
  db.orders = db.orders.filter((ord) => rtdbNumbers.has(ord.orderNumber.toUpperCase()));
  if (db.orders.length !== beforeCount) {
    changed = true;
  }

  if (changed) {
    db.orders.sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
  }

  return changed;
}

export interface ServerRtdbCafeLocation {
  lat: number;
  lng: number;
  radius: number;
  enabled: boolean;
  updatedAt?: string;
}

export interface ServerRtdbCafeConfig {
  gpsEnabled?: boolean;
  trackingStages: TrackingStageConfig;
  geoCheckEnabled: boolean;
  cafeLatitude: number;
  cafeLongitude: number;
  geoRadiusMeters: number;
  location?: ServerRtdbCafeLocation;
  updatedAt: string;
}

export async function fetchRtdbCafeConfig(): Promise<Partial<ServerRtdbCafeConfig> | null> {
  try {
    const res = await fetch(`${RTDB_BASE_URL}/settings.json`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<ServerRtdbCafeConfig> | null;
    if (!data || typeof data !== 'object') return null;
    return data;
  } catch {
    return null;
  }
}

export async function mirrorCafeConfigToRtdb(config: ServerRtdbCafeConfig): Promise<boolean> {
  try {
    const gpsEnabled = Boolean(
      typeof config.gpsEnabled === 'boolean' ? config.gpsEnabled : config.geoCheckEnabled,
    );
    const payload: ServerRtdbCafeConfig = {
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
    const res = await fetch(`${RTDB_BASE_URL}/settings.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(stripUndefined(payload)),
      signal: AbortSignal.timeout(4000),
    });
    return res.ok;
  } catch (err) {
    console.warn('RTDB settings mirror write failed:', err);
    return false;
  }
}

export async function syncCafeConfigWithRtdb(db: CafeDatabase): Promise<boolean> {
  const remote = await fetchRtdbCafeConfig();
  if (!remote || !remote.location || typeof remote.gpsEnabled !== 'boolean') {
    const mergedLat =
      typeof remote?.location?.lat === 'number' && Number.isFinite(remote.location.lat)
        ? remote.location.lat
        : typeof remote?.cafeLatitude === 'number' && Number.isFinite(remote.cafeLatitude)
          ? remote.cafeLatitude
          : db.settings.cafeLatitude;
    const mergedLng =
      typeof remote?.location?.lng === 'number' && Number.isFinite(remote.location.lng)
        ? remote.location.lng
        : typeof remote?.cafeLongitude === 'number' && Number.isFinite(remote.cafeLongitude)
          ? remote.cafeLongitude
          : db.settings.cafeLongitude;
    const mergedRadius =
      typeof remote?.location?.radius === 'number' && Number.isFinite(remote.location.radius)
        ? Math.min(5000, Math.max(10, Math.round(remote.location.radius)))
        : Math.min(5000, Math.max(10, Math.round(db.settings.geoRadiusMeters || 80)));
    const mergedEnabled =
      typeof remote?.gpsEnabled === 'boolean'
        ? remote.gpsEnabled
        : typeof db.settings.geoCheckEnabled === 'boolean'
          ? db.settings.geoCheckEnabled
          : false;
    const mergedStages = normalizeTrackingStages(
      remote?.trackingStages || db.settings.trackingStages,
    );

    const changed =
      mergedLat !== db.settings.cafeLatitude ||
      mergedLng !== db.settings.cafeLongitude ||
      mergedRadius !== db.settings.geoRadiusMeters ||
      mergedEnabled !== db.settings.geoCheckEnabled;

    if (changed) {
      db.settings.cafeLatitude = mergedLat;
      db.settings.cafeLongitude = mergedLng;
      db.settings.geoRadiusMeters = mergedRadius;
      db.settings.geoCheckEnabled = mergedEnabled;
      db.settings.trackingStages = mergedStages;
    }

    await mirrorCafeConfigToRtdb({
      gpsEnabled: mergedEnabled,
      trackingStages: mergedStages,
      geoCheckEnabled: mergedEnabled,
      cafeLatitude: mergedLat,
      cafeLongitude: mergedLng,
      geoRadiusMeters: mergedRadius,
      updatedAt: new Date().toISOString(),
    });
    return changed;
  }

  let changed = false;
  if (remote.trackingStages && typeof remote.trackingStages === 'object') {
    const norm = normalizeTrackingStages(remote.trackingStages);
    const cur = db.settings.trackingStages;
    if (
      norm.receivedMins !== cur.receivedMins ||
      norm.preparingMins !== cur.preparingMins ||
      norm.platingMins !== cur.platingMins ||
      norm.totalEstimatedMins !== cur.totalEstimatedMins
    ) {
      db.settings.trackingStages = norm;
      changed = true;
    }
  }

  const remoteEnabled = remote.gpsEnabled;
  if (typeof remoteEnabled === 'boolean' && remoteEnabled !== db.settings.geoCheckEnabled) {
    db.settings.geoCheckEnabled = remoteEnabled;
    changed = true;
  }

  const remoteLat =
    typeof remote.location?.lat === 'number' ? remote.location.lat : remote.cafeLatitude;
  if (typeof remoteLat === 'number' && Number.isFinite(remoteLat)) {
    if (remoteLat !== db.settings.cafeLatitude) {
      db.settings.cafeLatitude = remoteLat;
      changed = true;
    }
  }

  const remoteLng =
    typeof remote.location?.lng === 'number' ? remote.location.lng : remote.cafeLongitude;
  if (typeof remoteLng === 'number' && Number.isFinite(remoteLng)) {
    if (remoteLng !== db.settings.cafeLongitude) {
      db.settings.cafeLongitude = remoteLng;
      changed = true;
    }
  }

  const remoteRadius =
    typeof remote.location?.radius === 'number' ? remote.location.radius : remote.geoRadiusMeters;
  if (typeof remoteRadius === 'number' && Number.isFinite(remoteRadius) && remoteRadius >= 10) {
    const clamped = Math.min(5000, Math.round(remoteRadius));
    if (clamped !== db.settings.geoRadiusMeters) {
      db.settings.geoRadiusMeters = clamped;
      changed = true;
    }
  }

  return changed;
}

export interface ServerRtdbLoyaltyHistoryEntry {
  id: string;
  delta: number;
  type: 'earn' | 'redeem' | 'admin_adjust';
  description: string;
  orderNumber?: string;
  timestamp: string;
}

export interface ServerRtdbLoyaltyAccount {
  phone: string;
  name?: string;
  points: number;
  totalSpent: number;
  ordersCount: number;
  lastUpdated: string;
  history: ServerRtdbLoyaltyHistoryEntry[];
}

export function normalizeServerLoyaltyPhone(raw: unknown): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  if (digits.length === 10) {
    return digits;
  }
  return '';
}

export async function fetchRtdbLoyaltyByPhone(
  phone: string,
): Promise<ServerRtdbLoyaltyAccount | null> {
  const cleanPhone = normalizeServerLoyaltyPhone(phone);
  if (!cleanPhone) return null;
  try {
    const res = await fetch(`${RTDB_BASE_URL}/loyalty/${encodeURIComponent(cleanPhone)}.json`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const raw = (await res.json()) as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

    const rawHistory = Array.isArray(raw['history'])
      ? raw['history']
      : raw['history'] && typeof raw['history'] === 'object'
        ? Object.values(raw['history'] as Record<string, unknown>)
        : [];
    const history: ServerRtdbLoyaltyHistoryEntry[] = rawHistory
      .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === 'object'))
      .map((h, idx) => ({
        id: String(h['id'] || `tx-${idx + 1}`),
        delta: Math.round(Number(h['delta']) || 0),
        type:
          h['type'] === 'redeem' || h['type'] === 'admin_adjust' ? h['type'] : 'earn',
        description: String(h['description'] || 'Loyalty update'),
        ...(h['orderNumber'] ? { orderNumber: String(h['orderNumber']) } : {}),
        timestamp: normalizeIsoTimestamp(h['timestamp'], new Date().toISOString()),
      }));

    return {
      phone: cleanPhone,
      ...(raw['name'] ? { name: String(raw['name']) } : {}),
      points: Math.max(0, Math.round(Number(raw['points']) || 0)),
      totalSpent: Math.max(0, Math.round(Number(raw['totalSpent']) || 0)),
      ordersCount: Math.max(0, Math.round(Number(raw['ordersCount']) || 0)),
      lastUpdated: normalizeIsoTimestamp(raw['lastUpdated'], new Date().toISOString()),
      history,
    };
  } catch {
    return null;
  }
}

export async function mirrorLoyaltyToRtdb(
  account: ServerRtdbLoyaltyAccount,
): Promise<boolean> {
  const cleanPhone = normalizeServerLoyaltyPhone(account.phone);
  if (!cleanPhone) return false;
  try {
    const res = await fetch(`${RTDB_BASE_URL}/loyalty/${encodeURIComponent(cleanPhone)}.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        stripUndefined({
          ...account,
          phone: cleanPhone,
        }),
      ),
      signal: AbortSignal.timeout(4000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
