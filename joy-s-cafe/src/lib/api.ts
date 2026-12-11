import { get, ref, remove, set, update } from 'firebase/database';
import {
  DEFAULT_GALLERY_IMAGES,
  DEFAULT_INSTAGRAM_CARD_SETTINGS,
  DEFAULT_MENU_CATEGORIES,
  DEFAULT_PUBLIC_SETTINGS,
  DEFAULT_WIFI_SETTINGS,
  VERIFIED_DISH_PHOTOS,
} from './defaultCatalog';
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

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function getAllCatalogItems(): any[] {
  const items: any[] = [];
  for (const cat of DEFAULT_MENU_CATEGORIES) {
    for (const item of cat.items) {
      items.push({
        ...item,
        categoryName: cat.name,
        categorySlug: cat.slug,
        imageUrl: item.imageUrl || (VERIFIED_DISH_PHOTOS as any)[item.slug] || '',
      });
    }
  }
  return items;
}

function getCatalogCategories(): any[] {
  return DEFAULT_MENU_CATEGORIES.map((cat) => ({
    ...cat,
    items: cat.items.map((item) => ({
      ...item,
      categoryName: cat.name,
      categorySlug: cat.slug,
      imageUrl: item.imageUrl || (VERIFIED_DISH_PHOTOS as any)[item.slug] || '',
    })),
  }));
}

function findCatalogItemById(rawId: string): any {
  for (const cat of DEFAULT_MENU_CATEGORIES) {
    for (const item of cat.items) {
      if (String(item.id) === rawId || item.slug === rawId) {
        return item;
      }
    }
  }
  return null;
}

