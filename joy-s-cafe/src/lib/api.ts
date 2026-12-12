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

const LOCAL_SETTINGS_CACHE_KEY = 'joys_cafe_saved_settings_v1';
const LOCAL_WIFI_CACHE_KEY = 'joys_cafe_saved_wifi_v1';
const LOCAL_INSTA_CACHE_KEY = 'joys_cafe_saved_insta_v1';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function readLocalJson(key: string): Record<string, any> {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalJson(key: string, patch: Record<string, any>): void {
  try {
    const prev = readLocalJson(key);
    localStorage.setItem(key, JSON.stringify({ ...prev, ...patch }));
  } catch {
    // Ignore storage restrictions
  }
}

function stripUndefinedDeep(val: any): any {
  if (Array.isArray(val)) return val.map(stripUndefinedDeep);
  if (val && typeof val === 'object') {
    const out: any = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) out[k] = stripUndefinedDeep(v);
    }
    return out;
  }
  return val;
}

function compressFileToDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const rawResult = String(reader.result || '');
      const img = new Image();
      img.onload = () => {
        const maxDim = 640;
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.76));
        } else {
          resolve(rawResult);
        }
      };
      img.onerror = () => resolve(rawResult);
      img.src = rawResult;
    };
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
}

function buildDefaultCatalogState() {
  const categories = DEFAULT_MENU_CATEGORIES.map((cat, idx) => ({
    id: Number(cat.id) || idx + 1,
    name: cat.name,
    slug: cat.slug,
    description: cat.description || '',
    displayOrder: Number(cat.displayOrder) || idx + 1,
    isActive: cat.isActive !== false,
  }));

  const items: any[] = [];
  for (const cat of DEFAULT_MENU_CATEGORIES) {
    for (const item of cat.items) {
      items.push({
        ...item,
        id: Number(item.id) || Date.now() + items.length,
        categoryId: Number(item.categoryId || cat.id),
        categoryName: cat.name,
        categorySlug: cat.slug,
        imageUrl: item.imageUrl || (VERIFIED_DISH_PHOTOS as any)[item.slug] || '',
        options: Array.isArray(item.options) ? item.options : [],
        isAvailable: item.isAvailable !== false,
        isFeatured: Boolean(item.isFeatured),
        isRecommended: Boolean(item.isRecommended),
      });
    }
  }

  const gallery = DEFAULT_GALLERY_IMAGES.map((g, idx) => ({
    ...g,
    id: Number(g.id) || idx + 1,
    category: (g as any).category || 'Cafe Interior',
    sortOrder: Number((g as any).sortOrder) || idx + 1,
    isActive: (g as any).isActive !== false,
    createdAt: new Date().toISOString(),
  }));

  return { categories, items, gallery };
}

async function resolveCatalogFromRtdb(): Promise<{
  categories: any[];
  items: any[];
  gallery: any[];
}> {
  const defaults = buildDefaultCatalogState();
  try {
    const snap = await get(ref(rtdb, 'catalog'));
    if (!snap.exists() || !snap.val() || typeof snap.val() !== 'object') {
      await set(ref(rtdb, 'catalog'), stripUndefinedDeep(defaults)).catch(() => {});
      return defaults;
    }

    const val = snap.val();
    const rawCats = Array.isArray(val.categories)
      ? val.categories.filter(Boolean)
      : val.categories && typeof val.categories === 'object'
        ? Object.values(val.categories)
        : defaults.categories;

    const rawItems = Array.isArray(val.items)
      ? val.items.filter(Boolean)
      : val.items && typeof val.items === 'object'
        ? Object.values(val.items)
        : defaults.items;

    const rawGallery = Array.isArray(val.gallery)
      ? val.gallery.filter(Boolean)
      : val.gallery && typeof val.gallery === 'object'
        ? Object.values(val.gallery)
        : defaults.gallery;

    const catById = new Map<number, any>();
    for (const c of rawCats) {
      catById.set(Number(c.id), c);
    }

    const normalizedItems = rawItems.map((it: any) => {
      const cat = catById.get(Number(it.categoryId));
      return {
        ...it,
        id: Number(it.id),
        categoryId: Number(it.categoryId),
        categoryName: cat?.name || it.categoryName || 'Menu',
        categorySlug: cat?.slug || it.categorySlug || 'menu',
        options: Array.isArray(it.options) ? it.options : [],
        isAvailable: it.isAvailable !== false,
      };
    });

    const categoriesWithItems = rawCats.map((cat: any) => ({
      ...cat,
      id: Number(cat.id),
      isActive: cat.isActive !== false,
      items: normalizedItems.filter((it: any) => Number(it.categoryId) === Number(cat.id)),
    }));

    const normalizedGallery = rawGallery
      .map((g: any, idx: number) => ({
        ...g,
        id: Number(g.id) || idx + 1,
        category: String(g.category || 'Cafe Interior'),
        sortOrder: Number(g.sortOrder) || idx + 1,
        isActive: g.isActive !== false,
      }))
      .sort((a: any, b: any) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0));

    return {
      categories: categoriesWithItems,
      items: normalizedItems,
      gallery: normalizedGallery,
    };
  } catch {
    const fallbackItems = defaults.items;
    const fallbackCats = defaults.categories.map((c) => ({
      ...c,
      items: fallbackItems.filter((it) => Number(it.categoryId) === Number(c.id)),
    }));
    return {
      categories: fallbackCats,
      items: fallbackItems,
      gallery: defaults.gallery,
    };
  }
}

