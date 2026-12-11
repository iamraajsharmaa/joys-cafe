import { get, ref, remove, set, update } from 'firebase/database';
import {
  adjustLoyaltyPointsInRtdb,
  buildDirectWhatsappOrderUrl,
  clearOrdersInRtdb,
  findOrderInRtdb,
  generateCafeOrderId,
  normalizeRtdbOrder,
  recordOrderLoyaltyInRtdb,
  rtdb,
  saveCafeConfigToRtdb,
  saveOrderToRtdb,
} from './firebaseRtdb';
import type { OrderItem, OrderRecord, OrderStatus } from '../types';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function fetchMenuLookupMap(): Promise>> {
  const map = new Map<string, Record<string, unknown>>();
  const candidatePaths = ['menu', 'foodItems', 'items', 'products', 'catalog'];

  for (const path of candidatePaths) {
    try {
      const snap = await get(ref(rtdb, path));
      if (!snap.exists()) continue;
      const val = snap.val();
      const entries = Array.isArray(val)
        ? val.map((v, idx) => [String(idx), v] as const)
        : val && typeof val === 'object'
          ? Object.entries(val as Record<string, unknown>)
          : [];

      for (const [key, itemVal] of entries) {
        if (!itemVal || typeof itemVal !== 'object') continue;
        const obj = itemVal as Record<string, unknown>;
        map.set(String(key), obj);
        if (obj['id'] !== undefined) map.set(String(obj['id']), obj);
        if (obj['foodItemId'] !== undefined) map.set(String(obj['foodItemId']), obj);
      }
      if (map.size > 0) break;
    } catch {
      // Try next path
    }
  }
  return map;
}