export async function apiRequest(
  url: string,
  options: any = {},
): Promise<any> {
  const method = String(options.method || 'GET').toUpperCase();
  const payload: any =
    options.body && typeof options.body === 'object' ? options.body : {};
  const cleanPath = String(url || '').split('?')[0];

  // 1. Place New Order -> Resolve item names & prices from defaultCatalog + Save to RTDB + WhatsApp URL
  if (cleanPath === '/api/orders' && method === 'POST') {
    const rawItems = Array.isArray(payload.items) ? payload.items : [];
    const orderNumber =
      String(payload.orderNumber || '').trim().toUpperCase() || generateCafeOrderId();
    const numericId = Date.now();

    const items = rawItems.map((entry: any, idx: number) => {
      const it = entry && typeof entry === 'object' ? entry : {};
      const nestedFood =
        it.foodItem && typeof it.foodItem === 'object'
          ? it.foodItem
          : it.item && typeof it.item === 'object'
            ? it.item
            : {};
      const nestedOpt =
        it.selectedOption && typeof it.selectedOption === 'object'
          ? it.selectedOption
          : it.option && typeof it.option === 'object'
            ? it.option
            : {};

      const rawFoodId = String(
        it.foodItemId ?? nestedFood.id ?? it.itemId ?? it.id ?? '',
      ).trim();
      const catalogItem = rawFoodId ? findCatalogItemById(rawFoodId) : null;

      const quantity = Math.max(1, Number(it.quantity ?? it.qty ?? 1) || 1);

      const rawOptionId = it.optionId ?? nestedOpt.id;
      const matchedOpt: any =
        catalogItem && rawOptionId !== undefined && rawOptionId !== null
          ? (catalogItem.options || []).find(
              (o: any) => String(o.id) === String(rawOptionId),
            ) || {}
          : {};

      const basePrice =
        Number(
          it.unitPrice ??
            it.price ??
            nestedFood.price ??
            catalogItem?.price ??
            0,
        ) || 0;

      const optionPrice = Number(nestedOpt.price ?? matchedOpt.price ?? 0) || 0;
      const optionDelta =
        Number(nestedOpt.priceDelta ?? matchedOpt.priceDelta ?? 0) || 0;

      let unitPrice = optionPrice > 0 ? optionPrice : basePrice + optionDelta;
      const rawLineTotal = Number(it.lineTotal ?? it.total ?? 0) || 0;
      if (unitPrice <= 0 && rawLineTotal > 0) {
        unitPrice = rawLineTotal / quantity;
      }

      const foodName = String(
        it.foodName ??
          it.itemName ??
          it.name ??
          nestedFood.name ??
          catalogItem?.name ??
          'Menu Item',
      ).trim();

      const optionLabel = String(
        it.optionLabel ?? nestedOpt.label ?? matchedOpt.label ?? '',
      ).trim();

      return {
        id: Number(it.id) || idx + 1,
        orderId: numericId,
        foodItemId: Number(rawFoodId) || catalogItem?.id || idx + 1,
        foodName,
        optionLabel,
        unitPrice,
        quantity,
        lineTotal: rawLineTotal > 0 ? rawLineTotal : unitPrice * quantity,
      };
    });

    const computedSubtotal = items.reduce(
      (sum: number, i: any) => sum + i.lineTotal,
      0,
    );
    const subtotal =
      Number(payload.subtotal ?? payload.subTotal) || computedSubtotal;
    const discountAmount =
      Number(payload.discountAmount ?? payload.discount) || 0;
    const loyaltyPointsRedeemed =
      Number(payload.loyaltyPointsRedeemed ?? payload.pointsRedeemed) ||
      discountAmount ||
      0;

    const explicitTotal =
      payload.totalAmount ?? payload.finalTotal ?? payload.grandTotal;
    const totalAmount =
      explicitTotal !== undefined && Number(explicitTotal) > 0
        ? Number(explicitTotal)
        : Math.max(0, subtotal - discountAmount);

    const rawType = String(payload.orderType || 'dine_in');
    const orderType: 'dine_in' | 'takeaway' | 'delivery' =
      rawType === 'takeaway' || rawType === 'delivery' ? rawType : 'dine_in';

    const tableNumber = String(payload.tableNumber || payload.table || '').trim();
    const nowIso = new Date().toISOString();

    const newOrder: any = {
      id: numericId,
      orderNumber,
      customerId: null,
      customerName: String(payload.customerName || 'Guest Customer').trim(),
      customerPhone: String(payload.customerPhone || '').trim(),
      orderType,
      tableNumber,
      table: tableNumber,
      deliveryAddress: String(payload.deliveryAddress || '').trim(),
      specialInstructions: String(payload.specialInstructions || '').trim(),
      subtotal,
      discountAmount,
      loyaltyPointsRedeemed,
      totalAmount,
      paymentMethod: 'Pay at Counter',
      paymentStatus: 'Unpaid',
      orderStatus: 'Order Received',
      loyaltyPointsCredited: Boolean(payload.customerPhone),
      whatsappOptIn: payload.whatsappOptIn !== false,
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

    let loyaltyResult: any = null;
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
    };
  }

  // 2. Get Orders List from Firebase RTDB
  if (cleanPath === '/api/orders' && method === 'GET') {
    const snap = await get(ref(rtdb, 'orders'));
    const list: any[] = [];
    if (snap.exists() && snap.val() && typeof snap.val() === 'object') {
      for (const [k, v] of Object.entries(snap.val())) {
        const normalized = normalizeRtdbOrder(v, k);
        if (normalized) list.push(normalized);
      }
      list.sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
    }
    return { orders: list };
  }

  // 3. Clear All Orders
  if (cleanPath === '/api/orders' && method === 'DELETE') {
    await clearOrdersInRtdb();
    return { success: true };
  }

  // 4. Update Single Order Status / Delay / Payment
  const orderMatch = cleanPath.match(
    /^\/api\/orders\/([^/]+)(?:\/(status|delay|payment))?$/,
  );
  if (
    orderMatch &&
    (method === 'PATCH' || method === 'PUT' || method === 'POST')
  ) {
    const targetId = decodeURIComponent(orderMatch[1]);
    const found = await findOrderInRtdb(targetId);
    if (found) {
      const updatedOrder: any = {
        ...found.order,
        orderStatus: payload.orderStatus || found.order.orderStatus,
        paymentStatus:
          payload.paymentStatus === 'Paid' || payload.paymentStatus === 'Unpaid'
            ? payload.paymentStatus
            : found.order.paymentStatus,
        delayMinutes:
          typeof payload.delayMinutes === 'number'
            ? payload.delayMinutes
            : found.order.delayMinutes,
        rejectionReason:
          typeof payload.rejectionReason === 'string'
            ? payload.rejectionReason
            : found.order.rejectionReason,
        updatedAt: new Date().toISOString(),
      };
      await saveOrderToRtdb(updatedOrder);
      return { order: updatedOrder, success: true };
    }
    return { success: true };
  }

  // 5. Delete Single Order
  if (orderMatch && method === 'DELETE') {
    const targetId = decodeURIComponent(orderMatch[1]);
    const found = await findOrderInRtdb(targetId);
    if (found) {
      await remove(ref(rtdb, `orders/${found.rtdbKey}`));
    }
    return { success: true };
  }

  // 6. Save / Get Feedback from Firebase RTDB
  if (cleanPath.includes('/feedback')) {
    if (method === 'POST') {
      const id = `fb-${Date.now()}`;
      const entry = {
        id,
        ...payload,
        createdAt: new Date().toISOString(),
      };
      await set(ref(rtdb, `feedback/${id}`), entry);
      return { feedback: entry, success: true };
    }
    const snap = await get(ref(rtdb, 'feedback')).catch(() => null);
    const feedback =
      snap && snap.exists() && snap.val() && typeof snap.val() === 'object'
        ? Object.values(snap.val())
        : [];
    return { feedback, items: feedback, success: true };
  }

  // 7. Save Settings / Tracking / Geofence to Firebase RTDB
  if (
    cleanPath.includes('/settings') &&
    (method === 'POST' || method === 'PUT' || method === 'PATCH')
  ) {
    if (
      payload.trackingStages ||
      typeof payload.geoCheckEnabled === 'boolean' ||
      typeof payload.gpsEnabled === 'boolean'
    ) {
      await saveCafeConfigToRtdb({
        gpsEnabled: Boolean(payload.gpsEnabled ?? payload.geoCheckEnabled),
        geoCheckEnabled: Boolean(payload.geoCheckEnabled ?? payload.gpsEnabled),
        cafeLatitude: Number(payload.cafeLatitude) || 0,
        cafeLongitude: Number(payload.cafeLongitude) || 0,
        geoRadiusMeters: Number(payload.geoRadiusMeters) || 80,
        trackingStages: payload.trackingStages || {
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
    return { success: true, settings: { ...DEFAULT_PUBLIC_SETTINGS, ...payload } };
  }

  // 8. Admin Loyalty Adjustment
  if (cleanPath.includes('/loyalty') && method === 'POST') {
    const account = await adjustLoyaltyPointsInRtdb({
      phone: String(payload.phone || ''),
      name: payload.name ? String(payload.name) : undefined,
      pointsDelta: Number(payload.pointsDelta ?? payload.delta ?? 0),
      reason: String(payload.reason || 'Admin adjustment'),
    });
    return { account, success: true };
  }

  // 9. Admin / Public Menu, Categories, Gallery, Customers & Dashboard Data
  const categories = getCatalogCategories();
  const items = getAllCatalogItems();
  const gallery = DEFAULT_GALLERY_IMAGES.map((g) => ({
    ...g,
    createdAt: new Date().toISOString(),
  }));

  if (cleanPath.includes('/categories')) {
    return {
      categories,
      category: { id: Date.now(), ...payload },
      success: true,
    };
  }

  if (cleanPath.includes('/items') || cleanPath.includes('/menu')) {
    return {
      categories,
      items,
      item: { id: Date.now(), options: [], ...payload },
      success: true,
    };
  }

  if (cleanPath.includes('/gallery')) {
    return {
      gallery,
      images: gallery,
      image: { id: Date.now(), ...payload },
      success: true,
    };
  }

  // Safe default payload containing expected arrays so no admin tab crashes with undefined[0]
  return {
    success: true,
    ok: true,
    categories,
    items,
    gallery,
    orders: [],
    customers: [],
    feedback: [],
    contactMessages: [],
    notificationLogs: [],
    loyaltyTransactions: [],
    settings: { ...DEFAULT_PUBLIC_SETTINGS },
    wifi: { ...DEFAULT_WIFI_SETTINGS },
    instagramCard: { ...DEFAULT_INSTAGRAM_CARD_SETTINGS },
  };
}
