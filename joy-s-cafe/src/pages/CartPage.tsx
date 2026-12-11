import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Award,
  CheckCircle2,
  Clock,
  Gift,
  Lock,
  MapPin,
  MessageCircle,
  Minus,
  Plus,
  QrCode,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  Utensils,
} from 'lucide-react';
import { ApiError, apiRequest } from '../lib/api';
import {
  buildDirectWhatsappOrderUrl,
  generateCafeOrderId,
  getGpsEnabledFromRtdb,
  getLoyaltyAccountFromRtdb,
  normalizeLoyaltyPhone,
  recordOrderLoyaltyInRtdb,
  saveOrderToRtdb,
  type LoyaltyAccountRecord,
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

  // 5-minute anti-spam cooldown in localStorage
  const [cooldownMs, setCooldownMs] = useState<number>(() => getRemainingOrderCooldownMs());

  // Loyalty Points balance & redemption state (1 Point = ₹1 discount)
  const [loyaltyAccount, setLoyaltyAccount] = useState<LoyaltyAccountRecord | null>(null);
  const [loyaltyLoading, setLoyaltyLoading] = useState(false);
  const [redeemEnabled, setRedeemEnabled] = useState(false);
  const [redeemPointsInput, setRedeemPointsInput] = useState('');

  // In-cafe GPS geofencing check (within settings.geoRadiusMeters, default 80m)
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

  const normalizedEnteredPhone = normalizeLoyaltyPhone(customerPhone);

  useEffect(() => {
    if (!normalizedEnteredPhone) {
      setLoyaltyAccount(null);
      setLoyaltyLoading(false);
      setRedeemEnabled(false);
      setRedeemPointsInput('');
      return;
    }

    let cancelled = false;
    setLoyaltyLoading(true);
    const lookupLoyalty = async () => {
      try {
        // Strictly read from Firebase Realtime Database /loyalty/{phone} — zero fallback or localStorage cache
        const account = await getLoyaltyAccountFromRtdb(normalizedEnteredPhone).catch(() => null);
        if (!cancelled) {
          setLoyaltyAccount(account);
          if (!account || account.points <= 0) {
            setRedeemEnabled(false);
            setRedeemPointsInput('');
          }
        }
      } finally {
        if (!cancelled) {
          setLoyaltyLoading(false);
        }
      }
    };

    const timer = window.setTimeout(() => {
      void lookupLoyalty();
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [normalizedEnteredPhone]);

  // Stable idempotency key per cart configuration to prevent duplicate orders on double-click/retry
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
  const availablePoints = loyaltyAccount?.points ?? 0;
  const maxRedeemablePoints = Math.min(availablePoints, Math.floor(subtotal));
  const parsedRedeemInput = Math.max(0, Math.floor(Number(redeemPointsInput) || 0));
  const appliedRedeemPoints =
    normalizedEnteredPhone && redeemEnabled && maxRedeemablePoints > 0
      ? Math.min(maxRedeemablePoints, parsedRedeemInput)
      : 0;
  const finalTotal = Math.max(0, subtotal - appliedRedeemPoints);
  const projectedEarnedPoints = normalizedEnteredPhone ? Math.floor(finalTotal / 10) : 0;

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
      // Check live /settings/gpsEnabled in Firebase RTDB; skip GPS completely when false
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

      let confirmedOrder: OrderRecord;
      let accessToken = '';
      let whatsappOrderUrl = '';
      let loyaltySyncedToRtdb = false;

      try {
        const res = await apiRequest<{
          order: OrderRecord;
          accessToken: string;
          whatsappOrderUrl?: string;
          loyaltyMirroredToRtdb?: boolean;
        }>('/api/orders', {
          method: 'POST',
          body: {
            customerName: trimmedName,
            customerPhone: phoneDigits,
            orderType: effectiveOrderType,
            tableNumber: effectiveOrderType === 'dine_in' ? cleanTable : '',
            deliveryAddress: effectiveOrderType === 'delivery' ? deliveryAddress.trim() : '',
            specialInstructions: specialInstructions.trim(),
            loyaltyPointsRedeemed: appliedRedeemPoints,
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
        accessToken = res.accessToken;
        loyaltySyncedToRtdb = Boolean(res.loyaltyMirroredToRtdb);
        whatsappOrderUrl =
          res.whatsappOrderUrl ||
          buildDirectWhatsappOrderUrl(settings.cafeName, settings.whatsappNumber, res.order);

        // Save directly at /orders/{orderId} in Firebase Realtime Database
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
          // Server already mirrored to RTDB; keep checkout seamless
        }
      } catch (apiErr) {
        // Never bypass 4xx validation errors (outside geofence, invalid input)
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
          discountAmount: appliedRedeemPoints,
          loyaltyPointsRedeemed: appliedRedeemPoints,
          totalAmount: finalTotal,
          paymentMethod: 'Pay at Counter',
          paymentStatus: 'Unpaid',
          orderStatus: 'Order Received',
          delayMinutes: 0,
          loyaltyPointsCredited: Boolean(phoneDigits),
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
            settings.whatsappNumber,
            fallbackOrder,
          );
        } catch {
          throw apiErr;
        }
      }

      // Update /loyalty/{phone} directly in Firebase RTDB if not already mirrored by server
      if (phoneDigits && !loyaltySyncedToRtdb) {
        try {
          await Promise.race([
            recordOrderLoyaltyInRtdb({
              phone: phoneDigits,
              name: trimmedName,
              orderNumber: confirmedOrder.orderNumber,
              finalTotal: confirmedOrder.totalAmount,
              redeemedPoints: appliedRedeemPoints,
            }),
            new Promise((resolve) => window.setTimeout(resolve, 4000)),
          ]);
        } catch {
          // Non-blocking so checkout completes smoothly
        }
      }

      // Activate 5-minute anti-spam cooldown (orders are strictly stored in Firebase RTDB — zero localStorage order caching)
      recordOrderCooldownTimestamp();
      setCooldownMs(getRemainingOrderCooldownMs());

      onClearCart();
      onOrderConfirmed(confirmedOrder, accessToken, whatsappOrderUrl);

      // Automatically open pre-filled WhatsApp order message link so customer can send directly to admin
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

          {/* Pay at Counter Info Card */}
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
                <p className="text-[11px] text-[#711B2B] font-medium mt-1">
                  Enter mobile number to earn 1 Loyalty Point per ₹10 spent!
                </p>
              </div>

              {/* Live Loyalty Points Earning & Redemption Panel */}
              {normalizedEnteredPhone && (
                <div className="rounded-xl bg-[#FFF5E9]/70 border border-[#C7A36A]/45 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#711B2B]">
                      <Award className="w-4 h-4 text-[#C7A36A]" />
                      Loyalty Rewards
                    </span>
                    <span className="font-mono-num text-xs font-bold text-[#292323]">
                      {loyaltyLoading
                        ? 'Checking...'
                        : `${availablePoints} pts available`}
                    </span>
                  </div>

                  {!loyaltyLoading && availablePoints > 0 && maxRedeemablePoints > 0 ? (
                    <div className="space-y-2 pt-1 border-t border-[#711B2B]/10">
                      <label className="flex items-center justify-between gap-2 cursor-pointer">
                        <span className="flex items-center gap-2 text-xs font-semibold text-[#292323]">
                          <input
                            type="checkbox"
                            checked={redeemEnabled}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setRedeemEnabled(checked);
                              if (checked && !redeemPointsInput) {
                                setRedeemPointsInput(String(maxRedeemablePoints));
                              }
                            }}
                            className="rounded border-[#711B2B]/40 text-[#711B2B] focus:ring-[#711B2B]"
                          />
                          Redeem Points (1 Point = ₹1 Off)
                        </span>
                        <span className="text-[11px] font-mono-num font-semibold text-emerald-700">
                          Up to ₹{maxRedeemablePoints} off
                        </span>
                      </label>

                      {redeemEnabled && (
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            min={1}
                            max={maxRedeemablePoints}
                            value={redeemPointsInput}
                            onChange={(e) => {
                              const raw = e.target.value;
                              if (raw === '') {
                                setRedeemPointsInput('');
                                return;
                              }
                              const n = Math.max(
                                0,
                                Math.min(maxRedeemablePoints, Math.floor(Number(raw) || 0)),
                              );
                              setRedeemPointsInput(String(n));
                            }}
                            placeholder={`1 – ${maxRedeemablePoints}`}
                            className="flex-1 px-3 py-1.5 rounded-lg border border-[#711B2B]/25 bg-white text-xs font-mono-num font-semibold focus:outline-none focus:border-[#711B2B]"
                          />
                          <button
                            type="button"
                            onClick={() => setRedeemPointsInput(String(maxRedeemablePoints))}
                            className="px-2.5 py-1.5 rounded-lg bg-[#711B2B] text-white text-[11px] font-semibold hover:bg-[#4B101C] cursor-pointer"
                          >
                            Use Max ({maxRedeemablePoints})
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    !loyaltyLoading && (
                      <p className="text-[11px] text-[#292323]/70">
                        You&apos;ll start earning points automatically on this order (1 pt per ₹10 spent).
                      </p>
                    )
                  )}

                  <div className="flex items-center justify-between text-[11px] pt-1 border-t border-[#711B2B]/10">
                    <span className="inline-flex items-center gap-1 text-[#292323]/75">
                      <Gift className="w-3.5 h-3.5 text-[#711B2B]" />
                      Points earned on this order:
                    </span>
                    <span className="font-mono-num font-bold text-emerald-700">
                      +{projectedEarnedPoints} pts
                    </span>
                  </div>
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-semibold text-[#292323]/85">
                    Order Type *
                  </label>
                  {scannedTableLabel && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#711B2B]">
                      <Lock className="w-3 h-3" />
                      Dine-in locked via QR
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  {settings.dineInEnabled && (
                    <button
                      type="button"
                      onClick={() => setOrderType('dine_in')}
                      className={`py-2.5 px-3 rounded-lg text-sm font-semibold border transition-colors cursor-pointer ${
                        (scannedTableLabel ? 'dine_in' : orderType) === 'dine_in'
                          ? 'bg-[#711B2B] text-white border-[#711B2B]'
                          : 'bg-[#FFF5E9]/50 text-[#292323] border-[#711B2B]/20 hover:bg-[#FFF5E9]'
                      }`}
                    >
                      Dine-in
                    </button>
                  )}
                  {settings.takeawayEnabled && (
                    <button
                      type="button"
                      disabled={Boolean(scannedTableLabel)}
                      onClick={() => setOrderType('takeaway')}
                      className={`py-2.5 px-3 rounded-lg text-sm font-semibold border transition-colors ${
                        scannedTableLabel
                          ? 'bg-neutral-100 text-neutral-400 border-neutral-200 cursor-not-allowed'
                          : orderType === 'takeaway'
                            ? 'bg-[#711B2B] text-white border-[#711B2B] cursor-pointer'
                            : 'bg-[#FFF5E9]/50 text-[#292323] border-[#711B2B]/20 hover:bg-[#FFF5E9] cursor-pointer'
                      }`}
                    >
                      Takeaway
                    </button>
                  )}
                  {settings.deliveryEnabled && (
                    <button
                      type="button"
                      disabled={Boolean(scannedTableLabel)}
                      onClick={() => setOrderType('delivery')}
                      className={`col-span-2 py-2.5 px-3 rounded-lg text-sm font-semibold border transition-colors ${
                        scannedTableLabel
                          ? 'bg-neutral-100 text-neutral-400 border-neutral-200 cursor-not-allowed'
                          : orderType === 'delivery'
                            ? 'bg-[#711B2B] text-white border-[#711B2B] cursor-pointer'
                            : 'bg-[#FFF5E9]/50 text-[#292323] border-[#711B2B]/20 hover:bg-[#FFF5E9] cursor-pointer'
                      }`}
                    >
                      Delivery
                    </button>
                  )}
                </div>
              </div>

              {(scannedTableLabel || orderType === 'dine_in') && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="guest-table"
                      className="block text-xs font-semibold text-[#292323]/85"
                    >
                      Select Your Table Number (1–15) *
                    </label>
                    {scannedTableLabel ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                        <Lock className="w-3 h-3" />
                        Locked from Table QR
                      </span>
                    ) : tableNumber ? (
                      <span className="text-[11px] font-bold text-[#711B2B]">
                        Selected: {formatTableLabel(tableNumber)}
                      </span>
                    ) : (
                      <span className="text-[11px] font-medium text-amber-800">
                        Required
                      </span>
                    )}
                  </div>

                  {scannedTableLabel ? (
                    <div className="relative">
                      <input
                        id="guest-table"
                        type="text"
                        required
                        readOnly
                        disabled
                        value={scannedTableLabel}
                        className="w-full px-3.5 py-2.5 rounded-lg border text-sm font-mono-num bg-[#FFF5E9] border-[#711B2B]/35 text-[#711B2B] font-bold pr-10 cursor-not-allowed select-none"
                      />
                      <Lock className="w-4 h-4 text-[#711B2B] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>
                  ) : (
                    <div
                      id="guest-table"
                      role="radiogroup"
                      aria-label="Select Table Number"
                      className="grid grid-cols-5 gap-2"
                    >
                      {TABLE_OPTIONS.map((num) => {
                        const selected = sanitizeTableValue(tableNumber) === num;
                        return (
                          <button
                            key={num}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            onClick={() => setTableNumber(num)}
                            className={`py-2 px-1 rounded-lg border text-xs font-mono-num font-bold transition-colors cursor-pointer ${
                              selected
                                ? 'bg-[#711B2B] text-white border-[#711B2B] ring-2 ring-[#C7A36A]/60'
                                : 'bg-[#FFF5E9]/50 text-[#292323] border-[#711B2B]/20 hover:bg-[#FFF5E9] hover:border-[#711B2B]'
                            }`}
                          >
                            T-{num}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {orderType === 'delivery' && (
                <div>
                  <label
                    htmlFor="guest-address"
                    className="block text-xs font-semibold text-[#292323]/85 mb-1.5"
                  >
                    Delivery Address *
                  </label>
                  <textarea
                    id="guest-address"
                    rows={2}
                    required
                    value={deliveryAddress}
                    onChange={(e) => setDeliveryAddress(e.target.value)}
                    placeholder="House / Flat, Street, Landmark..."
                    className="w-full px-3.5 py-2.5 rounded-lg border border-[#711B2B]/25 text-sm focus:outline-none focus:border-[#711B2B]"
                  />
                </div>
              )}

              {/* In-Cafe GPS Geofencing Check — hidden completely when /settings/gpsEnabled is false */}
              {settings.geoCheckEnabled && (
                <div
                  className={`rounded-xl border p-3.5 space-y-2.5 ${
                    geoState.status === 'verified'
                      ? 'bg-emerald-50/70 border-emerald-200'
                      : geoState.status === 'too_far' || geoState.status === 'error'
                        ? 'bg-red-50/70 border-red-200'
                        : 'bg-[#FFF5E9]/45 border-[#711B2B]/15'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-bold text-[#292323]">
                      <MapPin className="w-3.5 h-3.5 text-[#711B2B]" />
                      GPS Geofencing ({settings.geoRadiusMeters || 80}m radius)
                    </span>
                    <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-[#711B2B] text-white">
                      In-Cafe Required
                    </span>
                  </div>

                  <p
                    className={`text-xs ${
                      geoState.status === 'verified'
                        ? 'text-emerald-800 font-medium'
                        : geoState.status === 'too_far' || geoState.status === 'error'
                          ? 'text-red-800 font-medium'
                          : 'text-[#292323]/70'
                    }`}
                  >
                    {geoState.message ||
                      `When you click Place Order, we verify you are within ${settings.geoRadiusMeters || 80}m of ${settings.cafeName}.`}
                  </p>

                  <button
                    type="button"
                    onClick={handleVerifyLocation}
                    disabled={geoState.status === 'checking'}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[#711B2B]/25 bg-white text-xs font-semibold text-[#711B2B] hover:bg-[#FFF5E9] disabled:opacity-60 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    {geoState.status === 'checking'
                      ? 'Checking Location...'
                      : geoState.status === 'verified'
                        ? 'Re-check In-Cafe Location'
                        : 'Check My Location Now'}
                  </button>
                </div>
              )}

              <div>
                <label
                  htmlFor="guest-notes"
                  className="block text-xs font-semibold text-[#292323]/85 mb-1.5"
                >
                  Special Instructions (Optional)
                </label>
                <textarea
                  id="guest-notes"
                  rows={2}
                  value={specialInstructions}
                  onChange={(e) => setSpecialInstructions(e.target.value)}
                  placeholder="Less spicy, extra chutney, no onion, etc."
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#711B2B]/25 text-sm focus:outline-none focus:border-[#711B2B]"
                />
              </div>

              <div className="flex items-start gap-2.5 rounded-lg bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs text-emerald-950">
                <MessageCircle className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                <span>
                  After clicking <strong>Place Order</strong>, WhatsApp will open automatically with
                  your pre-filled order details{formatTableLabel(tableNumber) ? ` (${formatTableLabel(tableNumber)})` : ''} so you can send it directly to {settings.cafeName}.
                </span>
              </div>
            </div>

            {/* Final Bill Summary */}
            <div className="pt-4 border-t border-[#292323]/10 space-y-2 text-sm">
              <div className="space-y-1 max-h-32 overflow-y-auto pb-2 border-b border-[#292323]/8">
                {cart.map((c) => (
                  <div key={c.key} className="flex justify-between text-xs text-[#292323]/75">
                    <span className="truncate pr-2">
                      {c.name}
                      {c.optionLabel ? ` (${c.optionLabel})` : ''} &times; {c.quantity}
                    </span>
                    <span className="font-mono-num font-medium shrink-0">
                      ₹{c.unitPrice * c.quantity}
                    </span>
                  </div>
                ))}
              </div>
              <div className="flex justify-between text-[#292323]/75 pt-1">
                <span>Subtotal</span>
                <span className="font-mono-num font-semibold text-[#292323]">₹{subtotal}</span>
              </div>
              {appliedRedeemPoints > 0 && (
                <div className="flex justify-between text-emerald-700">
                  <span>Loyalty Discount ({appliedRedeemPoints} pts)</span>
                  <span className="font-mono-num font-bold">-₹{appliedRedeemPoints}</span>
                </div>
              )}
              <div className="flex justify-between text-[#292323]/75">
                <span>Payment Method</span>
                <span className="font-semibold text-[#711B2B]">Pay at Counter</span>
              </div>
              <div className="flex justify-between items-baseline pt-2 border-t border-[#292323]/10">
                <span className="font-bold text-[#292323]">Total Amount</span>
                <span className="font-mono-num text-2xl font-bold text-[#711B2B]">
                  ₹{finalTotal}
                </span>
              </div>
              {normalizedEnteredPhone && projectedEarnedPoints > 0 && (
                <p className="text-[11px] font-semibold text-emerald-700 text-right">
                  + {projectedEarnedPoints} Loyalty Points will be added to {normalizedEnteredPhone}
                </p>
              )}
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs sm:text-sm font-medium text-red-900 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={placing || settings.ordersPaused || isCooldownActive}
              className="w-full py-3.5 rounded-lg bg-[#711B2B] text-white text-sm font-bold tracking-wide hover:bg-[#4B101C] disabled:opacity-60 transition-colors cursor-pointer shadow-sm"
            >
              {geoState.status === 'checking'
                ? 'VERIFYING LOCATION...'
                : placing
                  ? 'PLACING ORDER...'
                  : isCooldownActive
                    ? `WAIT ${formatCooldownMmSs(cooldownMs)} TO ORDER AGAIN`
                    : `PLACE ORDER · ₹${finalTotal}`}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
