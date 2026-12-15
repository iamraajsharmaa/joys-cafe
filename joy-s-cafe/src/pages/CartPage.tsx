import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Lock,
  MapPin,
  Minus,
  Plus,
  QrCode,
  ShoppingBag,
  Trash2,
  Utensils,
} from 'lucide-react';
import { ApiError, apiRequest } from '../lib/api';
import {
  buildDirectWhatsappOrderUrl,
  generateCafeOrderId,
  getGpsEnabledFromRtdb,
  getOwnerWhatsappFromRtdb,
  normalizeLoyaltyPhone,
  saveOrderToRtdb,
} from '../lib/firebaseRtdb';
import {
  calculateDistanceMeters,
  formatCooldownMmSs,
  formatTableLabel,
  getRemainingOrderCooldownMs,
  recordOrderCooldownTimestamp,
  sanitizeTableValue,
} from '../lib/orderTracking';
import { DishVisual } from '../components/DishVisual';
import type {
  CartEntry,
  OrderRecord,
  PageRoute,
  PublicCafeSettings,
} from '../types';

interface CartPageProps {
  cart: CartEntry[];
  settings: PublicCafeSettings;
  scannedTable?: string;
  onUpdateQty: (key: string, quantity: number) => void;
  onRemoveItem: (key: string) => void;
  onClearCart: () => void;
  onOrderConfirmed: (order: OrderRecord, accessToken: string, whatsappOrderUrl?: string) => void;
  onNavigate: (page: PageRoute) => void;
}

const TABLE_OPTIONS = Array.from({ length: 15 }, (_, idx) => String(idx + 1));

interface GeoState {
  status: 'idle' | 'checking' | 'verified' | 'too_far' | 'error';
  distanceMeters: number | null;
  coords: { lat: number; lng: number } | null;
  message: string;
}