async function saveCatalogToRtdb(data: {
  categories: any[];
  items: any[];
  gallery: any[];
}) {
  const cleanCategories = data.categories.map(({ items: _omit, ...rest }) => rest);
  await set(
    ref(rtdb, 'catalog'),
    stripUndefinedDeep({
      categories: cleanCategories,
      items: data.items,
      gallery: data.gallery,
    }),
  );
}

async function findCatalogItemById(rawId: string): Promise<any> {
  const { items } = await resolveCatalogFromRtdb();
  return (
    items.find((item: any) => String(item.id) === rawId || item.slug === rawId) || null
  );
}

async function resolveSavedWifiSettings(): Promise<any> {
  const cached = readLocalJson(LOCAL_WIFI_CACHE_KEY);
  let rtdbWifi: any = {};
  try {
    const snap = await get(ref(rtdb, 'settings/wifi'));
    if (snap.exists() && snap.val() && typeof snap.val() === 'object') {
      rtdbWifi = snap.val();
      writeLocalJson(LOCAL_WIFI_CACHE_KEY, rtdbWifi);
    }
  } catch {}
  const merged = {
    ...DEFAULT_WIFI_SETTINGS,
    ...cached,
    ...rtdbWifi,
  };
  return {
    ...merged,
    ssid: String(merged.ssid || DEFAULT_WIFI_SETTINGS.ssid || "JOY'S CAFE Guest Wi-Fi"),
    password: String(merged.password ?? DEFAULT_WIFI_SETTINGS.password ?? ''),
    securityType: String(merged.securityType || DEFAULT_WIFI_SETTINGS.securityType || 'WPA'),
    isEnabled: typeof merged.isEnabled === 'boolean' ? merged.isEnabled : true,
    qrVersion: Number(merged.qrVersion) || 1,
  };
}

async function resolveSavedInstagramSettings(): Promise<any> {
  const cached = readLocalJson(LOCAL_INSTA_CACHE_KEY);
  let rtdbInsta: any = {};
  try {
    const snap = await get(ref(rtdb, 'settings/instagramCard'));
    if (snap.exists() && snap.val() && typeof snap.val() === 'object') {
      rtdbInsta = snap.val();
      writeLocalJson(LOCAL_INSTA_CACHE_KEY, rtdbInsta);
    }
  } catch {}
  const base: any = DEFAULT_INSTAGRAM_CARD_SETTINGS || {};
  const merged: any = {
    ...base,
    ...cached,
    ...rtdbInsta,
  };
  return {
    ...merged,
    handle: String(merged.handle ?? base.handle ?? '@joyscafe'),
    instagramUrl: String(merged.instagramUrl ?? base.instagramUrl ?? 'https://instagram.com'),
    profileUrl: String(merged.profileUrl ?? merged.instagramUrl ?? base.profileUrl ?? 'https://instagram.com'),
    headline: String(merged.headline ?? base.headline ?? "Follow JOY'S CAFE on Instagram"),
    subtitle: String(merged.subtitle ?? base.subtitle ?? 'Scan to follow us for daily specials!'),
    ctaText: String(merged.ctaText ?? base.ctaText ?? 'Follow Us'),
    qrUrl: String(merged.qrUrl ?? merged.instagramUrl ?? base.qrUrl ?? 'https://instagram.com'),
    isEnabled: typeof merged.isEnabled === 'boolean' ? merged.isEnabled : true,
    qrVersion: Number(merged.qrVersion) || 1,
  };
}