export async function apiRequest<T>(
  url: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string | null;
  } = {},
): Promise<T> {
  const method = String(options.method || 'GET').toUpperCase();
  const payload = (options.body && typeof options.body === 'object'
    ? (options.body as Record<string, unknown>)
    : {}) as Record<string, unknown>;
  const cleanPath = String(url || '').split('?')[0];

  // 1. Place New Order -> Resolve item names/prices + Save to Firebase RTDB + WhatsApp URL
  if (cleanPath === '/api/orders' && method === 'POST') {
    const rawItems = Array.isArray(payload['items']) ? payload['items'] : [];
    const orderNumber =
      String(payload['orderNumber'] || '').trim().toUpperCase() || generateCafeOrderId();
    const numericId = Date.now();
    const menuMap = await fetchMenuLookupMap();

    const items: OrderItem[] = rawItems.map((entry, idx) => {
      const it = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
      const nestedFood = (
        it['foodItem'] && typeof it['foodItem'] === 'object'
          ? it['foodItem']
          : it['item'] && typeof it['item'] === 'object'
            ? it['item']
            : it['product'] && typeof it['product'] === 'object'
              ? it['product']
              : {}
      ) as Record<string, unknown>;
      const nestedOpt = (
        it['selectedOption'] && typeof it['selectedOption'] === 'object'
          ? it['selectedOption']
          : it['option'] && typeof it['option'] === 'object'
            ? it['option']
            : {}
      ) as Record<string, unknown>;

      const rawFoodId = String(
        it['foodItemId'] ?? nestedFood['id'] ?? it['itemId'] ?? it['id'] ?? '',
      ).trim();
      const dbMenuItem = rawFoodId ? menuMap.get(rawFoodId) || {} : {};

      const quantity = Math.max(1, Number(it['quantity'] ?? it['qty'] ?? 1) || 1);

      // Resolve option from payload or from DB menu item's options array
      const optionId = it['optionId'] ?? nestedOpt['id'];
      const dbOptions = Array.isArray(dbMenuItem['options'])
        ? (dbMenuItem['options'] as Record<string, unknown>[])
        : [];
      const matchedDbOpt =
        optionId !== undefined && optionId !== null
          ? dbOptions.find((o) => String(o?.['id']) === String(optionId)) || {}
          : {};

      const basePrice =
        Number(
          it['unitPrice'] ??
            it['price'] ??
            it['rate'] ??
            nestedFood['price'] ??
            nestedFood['basePrice'] ??
            dbMenuItem['price'] ??
            dbMenuItem['basePrice'] ??
            dbMenuItem['rate'] ??
            0,
        ) || 0;

      const optionPrice =
        Number(nestedOpt['price'] ?? matchedDbOpt['price'] ?? 0) || 0;
      const optionDelta =
        Number(
          nestedOpt['priceDelta'] ??
            nestedOpt['extraPrice'] ??
            matchedDbOpt['priceDelta'] ??
            matchedDbOpt['extraPrice'] ??
            0,
        ) || 0;

      let unitPrice = optionPrice > 0 ? optionPrice : basePrice + optionDelta;
      const rawLineTotal = Number(it['lineTotal'] ?? it['total'] ?? it['amount'] ?? 0) || 0;
      if (unitPrice <= 0 && rawLineTotal > 0) {
        unitPrice = rawLineTotal / quantity;
      }

      const foodName = String(
        it['foodName'] ??
          it['itemName'] ??
          it['title'] ??
          it['name'] ??
          nestedFood['name'] ??
          nestedFood['title'] ??
          dbMenuItem['name'] ??
          dbMenuItem['title'] ??
          dbMenuItem['foodName'] ??
          'Menu Item',
      ).trim();

      const optionLabel = String(
        it['optionLabel'] ??
          it['variant'] ??
          nestedOpt['label'] ??
          nestedOpt['name'] ??
          matchedDbOpt['label'] ??
          matchedDbOpt['name'] ??
          '',
      ).trim();

      return {
        id: Number(it['id']) || idx + 1,
        orderId: numericId,
        foodItemId: Number(rawFoodId) || idx + 1,
        foodName,
        optionLabel,
        unitPrice,
        quantity,
        lineTotal: rawLineTotal > 0 ? rawLineTotal : unitPrice * quantity,
      };
    });

    const computedSubtotal = items.reduce((sum, i) => sum + i.lineTotal, 0);
    const subtotal =
      Number(payload['subtotal'] ?? payload['subTotal'] ?? payload['itemsTotal']) ||
      computedSubtotal;
    const discountAmount =
      Number(payload['discountAmount'] ?? payload['discount'] ?? payload['redeemedAmount']) || 0;
    const loyaltyPointsRedeemed =
      Number(payload['loyaltyPointsRedeemed'] ?? payload['pointsRedeemed']) || discountAmount || 0;

    const explicitTotal =
      payload['totalAmount'] ?? payload['finalTotal'] ?? payload['grandTotal'] ?? payload['total'];
    const totalAmount =
      explicitTotal !== undefined && Number(explicitTotal) > 0
        ? Number(explicitTotal)
        : Math.max(0, subtotal - discountAmount);

    const rawType = String(payload['orderType'] || 'dine_in');
    const orderType: 'dine_in' | 'takeaway' | 'delivery' =
      rawType === 'takeaway' || rawType === 'delivery' ? rawType : 'dine_in';

    const tableNumber = String(payload['tableNumber'] || payload['table'] || '').trim();
    const nowIso = new Date().toISOString();

    const newOrder: OrderRecord = {
      id: numericId,
      orderNumber,
      customerId: null,
      customerName: String(payload['customerName'] || 'Guest Customer').trim(),
      customerPhone: String(payload['customerPhone'] || '').trim(),
      orderType,
      tableNumber,
      table: tableNumber,
      deliveryAddress: String(payload['deliveryAddress'] || '').trim(),
      specialInstructions: String(payload['specialInstructions'] || '').trim(),
      subtotal,
      discountAmount,
      loyaltyPointsRedeemed,
      totalAmount,
      paymentMethod: 'Pay at Counter',
      paymentStatus: 'Unpaid',
      orderStatus: 'Order Received',
      loyaltyPointsCredited: Boolean(payload['customerPhone']),
      whatsappOptIn: payload['whatsappOptIn'] !== false,
      items,
      statusHistory: [
        {
          status: 'Order Received',
          changedBy: 'Customer',
          timestamp: nowIso,
        },
      ],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const savedKey = await saveOrderToRtdb(newOrder);
    newOrder.orderNumber = savedKey;

    let loyaltyResult: Awaited<ReturnType<typeof recordOrderLoyaltyInRtdb>> = null;
    if (newOrder.customerPhone) {
      loyaltyResult = await recordOrderLoyaltyInRtdb({
        phone: newOrder.customerPhone,
        name: newOrder.customerName,
        orderNumber: savedKey,
        finalTotal: totalAmount,
        redeemedPoints: loyaltyPointsRedeemed,
      }).catch(() => null);
    }

    const whatsappUrl = buildDirectWhatsappOrderUrl(
      "JOY'S CAFE",
      '918595326853',
      newOrder,
    );

    return {
      order: newOrder,
      whatsappUrl,
      whatsappLink: whatsappUrl,
      loyalty: loyaltyResult,
    } as unknown as T;
  }

  // 2. Get Orders List from Firebase RTDB
  if (cleanPath === '/api/orders' && method === 'GET') {
    const snap = await get(ref(rtdb, 'orders'));
    const list: OrderRecord[] = [];
    if (snap.exists() && snap.val() && typeof snap.val() === 'object') {
      for (const [k, v] of Object.entries(snap.val() as Record<string, unknown>)) {
        const normalized = normalizeRtdbOrder(v, k);
        if (normalized) list.push(normalized);
      }
      list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }
    return { orders: list } as unknown as T;
  }

  // 3. Clear All Orders
  if (cleanPath === '/api/orders' && method === 'DELETE') {
    await clearOrdersInRtdb();
    return { success: true } as unknown as T;
  }

  // 4. Update Single Order Status / Delay / Payment
  const orderMatch = cleanPath.match(/^\/api\/orders\/([^/]+)(?:\/(status|delay|payment))?$/);
  if (orderMatch && (method === 'PATCH' || method === 'PUT' || method === 'POST')) {
    const targetId = decodeURIComponent(orderMatch[1]);
    const found = await findOrderInRtdb(targetId);
    if (found) {
      const updatedOrder: OrderRecord = {
        ...found.order,
        orderStatus: (payload['orderStatus'] as OrderStatus) || found.order.orderStatus,
        paymentStatus:
          payload['paymentStatus'] === 'Paid' || payload['paymentStatus'] === 'Unpaid'
            ? payload['paymentStatus']
            : found.order.paymentStatus,
        delayMinutes:
          typeof payload['delayMinutes'] === 'number'
            ? payload['delayMinutes']
            : found.order.delayMinutes,
        rejectionReason:
          typeof payload['rejectionReason'] === 'string'
            ? payload['rejectionReason']
            : found.order.rejectionReason,
        updatedAt: new Date().toISOString(),
      };
      await saveOrderToRtdb(updatedOrder);
      return { order: updatedOrder, success: true } as unknown as T;
    }
    return { success: true } as unknown as T;
  }

  // 5. Delete Single Order
  if (orderMatch && method === 'DELETE') {
    const targetId = decodeURIComponent(orderMatch[1]);
    const found = await findOrderInRtdb(targetId);
    if (found) {
      await remove(ref(rtdb, `orders/${found.rtdbKey}`));
    }
    return { success: true } as unknown as T;
  }

  // 6. Save Feedback to Firebase RTDB
  if (cleanPath.includes('/feedback') && method === 'POST') {
    const id = `fb-${Date.now()}`;
    const entry = {
      id,
      ...payload,
      createdAt: new Date().toISOString(),
    };
    await set(ref(rtdb, `feedback/${id}`), entry);
    return { feedback: entry, success: true } as unknown as T;
  }

  // 7. Save Settings / Tracking / Geofence to Firebase RTDB
  if (cleanPath.includes('/settings') && (method === 'POST' || method === 'PUT' || method === 'PATCH')) {
    if (
      payload['trackingStages'] ||
      typeof payload['geoCheckEnabled'] === 'boolean' ||
      typeof payload['gpsEnabled'] === 'boolean'
    ) {
      await saveCafeConfigToRtdb({
        gpsEnabled: Boolean(payload['gpsEnabled'] ?? payload['geoCheckEnabled']),
        geoCheckEnabled: Boolean(payload['geoCheckEnabled'] ?? payload['gpsEnabled']),
        cafeLatitude: Number(payload['cafeLatitude']) || 0,
        cafeLongitude: Number(payload['cafeLongitude']) || 0,
        geoRadiusMeters: Number(payload['geoRadiusMeters']) || 80,
        trackingStages: (payload['trackingStages'] as never) || {
          preparingAfterSec: 15,
          platingAfterSec: 180,
          servedAfterSec: 360,
        },
        updatedAt: new Date().toISOString(),
      });
    } else {
      await update(ref(rtdb, 'settings'), {
        ...payload,
        updatedAt: new Date().toISOString(),
      });
    }
    return { success: true, settings: payload } as unknown as T;
  }

  // 8. Admin Loyalty Adjustment
  if (cleanPath.includes('/loyalty') && method === 'POST') {
    const account = await adjustLoyaltyPointsInRtdb({
      phone: String(payload['phone'] || ''),
      name: payload['name'] ? String(payload['name']) : undefined,
      pointsDelta: Number(payload['pointsDelta'] ?? payload['delta'] ?? 0),
      reason: String(payload['reason'] || 'Admin adjustment'),
    });
    return { account, success: true } as unknown as T;
  }

  // Fallback for any other static-hosted route so no 405 error occurs
  return { success: true, ok: true } as unknown as T;
}