function openExternalLink(url: string) {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

export function CartPage({
  cart,
  settings,
  scannedTable = '',
  onUpdateQty,
  onRemoveItem,
  onClearCart,
  onOrderConfirmed,
  onNavigate,
}: CartPageProps) {
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [orderType, setOrderType] = useState<'dine_in' | 'takeaway' | 'delivery'>(
    scannedTable && settings.dineInEnabled
      ? 'dine_in'
      : settings.dineInEnabled
        ? 'dine_in'
        : 'takeaway',
  );
  const [tableNumber, setTableNumber] = useState(scannedTable);
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [specialInstructions, setSpecialInstructions] = useState('');
  const [placing, setPlacing] = useState(false);
  const [error, setError] = useState('');

  const [cooldownMs, setCooldownMs] = useState<number>(() => getRemainingOrderCooldownMs());

  const [geoState, setGeoState] = useState<GeoState>({
    status: 'idle',
    distanceMeters: null,
    coords: null,
    message: '',
  });

  useEffect(() => {
    if (scannedTable) {
      setTableNumber(scannedTable);
      if (settings.dineInEnabled) {
        setOrderType('dine_in');
      }
    }
  }, [scannedTable, settings.dineInEnabled]);

  useEffect(() => {
    const syncCooldown = () => {
      setCooldownMs(getRemainingOrderCooldownMs());
    };
    syncCooldown();
    const id = window.setInterval(syncCooldown, 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!settings.geoCheckEnabled) {
      setGeoState({
        status: 'idle',
        distanceMeters: null,
        coords: null,
        message: '',
      });
    }
  }, [settings.geoCheckEnabled]);

  const cartSignature = cart.map((c) => `${c.key}:${c.quantity}`).join('|');
  const idempotencyKeyRef = useRef<string>(
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `ord-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
  );

  useEffect(() => {
    idempotencyKeyRef.current =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `ord-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }, [cartSignature]);

  const subtotal = cart.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  const totalItems = cart.reduce((sum, item) => sum + item.quantity, 0);
  const finalTotal = subtotal;

  const verifyGeofencePosition = (): Promise<{
    ok: boolean;
    coords: { lat: number; lng: number } | null;
    errorMessage?: string;
  }> => {
    const radius = settings.geoRadiusMeters || 80;
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      const msg =
        "Ordering is only available inside Joy's Cafe. Location access is not supported on this browser.";
      setGeoState({
        status: 'error',
        distanceMeters: null,
        coords: null,
        message: msg,
      });
      return Promise.resolve({ ok: false, coords: null, errorMessage: msg });
    }

    setGeoState({
      status: 'checking',
      distanceMeters: null,
      coords: null,
      message: `Verifying you are within ${radius}m of ${settings.cafeName}...`,
    });

    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          const dist = calculateDistanceMeters(
            lat,
            lng,
            settings.cafeLatitude,
            settings.cafeLongitude,
          );
          if (dist <= radius) {
            setGeoState({
              status: 'verified',
              distanceMeters: dist,
              coords: { lat, lng },
              message: `In-cafe location verified (${dist}m from ${settings.cafeName}).`,
            });
            resolve({ ok: true, coords: { lat, lng } });
          } else {
            const msg = "Ordering is only available inside Joy's Cafe.";
            setGeoState({
              status: 'too_far',
              distanceMeters: dist,
              coords: { lat, lng },
              message: `${msg} (Detected ${dist}m away; allowed radius: ${radius}m.)`,
            });
            resolve({ ok: false, coords: { lat, lng }, errorMessage: msg });
          }
        },
        (geoErr) => {
          const msg =
            geoErr.code === geoErr.PERMISSION_DENIED
              ? "Ordering is only available inside Joy's Cafe. Please allow location access and try again."
              : "Ordering is only available inside Joy's Cafe. Unable to detect your GPS location right now.";
          setGeoState({
            status: 'error',
            distanceMeters: null,
            coords: null,
            message: msg,
          });
          resolve({ ok: false, coords: null, errorMessage: msg });
        },
        { enableHighAccuracy: true, timeout: 10_000, maximumAge: 15_000 },
      );
    });
  };

  const handleVerifyLocation = () => {
    void verifyGeofencePosition();
  };

  const handlePlaceOrder = async (e: FormEvent) => {
    e.preventDefault();
    if (placing) return;
    setError('');

    const currentCooldown = getRemainingOrderCooldownMs();
    if (currentCooldown > 0) {
      setCooldownMs(currentCooldown);
      setError(
        `Please wait ${formatCooldownMmSs(currentCooldown)} before placing another order.`,
      );
      return;
    }

    const trimmedName = customerName.trim();
    const rawPhoneTrimmed = customerPhone.trim();
    const phoneDigits = normalizeLoyaltyPhone(rawPhoneTrimmed);
    const lockedTableVal = sanitizeTableValue(scannedTable);
    const effectiveOrderType: 'dine_in' | 'takeaway' | 'delivery' = lockedTableVal
      ? 'dine_in'
      : orderType;
    const cleanTable = lockedTableVal || sanitizeTableValue(tableNumber);

    if (trimmedName.length < 2) {
      setError('Please enter your name to place your order.');
      return;
    }
    if (rawPhoneTrimmed && !phoneDigits) {
      setError('Please enter a valid 10-digit mobile number or leave it blank.');
      return;
    }
    if (effectiveOrderType === 'dine_in' && !cleanTable) {
      setError('Please select your Table Number (Tables 1 to 15) before ordering.');
      return;
    }
    if (effectiveOrderType === 'delivery' && deliveryAddress.trim().length < 5) {
      setError('Please enter your delivery address.');
      return;
    }

    setPlacing(true);
    try {
      const gpsLockActive = await Promise.race([
        getGpsEnabledFromRtdb(settings.geoCheckEnabled),
        new Promise<boolean>((resolve) =>
          window.setTimeout(() => resolve(settings.geoCheckEnabled), 2500),
        ),
      ]);

      let verifiedCoords: { lat: number; lng: number } | null = null;
      if (gpsLockActive) {
        const geoResult = await verifyGeofencePosition();
        if (!geoResult.ok || !geoResult.coords) {
          setError(geoResult.errorMessage || "Ordering is only available inside Joy's Cafe.");
          return;
        }
        verifiedCoords = geoResult.coords;
      }

      const liveOwnerWhatsapp = await Promise.race([
        getOwnerWhatsappFromRtdb(settings.whatsappNumber),
        new Promise<string>((resolve) =>
          window.setTimeout(() => resolve(settings.whatsappNumber), 2500),
        ),
      ]);

      let confirmedOrder: OrderRecord;
      let accessToken = '';
      let whatsappOrderUrl = '';

      try {
        const res = await apiRequest<{
          order: OrderRecord;
          accessToken: string;
          whatsappUrl?: string;
          whatsappOrderUrl?: string;
        }>('/api/orders', {
          method: 'POST',
          body: {
            customerName: trimmedName,
            customerPhone: phoneDigits,
            orderType: effectiveOrderType,
            tableNumber: effectiveOrderType === 'dine_in' ? cleanTable : '',
            deliveryAddress: effectiveOrderType === 'delivery' ? deliveryAddress.trim() : '',
            specialInstructions: specialInstructions.trim(),
            ...(verifiedCoords ? { customerLocation: verifiedCoords } : {}),
            whatsappOptIn: true,
            idempotencyKey: idempotencyKeyRef.current,
            items: cart.map((entry) => ({
              foodItemId: entry.foodItemId,
              optionId: entry.optionId,
              quantity: entry.quantity,
            })),
          },
        });

        confirmedOrder = res.order;
        accessToken = res.accessToken || '';
        whatsappOrderUrl = buildDirectWhatsappOrderUrl(
          settings.cafeName,
          liveOwnerWhatsapp || settings.whatsappNumber,
          res.order,
        );

        try {
          const savedOrderId = await Promise.race([
            saveOrderToRtdb(confirmedOrder),
            new Promise<string>((resolve) =>
              window.setTimeout(() => resolve(confirmedOrder.orderNumber), 5000),
            ),
          ]);
          if (savedOrderId && savedOrderId !== confirmedOrder.orderNumber) {
            confirmedOrder = { ...confirmedOrder, orderNumber: savedOrderId };
          }
        } catch {
          // Keep checkout seamless
        }
      } catch (apiErr) {
        if (apiErr instanceof ApiError && apiErr.status >= 400 && apiErr.status < 500) {
          throw apiErr;
        }

        const now = new Date().toISOString();
        const generatedOrderId = generateCafeOrderId();
        const fallbackOrder: OrderRecord = {
          id: Date.now(),
          orderNumber: generatedOrderId,
          customerId: null,
          customerName: trimmedName,
          customerPhone: phoneDigits,
          orderType: effectiveOrderType,
          tableNumber: effectiveOrderType === 'dine_in' ? cleanTable : '',
          table: effectiveOrderType === 'dine_in' ? formatTableLabel(cleanTable) : '',
          deliveryAddress: effectiveOrderType === 'delivery' ? deliveryAddress.trim() : '',
          specialInstructions: specialInstructions.trim(),
          subtotal,
          discountAmount: 0,
          loyaltyPointsRedeemed: 0,
          totalAmount: finalTotal,
          paymentMethod: 'Pay at Counter',
          paymentStatus: 'Unpaid',
          orderStatus: 'Order Received',
          delayMinutes: 0,
          loyaltyPointsCredited: false,
          whatsappOptIn: true,
          items: cart.map((entry, idx) => ({
            id: idx + 1,
            orderId: Date.now(),
            foodItemId: entry.foodItemId,
            foodName: entry.name,
            optionLabel: entry.optionLabel,
            unitPrice: entry.unitPrice,
            quantity: entry.quantity,
            lineTotal: entry.unitPrice * entry.quantity,
          })),
          statusHistory: [
            {
              status: 'Order Received',
              changedBy: trimmedName,
              note: cleanTable
                ? `Order placed from Table ${cleanTable} (Pay at Counter)`
                : 'Order placed via Guest Checkout (Pay at Counter)',
              timestamp: now,
            },
          ],
          createdAt: now,
          updatedAt: now,
        };

        try {
          await saveOrderToRtdb(fallbackOrder);
          confirmedOrder = fallbackOrder;
          whatsappOrderUrl = buildDirectWhatsappOrderUrl(
            settings.cafeName,
            liveOwnerWhatsapp || settings.whatsappNumber,
            fallbackOrder,
          );
        } catch {
          throw apiErr;
        }
      }

      recordOrderCooldownTimestamp();
      setCooldownMs(getRemainingOrderCooldownMs());

      onClearCart();
      onOrderConfirmed(confirmedOrder, accessToken, whatsappOrderUrl);

      if (whatsappOrderUrl) {
        openExternalLink(whatsappOrderUrl);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to place your order.');
    } finally {
      setPlacing(false);
    }
  };

  if (cart.length === 0) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-20 text-center space-y-5">
        <div className="w-16 h-16 rounded-2xl bg-white border border-[#711B2B]/15 mx-auto flex items-center justify-center">
          <ShoppingBag className="w-8 h-8 text-[#711B2B]" />
        </div>
        <h1 className="font-display text-3xl font-bold text-[#292323]">Your Cart is Empty</h1>
        <p className="text-sm text-[#292323]/70 max-w-md mx-auto">
          Browse our freshly prepared Dosas, Parathas, Combo Meals, Biryanis, and Beverages to start
          your order. No account or login needed!
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate('menu')}
            className="px-6 py-3 rounded-lg bg-[#711B2B] text-white text-sm font-semibold hover:bg-[#4B101C] transition-colors cursor-pointer"
          >
            Explore Menu
          </button>
          <button
            type="button"
            onClick={() => onNavigate('orders')}
            className="px-6 py-3 rounded-lg border border-[#711B2B]/25 bg-white text-[#711B2B] text-sm font-semibold hover:bg-[#FFF5E9] transition-colors cursor-pointer"
          >
            Track Existing Order
          </button>
        </div>
      </div>
    );
  }

  const isCooldownActive = cooldownMs > 0;
  const scannedTableLabel = formatTableLabel(scannedTable);
  const lockedTableVal = sanitizeTableValue(scannedTable);
  const effectiveOrderType: 'dine_in' | 'takeaway' | 'delivery' = lockedTableVal
    ? 'dine_in'
    : orderType;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold text-[#711B2B]">
            Fast Guest Checkout · Verified In-Cafe Ordering
          </p>
          <h1 className="font-display text-3xl sm:text-4xl font-bold text-[#292323] mt-1">
            Review &amp; Place Order
          </h1>
        </div>
        <div className="flex items-center gap-3">
          {scannedTableLabel && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#711B2B] text-white text-xs font-mono-num font-bold">
              <QrCode className="w-3.5 h-3.5 text-[#C7A36A]" />
              {scannedTableLabel}
            </span>
          )}
          <button
            type="button"
            onClick={() => onNavigate('menu')}
            className="text-sm font-semibold text-[#711B2B] hover:underline cursor-pointer"
          >
            + Add More Items
          </button>
        </div>
      </div>

      {settings.ordersPaused && (
        <div className="rounded-xl bg-amber-50 border border-amber-300 px-5 py-4 text-sm text-amber-950 flex items-start gap-3">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-amber-700" />
          <span>{settings.pauseMessage}</span>
        </div>
      )}

      {isCooldownActive && (
        <div className="rounded-xl bg-amber-50 border border-amber-300 px-5 py-4 text-sm text-amber-950 flex items-start gap-3">
          <Clock className="w-5 h-5 shrink-0 mt-0.5 text-amber-700" />
          <div>
            <p className="font-semibold">Order Cooldown Active (Anti-Spam Protection)</p>
            <p className="text-xs text-amber-900/85 mt-0.5">
              You recently placed an order. You can submit another order in{' '}
              <strong className="font-mono-num">{formatCooldownMmSs(cooldownMs)}</strong>.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left: Cart Items Summary */}
        <div className="lg:col-span-7 space-y-4">
          <div className="bg-white rounded-xl border border-[#711B2B]/12 divide-y divide-[#292323]/8">
            <div className="px-5 py-3.5 bg-[#FFF5E9]/60 flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-[#711B2B]">
                Order Summary ({totalItems} {totalItems === 1 ? 'Item' : 'Items'})
              </span>
              <span className="font-mono-num text-xs font-semibold text-[#292323]/70">
                Subtotal: ₹{subtotal}
              </span>
            </div>

            {cart.map((entry) => (
              <div key={entry.key} className="p-4 sm:p-5 flex items-center gap-4">
                <div className="w-20 h-16 rounded-lg overflow-hidden shrink-0 border border-[#711B2B]/10">
                  <DishVisual
                    name={entry.name}
                    illustrationKey={entry.illustrationKey}
                    imageUrl={entry.imageUrl}
                    vegType={entry.vegType}
                  />
                </div>

                <div className="flex-1 min-w-0">
                  <h3 className="font-display text-base sm:text-lg font-semibold text-[#292323] truncate">
                    {entry.name}
                  </h3>
                  {entry.optionLabel && (
                    <p className="text-xs text-[#711B2B] font-medium">{entry.optionLabel}</p>
                  )}
                  <p className="text-xs text-[#292323]/65 font-mono-num mt-0.5">
                    ₹{entry.unitPrice} each
                  </p>
                </div>

                <div className="flex items-center gap-1.5 border border-[#711B2B]/20 rounded-lg bg-[#FFF5E9]/60">
                  <button
                    type="button"
                    onClick={() => onUpdateQty(entry.key, entry.quantity - 1)}
                    aria-label={`Decrease quantity of ${entry.name}`}
                    className="p-1.5 text-[#711B2B] hover:bg-[#711B2B]/10 cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="w-6 text-center text-xs font-mono-num font-semibold">
                    {entry.quantity}
                  </span>
                  <button
                    type="button"
                    onClick={() => onUpdateQty(entry.key, entry.quantity + 1)}
                    aria-label={`Increase quantity of ${entry.name}`}
                    className="p-1.5 text-[#711B2B] hover:bg-[#711B2B]/10 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="text-right w-16 shrink-0">
                  <p className="font-mono-num font-bold text-sm text-[#292323]">
                    ₹{entry.unitPrice * entry.quantity}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => onRemoveItem(entry.key)}
                  aria-label={`Remove ${entry.name}`}
                  className="p-1.5 text-[#292323]/45 hover:text-red-700 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>

          <div className="bg-white rounded-xl border border-[#711B2B]/12 p-5 flex items-start gap-3.5">
            <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs sm:text-sm">
              <p className="font-semibold text-[#292323]">
                Pay at Counter · Automatic Live Preparation Tracking
              </p>
              <p className="text-[#292323]/70">
                No online payment or login required. Place your verified order directly as a guest
                and track live kitchen progress automatically with a real-time countdown timer.
              </p>
            </div>
          </div>
        </div>

        {/* Right: Verified Guest Checkout Form */}
        <div className="lg:col-span-5">
          <form
            onSubmit={handlePlaceOrder}
            className="bg-white rounded-xl border border-[#711B2B]/15 p-6 space-y-5 shadow-xs"
          >
            <div className="flex items-center justify-between border-b border-[#292323]/10 pb-3">
              <div>
                <h2 className="font-display text-2xl font-bold text-[#292323]">
                  Guest Checkout
                </h2>
                <p className="text-xs text-[#292323]/65 mt-0.5">
                  Enter your details and choose your table to confirm your order.
                </p>
              </div>
              <Utensils className="w-5 h-5 text-[#711B2B]" />
            </div>

            {scannedTableLabel && (
              <div className="rounded-xl bg-[#711B2B] text-white px-4 py-3.5 flex items-center justify-between gap-3 border border-[#C7A36A]/50 shadow-xs">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-lg bg-white/15 flex items-center justify-center shrink-0">
                    <QrCode className="w-5 h-5 text-[#C7A36A]" />
                  </div>
                  <div>
                    <p className="text-[11px] uppercase tracking-wider text-[#C7A36A] font-semibold">
                      Table QR Verified
                    </p>
                    <p className="font-display text-lg font-bold leading-tight">
                      {scannedTableLabel}
                    </p>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white/15 text-[11px] font-semibold text-[#FFF5E9]">
                  <Lock className="w-3 h-3 text-[#C7A36A]" />
                  Locked
                </span>
              </div>
            )}

            {error && (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs sm:text-sm text-red-900">
                {error}
              </div>
            )}

            <div className="space-y-4">
              <div>
                <label
                  htmlFor="guest-name"
                  className="block text-xs font-semibold text-[#292323]/85 mb-1.5"
                >
                  Customer Name *
                </label>
                <input
                  id="guest-name"
                  type="text"
                  required
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Enter your full name"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#711B2B]/25 text-sm focus:outline-none focus:border-[#711B2B]"
                />
              </div>

              <div>
                <label
                  htmlFor="guest-phone"
                  className="block text-xs font-semibold text-[#292323]/85 mb-1.5"
                >
                  Mobile Number (Optional)
                </label>
                <input
                  id="guest-phone"
                  type="tel"
                  inputMode="numeric"
                  maxLength={12}
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="10-digit mobile number"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#711B2B]/25 text-sm font-mono-num focus:outline-none focus:border-[#711B2B]"
                />
              </div>

              {!lockedTableVal && (
                <div>
                  <label className="block text-xs font-semibold text-[#292323]/85 mb-1.5">
                    Order Type
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {settings.dineInEnabled && (
                      <button
                        type="button"
                        onClick={() => setOrderType('dine_in')}
                        className={`py-2 px-3 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                          effectiveOrderType === 'dine_in'
                            ? 'bg-[#711B2B] text-white border-[#711B2B]'
                            : 'bg-white text-[#292323] border-[#711B2B]/20 hover:bg-[#FFF5E9]'
                        }`}
                      >
                        Dine-In
                      </button>
                    )}
                    {settings.takeawayEnabled && (
                      <button
                        type="button"
                        onClick={() => setOrderType('takeaway')}
                        className={`py-2 px-3 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                          effectiveOrderType === 'takeaway'
                            ? 'bg-[#711B2B] text-white border-[#711B2B]'
                            : 'bg-white text-[#292323] border-[#711B2B]/20 hover:bg-[#FFF5E9]'
                        }`}
                      >
                        Takeaway
                      </button>
                    )}
                    {settings.deliveryEnabled && (
                      <button
                        type="button"
                        onClick={() => setOrderType('delivery')}
                        className={`py-2 px-3 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                          effectiveOrderType === 'delivery'
                            ? 'bg-[#711B2B] text-white border-[#711B2B]'
                            : 'bg-white text-[#292323] border-[#711B2B]/20 hover:bg-[#FFF5E9]'
                        }`}
                      >
                        Delivery
                      </button>
                    )}
                  </div>
                </div>
              )}

              {effectiveOrderType === 'dine_in' && !lockedTableVal && (
                <div>
                  <label
                    htmlFor="table-select"
                    className="block text-xs font-semibold text-[#292323]/85 mb-1.5"
                  >
                    Select Table *
                  </label>
                  <select
                    id="table-select"
                    value={tableNumber}
                    onChange={(e) => setTableNumber(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-lg border border-[#711B2B]/25 bg-white text-sm focus:outline-none focus:border-[#711B2B]"
                  >
                    <option value="">Choose Table (1 – 15)</option>
                    {TABLE_OPTIONS.map((num) => (
                      <option key={num} value={num}>
                        Table {num}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {effectiveOrderType === 'delivery' && (
                <div>
                  <label
                    htmlFor="delivery-address"
                    className="block text-xs font-semibold text-[#292323]/85 mb-1.5"
                  >
                    Delivery Address *
                  </label>
                  <textarea
                    id="delivery-address"
                    rows={2}
                    value={deliveryAddress}
                    onChange={(e) => setDeliveryAddress(e.target.value)}
                    placeholder="House/flat no., street, landmark"
                    className="w-full px-3.5 py-2.5 rounded-lg border border-[#711B2B]/25 text-sm focus:outline-none focus:border-[#711B2B]"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="special-instructions"
                  className="block text-xs font-semibold text-[#292323]/85 mb-1.5"
                >
                  Special Instructions (Optional)
                </label>
                <input
                  id="special-instructions"
                  type="text"
                  value={specialInstructions}
                  onChange={(e) => setSpecialInstructions(e.target.value)}
                  placeholder="Less spicy, extra chutney, etc."
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#711B2B]/25 text-sm focus:outline-none focus:border-[#711B2B]"
                />
              </div>

              {settings.geoCheckEnabled && (
                <div className="rounded-lg border border-[#711B2B]/15 bg-[#FFF5E9]/60 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#711B2B]">
                      <MapPin className="w-3.5 h-3.5" />
                      In-Cafe Location Check
                    </span>
                    <button
                      type="button"
                      onClick={handleVerifyLocation}
                      disabled={geoState.status === 'checking'}
                      className="text-xs font-semibold text-[#711B2B] underline cursor-pointer"
                    >
                      {geoState.status === 'checking' ? 'Checking...' : 'Verify Location'}
                    </button>
                  </div>
                  {geoState.message && (
                    <p className="text-xs text-[#292323]/80">{geoState.message}</p>
                  )}
                </div>
              )}
            </div>

            <div className="border-t border-[#292323]/10 pt-4 space-y-2 text-sm">
              <div className="flex items-center justify-between text-[#292323]/75">
                <span>Subtotal</span>
                <span className="font-mono-num">₹{subtotal}</span>
              </div>
              <div className="flex items-center justify-between text-base font-bold text-[#292323] pt-1">
                <span>Total Payable</span>
                <span className="font-mono-num text-[#711B2B]">₹{finalTotal}</span>
              </div>
            </div>

            <button
              type="submit"
              disabled={placing || settings.ordersPaused || isCooldownActive}
              className="w-full py-3.5 px-5 rounded-xl bg-[#711B2B] text-white text-sm font-bold hover:bg-[#4B101C] disabled:opacity-55 transition-colors cursor-pointer"
            >
              {placing ? 'Placing Order...' : `Place Order · ₹${finalTotal}`}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