async function resolveSavedWhatsappSettings(): Promise<{
  cafeName: string;
  ownerWhatsapp: string;
  fullSettings: any;
}> {
  const cached = readLocalJson(LOCAL_SETTINGS_CACHE_KEY);
  let rtdbSaved: any = {};
  try {
    const snap = await get(ref(rtdb, 'settings'));
    if (snap.exists() && snap.val() && typeof snap.val() === 'object') {
      rtdbSaved = snap.val();
      writeLocalJson(LOCAL_SETTINGS_CACHE_KEY, rtdbSaved);
    }
  } catch {}

  const saved: any = {
    ...cached,
    ...rtdbSaved,
  };

  const rawCc = String(saved.waOwnerCountryCode || '+91').replace(/\D/g, '') || '91';
  let rawNum = String(
    saved.waOwnerNumber ||
      saved.ownerWhatsappNumber ||
      saved.whatsappNumber ||
      DEFAULT_PUBLIC_SETTINGS.whatsappNumber ||
      '8376990095',
  ).replace(/\D/g, '');

  if (rawNum.startsWith(rawCc) && rawNum.length > 10) {
    rawNum = rawNum.slice(rawCc.length);
  }
  rawNum = rawNum.replace(/^0+/, '');

  const localDigits = rawNum || '8376990095';
  const ownerWhatsapp = `${rawCc}${localDigits}`;
  const formattedDisplay = `+${rawCc} ${localDigits}`;
  const wifi = await resolveSavedWifiSettings();
  const instagramCard = await resolveSavedInstagramSettings();

  const fullSettings = {
    ...DEFAULT_PUBLIC_SETTINGS,
    ...saved,
    wifi,
    instagramCard,
    whatsappNumber: formattedDisplay,
    waOwnerCountryCode: `+${rawCc}`,
    waOwnerNumber: localDigits,
    waOwnerDisplay: formattedDisplay,
    waOwnerE164: ownerWhatsapp,
    loyaltyRewards: Array.isArray(saved.loyaltyRewards) ? saved.loyaltyRewards : [],
    contactNumber: String(saved.contactNumber || DEFAULT_PUBLIC_SETTINGS.contactNumber || ''),
    address: String(saved.address || DEFAULT_PUBLIC_SETTINGS.address || ''),
    openingHours: String(saved.openingHours || DEFAULT_PUBLIC_SETTINGS.openingHours || ''),
    snacksTiming: String(saved.snacksTiming || DEFAULT_PUBLIC_SETTINGS.snacksTiming || ''),
    pauseMessage: String(saved.pauseMessage || DEFAULT_PUBLIC_SETTINGS.pauseMessage || ''),
  };

  return {
    cafeName: String(fullSettings.cafeName || "JOY'S CAFE"),
    ownerWhatsapp,
    fullSettings,
  };
}

export async function apiRequest(
  url: string,
  options: any = {},
): Promise<any> {
  const method = String(options.method || 'GET').toUpperCase();
  const isFormData =
    typeof FormData !== 'undefined' && options.body instanceof FormData;
  const payload: any =
    !isFormData && options.body && typeof options.body === 'object'
      ? options.body
      : {};
  const cleanPath = String(url || '').split('?')[0];

  if (cleanPath.includes('/upload') && method === 'POST') {
    if (isFormData) {
      const form = options.body as FormData;
      const fileEntry =
        form.get('file') ||
        form.get('image') ||
        form.get('photo') ||
        Array.from(form.values()).find((v) => v instanceof File);

      if (fileEntry instanceof File) {
        const compressedDataUrl = await compressFileToDataUrl(fileEntry);
        return {
          imageUrl: compressedDataUrl,
          url: compressedDataUrl,
          fileUrl: compressedDataUrl,
          ok: true,
          success: true,
        };
      }
    }

    if (typeof File !== 'undefined' && options.body instanceof File) {
      const compressedDataUrl = await compressFileToDataUrl(options.body);
      return {
        imageUrl: compressedDataUrl,
        url: compressedDataUrl,
        fileUrl: compressedDataUrl,
        ok: true,
        success: true,
      };
    }

    const imageUrl = String(
      payload.dataUrl || payload.imageUrl || payload.url || payload.fileUrl || '',
    );
    return {
      imageUrl,
      url: imageUrl,
      fileUrl: imageUrl,
      ok: true,
      success: true,
    };
  }

  if (cleanPath === '/api/orders' && method === 'POST') {
    const rawItems = Array.isArray(payload.items) ? payload.items : [];
    const orderNumber =
      String(payload.orderNumber || '').trim().toUpperCase() || generateCafeOrderId();
    const numericId = Date.now();

    const items = await Promise.all(
      rawItems.map(async (entry: any, idx: number) => {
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
        const catalogItem = rawFoodId ? await findCatalogItemById(rawFoodId) : null;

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
      }),
    );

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

    const { cafeName, ownerWhatsapp } = await resolveSavedWhatsappSettings();
    const whatsappUrl = buildDirectWhatsappOrderUrl(
      cafeName,
      ownerWhatsapp,
      newOrder,
    );

    return {
      order: newOrder,
      whatsappUrl,
      whatsappLink: whatsappUrl,
      loyalty: loyaltyResult,
    };
  }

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

  if (cleanPath === '/api/orders' && method === 'DELETE') {
    await clearOrdersInRtdb();
    return { success: true };
  }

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

  if (orderMatch && method === 'DELETE') {
    const targetId = decodeURIComponent(orderMatch[1]);
    const found = await findOrderInRtdb(targetId);
    if (found) {
      await remove(ref(rtdb, `orders/${found.rtdbKey}`));
    }
    return { success: true };
  }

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

  if (cleanPath.includes('/contact') || cleanPath.includes('/messages')) {
    if (method === 'POST') {
      const id = `msg-${Date.now()}`;
      const entry = {
        id,
        name: String(payload.name || 'Guest'),
        email: String(payload.email || ''),
        phone: String(payload.phone || ''),
        subject: String(payload.subject || 'Cafe Inquiry'),
        message: String(payload.message || ''),
        isRead: false,
        createdAt: new Date().toISOString(),
      };
      await set(ref(rtdb, `contactMessages/${id}`), entry).catch(() => {});
      return { message: entry, contactMessage: entry, ok: true, success: true };
    }
    const snap = await get(ref(rtdb, 'contactMessages')).catch(() => null);
    const messages =
      snap && snap.exists() && snap.val() && typeof snap.val() === 'object'
        ? Object.values(snap.val())
        : [];
    return {
      messages,
      contactMessages: messages,
      items: messages,
      ok: true,
      success: true,
    };
  }

  if (cleanPath.includes('/wifi')) {
    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      const prevWifi = await resolveSavedWifiSettings();
      const nextVersion = payload.regenerateQr
        ? (Number(prevWifi.qrVersion) || 1) + 1
        : Number(payload.qrVersion ?? prevWifi.qrVersion) || 1;
      const wifiPatch = {
        ...prevWifi,
        ...payload,
        qrVersion: nextVersion,
        updatedAt: new Date().toISOString(),
      };
      writeLocalJson(LOCAL_WIFI_CACHE_KEY, wifiPatch);
      await set(ref(rtdb, 'settings/wifi'), wifiPatch).catch(() => {});
      return {
        ok: true,
        success: true,
        wifi: wifiPatch,
        message: 'Wi-Fi settings saved and published to customer website!',
      };
    }
    const wifi = await resolveSavedWifiSettings();
    return {
      ok: true,
      success: true,
      wifi,
    };
  }

  if (cleanPath.includes('/instagram')) {
    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      const prevInsta = await resolveSavedInstagramSettings();
      const nextVersion = payload.regenerateQr
        ? (Number(prevInsta.qrVersion) || 1) + 1
        : Number(payload.qrVersion ?? prevInsta.qrVersion) || 1;
      const instaPatch = {
        ...prevInsta,
        ...payload,
        qrVersion: nextVersion,
        updatedAt: new Date().toISOString(),
      };
      writeLocalJson(LOCAL_INSTA_CACHE_KEY, instaPatch);
      await set(ref(rtdb, 'settings/instagramCard'), instaPatch).catch(() => {});
      return {
        ok: true,
        success: true,
        instagramCard: instaPatch,
        settings: instaPatch,
        message: 'Instagram Card settings saved!',
      };
    }
    const instagramCard = await resolveSavedInstagramSettings();
    return {
      ok: true,
      success: true,
      instagramCard,
      settings: instagramCard,
    };
  }

  if (
    (cleanPath.includes('/settings') || cleanPath.includes('/whatsapp')) &&
    (method === 'POST' || method === 'PUT' || method === 'PATCH')
  ) {
    const rawCc =
      String(payload.waOwnerCountryCode ?? payload.countryCode ?? '+91').replace(/\D/g, '') ||
      '91';
    let rawPhone = String(
      payload.waOwnerNumber ??
        payload.whatsappNumber ??
        payload.ownerWhatsappNumber ??
        payload.phone ??
        payload.number ??
        '',
    ).replace(/\D/g, '');

    if (rawPhone.startsWith(rawCc) && rawNumLengthValid(rawPhone)) {
      rawPhone = rawPhone.slice(rawCc.length);
    }
    rawPhone = rawPhone.replace(/^0+/, '');

    const settingsPatch: any = {
      ...payload,
      updatedAt: new Date().toISOString(),
    };

    if (rawPhone) {
      settingsPatch.waOwnerCountryCode = `+${rawCc}`;
      settingsPatch.waOwnerNumber = rawPhone;
      settingsPatch.waOwnerDisplay = `+${rawCc} ${rawPhone}`;
      settingsPatch.waOwnerE164 = `${rawCc}${rawPhone}`;
      settingsPatch.whatsappNumber = `+${rawCc} ${rawPhone}`;
    }

    writeLocalJson(LOCAL_SETTINGS_CACHE_KEY, settingsPatch);

    await update(ref(rtdb, 'settings'), settingsPatch).catch(async () => {
      const existing = readLocalJson(LOCAL_SETTINGS_CACHE_KEY);
      await set(ref(rtdb, 'settings'), { ...existing, ...settingsPatch }).catch(() => {});
    });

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
      }).catch(() => {});
    }

    const { fullSettings, ownerWhatsapp } = await resolveSavedWhatsappSettings();
    const testWhatsappUrl = `https://wa.me/${ownerWhatsapp}?text=${encodeURIComponent(
      `Hello! Test order alert from ${fullSettings.cafeName || "JOY'S CAFE"} Admin Panel.`,
    )}`;

    return {
      ok: true,
      success: true,
      settings: fullSettings,
      whatsappUrl: testWhatsappUrl,
      recipientPhone: fullSettings.waOwnerDisplay,
      message: `Saved & opening pre-filled WhatsApp message for ${fullSettings.waOwnerDisplay}.`,
    };
  }

  if (cleanPath.includes('/loyalty') && method === 'POST') {
    const account = await adjustLoyaltyPointsInRtdb({
      phone: String(payload.phone || ''),
      name: payload.name ? String(payload.name) : undefined,
      pointsDelta: Number(payload.pointsDelta ?? payload.delta ?? 0),
      reason: String(payload.reason || 'Admin adjustment'),
    });
    return { account, success: true };
  }

  const catalog = await resolveCatalogFromRtdb();
  const { fullSettings } = await resolveSavedWhatsappSettings();
  const wifi = await resolveSavedWifiSettings();
  const instagramCard = await resolveSavedInstagramSettings();

  if (cleanPath.includes('/categories')) {
    const catIdMatch = cleanPath.match(/\/categories\/([^/]+)$/);
    const targetId = catIdMatch ? Number(decodeURIComponent(catIdMatch[1])) : null;

    if (method === 'POST') {
      const newCat = {
        id: Date.now(),
        name: String(payload.name || 'New Category').trim(),
        slug:
          String(payload.slug || payload.name || 'category')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-') || `cat-${Date.now()}`,
        description: String(payload.description || ''),
        displayOrder: Number(payload.displayOrder) || catalog.categories.length + 1,
        isActive: payload.isActive !== false,
      };
      const nextCategories = [...catalog.categories, newCat];
      await saveCatalogToRtdb({
        categories: nextCategories,
        items: catalog.items,
        gallery: catalog.gallery,
      });
      const updated = await resolveCatalogFromRtdb();
      return { categories: updated.categories, category: newCat, ok: true, success: true };
    }

    if ((method === 'PUT' || method === 'PATCH') && targetId) {
      const nextCategories = catalog.categories.map((c: any) =>
        Number(c.id) === targetId ? { ...c, ...payload, id: targetId } : c,
      );
      await saveCatalogToRtdb({
        categories: nextCategories,
        items: catalog.items,
        gallery: catalog.gallery,
      });
      const updated = await resolveCatalogFromRtdb();
      return { categories: updated.categories, ok: true, success: true };
    }

    if (method === 'DELETE' && targetId) {
      const nextCategories = catalog.categories.filter((c: any) => Number(c.id) !== targetId);
      const nextItems = catalog.items.filter((it: any) => Number(it.categoryId) !== targetId);
      await saveCatalogToRtdb({
        categories: nextCategories,
        items: nextItems,
        gallery: catalog.gallery,
      });
      const updated = await resolveCatalogFromRtdb();
      return { categories: updated.categories, items: updated.items, ok: true, success: true };
    }

    return { categories: catalog.categories, ok: true, success: true };
  }

  if (cleanPath.includes('/items') || cleanPath.includes('/menu')) {
    const itemIdMatch = cleanPath.match(/\/(?:items|menu)\/([^/]+)$/);
    const targetId = itemIdMatch ? Number(decodeURIComponent(itemIdMatch[1])) : null;

    if (method === 'POST') {
      const catId = Number(payload.categoryId) || Number(catalog.categories[0]?.id) || 1;
      const matchedCat = catalog.categories.find((c: any) => Number(c.id) === catId);
      const newItem = {
        ...payload,
        id: Date.now(),
        categoryId: catId,
        categoryName: matchedCat?.name || 'Menu',
        categorySlug: matchedCat?.slug || 'menu',
        name: String(payload.name || 'New Dish').trim(),
        slug:
          String(payload.slug || payload.name || 'dish')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-') + `-${Date.now().toString(36)}`,
        description: String(payload.description || ''),
        price: Number(payload.price) || 0,
        vegType: payload.vegType || 'veg',
        imageUrl: String(payload.imageUrl || ''),
        illustrationKey: String(payload.illustrationKey || ''),
        isAvailable: payload.isAvailable !== false,
        isFeatured: Boolean(payload.isFeatured),
        isRecommended: Boolean(payload.isRecommended),
        options: Array.isArray(payload.options)
          ? payload.options.map((o: any, i: number) => ({
              ...o,
              id: Number(o.id) || Date.now() + i + 1,
              price: Number(o.price ?? o.priceDelta) || 0,
              priceDelta: Number(o.priceDelta ?? o.price) || 0,
            }))
          : [],
      };
      const nextItems = [...catalog.items, newItem];
      await saveCatalogToRtdb({
        categories: catalog.categories,
        items: nextItems,
        gallery: catalog.gallery,
      });
      const updated = await resolveCatalogFromRtdb();
      return {
        categories: updated.categories,
        items: updated.items,
        item: newItem,
        ok: true,
        success: true,
      };
    }

    if ((method === 'PUT' || method === 'PATCH') && targetId) {
      const nextItems = catalog.items.map((it: any) => {
        if (Number(it.id) !== targetId) return it;
        const nextCatId = Number(payload.categoryId ?? it.categoryId);
        const matchedCat = catalog.categories.find((c: any) => Number(c.id) === nextCatId);
        return {
          ...it,
          ...payload,
          id: targetId,
          categoryId: nextCatId,
          categoryName: matchedCat?.name || it.categoryName,
          categorySlug: matchedCat?.slug || it.categorySlug,
          price: payload.price !== undefined ? Number(payload.price) : it.price,
          options: Array.isArray(payload.options) ? payload.options : it.options || [],
        };
      });
      await saveCatalogToRtdb({
        categories: catalog.categories,
        items: nextItems,
        gallery: catalog.gallery,
      });
      const updated = await resolveCatalogFromRtdb();
      return {
        categories: updated.categories,
        items: updated.items,
        ok: true,
        success: true,
      };
    }

    if (method === 'DELETE' && targetId) {
      const nextItems = catalog.items.filter((it: any) => Number(it.id) !== targetId);
      await saveCatalogToRtdb({
        categories: catalog.categories,
        items: nextItems,
        gallery: catalog.gallery,
      });
      const updated = await resolveCatalogFromRtdb();
      return {
        categories: updated.categories,
        items: updated.items,
        ok: true,
        success: true,
      };
    }

    return {
      categories: catalog.categories,
      items: catalog.items,
      ok: true,
      success: true,
    };
  }

  if (cleanPath.includes('/gallery')) {
    const galIdMatch = cleanPath.match(/\/gallery\/([^/]+)$/);
    const targetId = galIdMatch ? Number(decodeURIComponent(galIdMatch[1])) : null;

    if (method === 'POST') {
      const newImg = {
        id: Date.now(),
        title: String(payload.title || 'Cafe Photo').trim(),
        category: String(payload.category || 'Cafe Interior').trim(),
        caption: String(payload.caption || '').trim(),
        imageUrl: String(payload.imageUrl || '').trim(),
        sortOrder: Number(payload.sortOrder) || catalog.gallery.length + 1,
        isActive: payload.isActive !== false,
        createdAt: new Date().toISOString(),
      };
      const nextGallery = [newImg, ...catalog.gallery];
      await saveCatalogToRtdb({
        categories: catalog.categories,
        items: catalog.items,
        gallery: nextGallery,
      });
      const updated = await resolveCatalogFromRtdb();
      return {
        gallery: updated.gallery,
        images: updated.gallery,
        image: newImg,
        ok: true,
        success: true,
      };
    }

    if ((method === 'PUT' || method === 'PATCH') && targetId) {
      const nextGallery = catalog.gallery.map((g: any) =>
        Number(g.id) === targetId
          ? {
              ...g,
              ...payload,
              id: targetId,
              sortOrder:
                payload.sortOrder !== undefined ? Number(payload.sortOrder) : g.sortOrder,
              isActive:
                payload.isActive !== undefined ? Boolean(payload.isActive) : g.isActive,
            }
          : g,
      );
      await saveCatalogToRtdb({
        categories: catalog.categories,
        items: catalog.items,
        gallery: nextGallery,
      });
      const updated = await resolveCatalogFromRtdb();
      return {
        gallery: updated.gallery,
        images: updated.gallery,
        ok: true,
        success: true,
      };
    }

    if (method === 'DELETE' && targetId) {
      const nextGallery = catalog.gallery.filter((g: any) => Number(g.id) !== targetId);
      await saveCatalogToRtdb({
        categories: catalog.categories,
        items: catalog.items,
        gallery: nextGallery,
      });
      const updated = await resolveCatalogFromRtdb();
      return {
        gallery: updated.gallery,
        images: updated.gallery,
        ok: true,
        success: true,
      };
    }

    return {
      gallery: catalog.gallery,
      images: catalog.gallery,
      ok: true,
      success: true,
    };
  }

  return {
    success: true,
    ok: true,
    categories: catalog.categories,
    items: catalog.items,
    gallery: catalog.gallery,
    orders: [],
    customers: [],
    feedback: [],
    contactMessages: [],
    messages: [],
    notificationLogs: [],
    loyaltyTransactions: [],
    settings: fullSettings,
    wifi,
    instagramCard,
  };
}

function rawNumLengthValid(phone: string): boolean {
  return phone.length > 10;
}
