import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Award,
  CheckCircle2,
  ChefHat,
  Clock,
  Instagram,
  Search,
  Sparkles,
  Timer,
  UtensilsCrossed,
  XCircle,
} from 'lucide-react';
import {
  getLoyaltyAccountFromRtdb,
  matchOrderInList,
  normalizeLoyaltyPhone,
  rtdb,
  subscribeToRtdbOrders,
  type LoyaltyAccountRecord,
} from '../lib/firebaseRtdb';
import {
  computeOrderTrackingState,
  DEFAULT_TRACKING_STAGES,
  formatTableLabel,
} from '../lib/orderTracking';
import {
  PostOrderEntertainment,
  type EntertainmentActivity,
} from '../components/PostOrderEntertainment';
import type { OrderRecord, PageRoute, TrackingStageConfig } from '../types';

interface OrdersPageProps {
  activeTrackOrder: OrderRecord | null;
  activeTrackToken?: string;
  trackingStages?: TrackingStageConfig;
  initialEntertainment?: EntertainmentActivity;
  cardEnabled?: boolean;
  onOpenCard: (order: OrderRecord) => void;
  onNavigate: (page: PageRoute, extra?: string) => void;
}

export function OrdersPage({
  activeTrackOrder,
  trackingStages = DEFAULT_TRACKING_STAGES,
  initialEntertainment = null,
  cardEnabled = true,
  onOpenCard,
  onNavigate,
}: OrdersPageProps) {
  const orderStatusAnchorRef = useRef<HTMLDivElement | null>(null);

  // Strictly synced in real time with Firebase Realtime Database onValue(ref(db, 'orders'))
  const [rtdbOrders, setRtdbOrders] = useState<OrderRecord[]>([]);
  const [rtdbLoaded, setRtdbLoaded] = useState(false);

  const [searchedOrderId, setSearchedOrderId] = useState<string>(
    () => activeTrackOrder?.orderNumber || '',
  );
  const [searchedPhone, setSearchedPhone] = useState<string>(
    () => activeTrackOrder?.customerPhone || '',
  );
  const [trackIdInput, setTrackIdInput] = useState<string>(
    () => activeTrackOrder?.orderNumber || '',
  );
  const [trackPhoneInput, setTrackPhoneInput] = useState<string>(
    () => activeTrackOrder?.customerPhone || '',
  );
  const [trackError, setTrackError] = useState('');
  const [loyaltyAccount, setLoyaltyAccount] = useState<LoyaltyAccountRecord | null>(null);

  // Live 1-second clock driving automatic stage progression & countdown timer
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Real-time Firebase Realtime Database listener on /orders (zero localStorage or local API fallback)
  useEffect(() => {
    console.log('[Track Order] Syncing live with Firebase databaseURL:', rtdb.app.options.databaseURL);
    const unsubscribe = subscribeToRtdbOrders(
      (liveOrders) => {
        setRtdbOrders(liveOrders);
        setRtdbLoaded(true);
      },
      (err) => {
        setRtdbOrders([]);
        setRtdbLoaded(true);
        setTrackError(err.message || 'Unable to sync with Firebase Realtime Database /orders.');
      },
    );
    return () => {
      unsubscribe();
    };
  }, []);

  // Sync searchedOrderId if user just placed an order in CartPage during this session
  useEffect(() => {
    if (activeTrackOrder) {
      setSearchedOrderId(activeTrackOrder.orderNumber);
      setSearchedPhone('');
      setTrackIdInput(activeTrackOrder.orderNumber);
      setTrackPhoneInput(activeTrackOrder.customerPhone || '');
      setTrackError('');
    }
  }, [activeTrackOrder]);

  // Derive the tracked order strictly from live Firebase /orders snapshot
  const trackedOrder = useMemo<OrderRecord | null>(() => {
    if (!searchedOrderId) return null;
    return matchOrderInList(rtdbOrders, searchedOrderId, searchedPhone || undefined);
  }, [rtdbOrders, searchedOrderId, searchedPhone]);

  // Show clear notice if an order was searched but is missing or deleted in Firebase /orders
  useEffect(() => {
    if (!rtdbLoaded || !searchedOrderId) return;
    if (!trackedOrder) {
      setTrackError(
        searchedPhone
          ? `No live order found in Firebase matching Order ID "${searchedOrderId}" and mobile "${searchedPhone}".`
          : `No live order found in Firebase with Order ID "${searchedOrderId}".`,
      );
    } else {
      setTrackError('');
    }
  }, [rtdbLoaded, searchedOrderId, searchedPhone, trackedOrder]);

  // Load live Firebase /loyalty/{phone} balance for the tracked order (zero localStorage or fallback)
  useEffect(() => {
    const cleanPhone = normalizeLoyaltyPhone(trackedOrder?.customerPhone || '');
    if (!cleanPhone) {
      setLoyaltyAccount(null);
      return;
    }
    let active = true;
    void getLoyaltyAccountFromRtdb(cleanPhone)
      .then((acc) => {
        if (active) setLoyaltyAccount(acc);
      })
      .catch(() => {
        if (active) setLoyaltyAccount(null);
      });
    return () => {
      active = false;
    };
  }, [trackedOrder?.customerPhone, trackedOrder?.orderNumber]);

  const handleTrackLookup = (e: FormEvent) => {
    e.preventDefault();
    setTrackError('');

    const rawTrimmed = trackIdInput.trim().toUpperCase();
    const orderNum = /^\d{4,}$/.test(rawTrimmed) ? `JC-${rawTrimmed}` : rawTrimmed;
    const rawPhone = trackPhoneInput.trim();
    const phoneDigits = rawPhone ? normalizeLoyaltyPhone(rawPhone) : '';

    if (!orderNum) {
      setTrackError('Please enter your Order ID (e.g., JC-1001).');
      return;
    }
    if (rawPhone && !phoneDigits) {
      setTrackError('If entering a mobile number, please provide a valid 10-digit mobile number.');
      return;
    }

    setTrackIdInput(orderNum);
    setSearchedOrderId(orderNum);
    setSearchedPhone(phoneDigits);

    const matched = matchOrderInList(rtdbOrders, orderNum, phoneDigits || undefined);
    if (matched) {
      window.setTimeout(() => {
        orderStatusAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    } else if (rtdbLoaded) {
      setTrackError(
        phoneDigits
          ? `No live order found in Firebase matching Order ID "${orderNum}" and mobile "${phoneDigits}".`
          : `No live order found in Firebase with Order ID "${orderNum}".`,
      );
    }
  };

  const scrollToOrderStatus = () => {
    orderStatusAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const tracking = useMemo(
    () =>
      trackedOrder
        ? computeOrderTrackingState(trackedOrder, trackingStages, nowMs)
        : null,
    [trackedOrder, trackingStages, nowMs],
  );

  const tableLabel = trackedOrder ? formatTableLabel(trackedOrder.tableNumber) : '';

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-10">
      <div className="max-w-2xl">
        <p className="text-xs font-semibold text-[#711B2B]">
          Automatic Live Kitchen Tracker · Powered by Firebase Realtime Database
        </p>
        <h1 className="font-display text-3xl sm:text-4xl font-bold text-[#292323] mt-1">
          Track Your Order
        </h1>
        <p className="text-sm text-[#292323]/75 mt-1.5">
          Watch your meal progress automatically from order confirmation to plating with a live
          countdown timer synced strictly with Firebase.
        </p>
      </div>

      {/* Order ID + Optional Mobile Number Lookup Form */}
      <form
        onSubmit={handleTrackLookup}
        className="bg-white rounded-2xl border border-[#711B2B]/15 p-6 sm:p-8 space-y-5 shadow-xs"
      >
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-end">
          <div className="sm:col-span-5">
            <label
              htmlFor="track-order-id"
              className="block text-xs font-semibold text-[#292323]/80 mb-1.5"
            >
              Order ID *
            </label>
            <input
              id="track-order-id"
              type="text"
              required
              value={trackIdInput}
              onChange={(e) => setTrackIdInput(e.target.value)}
              placeholder="e.g., JC-1001"
              className="w-full px-3.5 py-2.5 rounded-lg border border-[#711B2B]/25 text-sm font-mono-num uppercase focus:outline-none focus:border-[#711B2B]"
            />
          </div>
          <div className="sm:col-span-5">
            <label
              htmlFor="track-phone"
              className="block text-xs font-semibold text-[#292323]/80 mb-1.5"
            >
              Mobile Number (Optional)
            </label>
            <input
              id="track-phone"
              type="tel"
              value={trackPhoneInput}
              onChange={(e) => setTrackPhoneInput(e.target.value)}
              placeholder="Optional — 10-digit mobile number"
              className="w-full px-3.5 py-2.5 rounded-lg border border-[#711B2B]/25 text-sm font-mono-num focus:outline-none focus:border-[#711B2B]"
            />
          </div>
          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={!rtdbLoaded}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#711B2B] text-white text-sm font-semibold hover:bg-[#4B101C] disabled:opacity-60 transition-colors cursor-pointer"
            >
              <Search className="w-4 h-4" />
              {!rtdbLoaded ? 'Syncing...' : 'Track'}
            </button>
          </div>
        </div>

        {trackError && (
          <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-900">
            {trackError}
          </div>
        )}
      </form>

      {/* Active Order Status Card + Personalized Thank You Card + Post-Order Entertainment */}
      {trackedOrder && tracking ? (
        <div className="space-y-8">
          <div
            ref={orderStatusAnchorRef}
            className="scroll-mt-24 bg-white rounded-2xl border border-[#711B2B]/15 p-6 sm:p-8 space-y-6 shadow-xs"
          >
            {/* Header Details: Order ID, Table Number, Customer, Total Price */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 border-b border-[#292323]/10 pb-5">
              <div>
                <p className="text-xs text-[#292323]/60">Order ID</p>
                <p className="font-mono-num text-xl sm:text-2xl font-bold text-[#711B2B] mt-0.5">
                  {trackedOrder.orderNumber}
                </p>
              </div>
              <div>
                <p className="text-xs text-[#292323]/60">Table / Order Type</p>
                <p className="font-semibold text-base sm:text-lg text-[#292323] mt-0.5">
                  {trackedOrder.orderType === 'dine_in'
                    ? tableLabel || 'Dine-in'
                    : trackedOrder.orderType === 'takeaway'
                      ? 'Takeaway'
                      : 'Delivery'}
                </p>
                <p className="text-[11px] text-[#292323]/60">{trackedOrder.customerName}</p>
              </div>
              <div>
                <p className="text-xs text-[#292323]/60">Total Price</p>
                <p className="font-mono-num text-xl sm:text-2xl font-bold text-[#292323] mt-0.5">
                  ₹{trackedOrder.totalAmount}
                </p>
              </div>
              <div>
                <p className="text-xs text-[#292323]/60">Payment</p>
                <p className="text-sm font-semibold text-[#292323] mt-1">
                  {trackedOrder.paymentMethod}
                </p>
                <p
                  className={`text-xs font-semibold ${
                    trackedOrder.paymentStatus === 'Paid'
                      ? 'text-emerald-700'
                      : 'text-amber-700'
                  }`}
                >
                  {trackedOrder.paymentStatus}
                </p>
              </div>
            </div>

            {/* Automatic Live Countdown & Progress Bar */}
            {tracking.isCancelled ? (
              <div className="rounded-xl bg-red-50 border border-red-200 p-5 flex items-start gap-3 text-red-900">
                <XCircle className="w-6 h-6 shrink-0 text-red-700 mt-0.5" />
                <div>
                  <p className="font-bold text-base">Order Cancelled</p>
                  <p className="text-xs sm:text-sm text-red-800/90 mt-0.5">
                    This order was cancelled. Please contact the counter if you need any assistance.
                  </p>
                </div>
              </div>
            ) : tracking.isRejected ? (
              <div className="rounded-xl bg-rose-50 border border-rose-200 p-5 text-sm text-rose-950 space-y-1">
                <p className="font-bold">We&apos;re sorry — your order could not be accepted.</p>
                <p className="text-xs text-rose-900/85">
                  Please check with our counter staff or try ordering another freshly prepared dish.
                </p>
              </div>
            ) : (
              <div className="space-y-5">
                {/* Live Countdown Banner */}
                <div
                  className={`rounded-xl p-5 border flex flex-wrap items-center justify-between gap-4 ${
                    tracking.isReady
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                      : 'bg-[#FFF5E9] border-[#711B2B]/20 text-[#292323]'
                  }`}
                >
                  <div className="flex items-center gap-3.5">
                    <div
                      className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 ${
                        tracking.isReady
                          ? 'bg-emerald-700 text-white'
                          : 'bg-[#711B2B] text-[#C7A36A]'
                      }`}
                    >
                      {tracking.isReady ? (
                        <CheckCircle2 className="w-6 h-6" />
                      ) : (
                        <ChefHat className="w-6 h-6" />
                      )}
                    </div>
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-[#711B2B]">
                        Current Stage
                      </p>
                      <p className="font-display text-xl sm:text-2xl font-bold text-[#292323]">
                        {tracking.stageLabel}
                      </p>
                      <p className="text-xs sm:text-sm font-semibold text-[#711B2B] mt-0.5 flex items-center gap-1.5">
                        <Timer className="w-3.5 h-3.5" />
                        {tracking.estimatedReadyLabel}
                        {trackedOrder.delayMinutes && trackedOrder.delayMinutes > 0 ? (
                          <span className="text-[11px] font-medium text-amber-800 ml-1">
                            (+{trackedOrder.delayMinutes}m kitchen adjustment)
                          </span>
                        ) : null}
                      </p>
                    </div>
                  </div>

                  <div className="text-left sm:text-right">
                    <p className="text-[11px] uppercase tracking-wider text-[#292323]/60 font-semibold">
                      {tracking.isReady ? 'Status' : 'Countdown'}
                    </p>
                    <p
                      className={`font-mono-num text-2xl sm:text-3xl font-bold ${
                        tracking.isReady ? 'text-emerald-700' : 'text-[#711B2B]'
                      }`}
                    >
                      {tracking.isReady ? 'SERVED' : tracking.remainingFormatted}
                    </p>
                  </div>
                </div>

                {/* Continuous Progress Bar */}
                <div className="space-y-2">
                  <div className="h-2.5 w-full rounded-full bg-[#711B2B]/12 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-700 ${
                        tracking.isReady ? 'bg-emerald-600' : 'bg-[#711B2B]'
                      }`}
                      style={{ width: `${tracking.progressPercent}%` }}
                    />
                  </div>

                  {/* 4 Automatic Stage Steps */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                    {tracking.steps.map((step) => {
                      const reached = step.index <= tracking.stageIndex;
                      const isCurrent = step.index === tracking.stageIndex;
                      const rangeLabel =
                        step.endMin !== null
                          ? `${step.startMin}–${step.endMin} mins`
                          : `After ${step.startMin} mins`;
                      return (
                        <div
                          key={step.label}
                          className={`rounded-xl p-3 border transition-colors ${
                            isCurrent
                              ? 'bg-[#711B2B] text-white border-[#711B2B] shadow-xs'
                              : reached
                                ? 'bg-[#FFF5E9] text-[#711B2B] border-[#711B2B]/25'
                                : 'bg-white text-[#292323]/45 border-[#292323]/10'
                          }`}
                        >
                          <div className="flex items-center gap-1.5">
                            {reached ? (
                              <CheckCircle2
                                className={`w-4 h-4 shrink-0 ${
                                  isCurrent ? 'text-[#C7A36A]' : 'text-[#711B2B]'
                                }`}
                              />
                            ) : (
                              <Clock className="w-4 h-4 shrink-0 opacity-50" />
                            )}
                            <span className="text-xs font-bold leading-tight">{step.label}</span>
                          </div>
                          <p
                            className={`text-[10px] font-mono-num mt-1.5 ${
                              isCurrent ? 'text-[#FFF5E9]/85' : 'opacity-70'
                            }`}
                          >
                            {rangeLabel}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* Ordered Items */}
            <div className="pt-2">
              <p className="text-xs font-semibold text-[#292323]/70 mb-2">Ordered Items</p>
              <div className="divide-y divide-[#292323]/8 border-t border-b border-[#292323]/10">
                {trackedOrder.items.map((item) => (
                  <div
                    key={item.id}
                    className="py-2.5 flex items-center justify-between text-sm"
                  >
                    <span>
                      {item.foodName}
                      {item.optionLabel ? ` (${item.optionLabel})` : ''} &times;{' '}
                      <span className="font-mono-num font-semibold">{item.quantity}</span>
                    </span>
                    <span className="font-mono-num font-semibold">₹{item.lineTotal}</span>
                  </div>
                ))}
              </div>
              {trackedOrder.discountAmount > 0 && (
                <div className="flex items-center justify-between pt-2 text-xs font-semibold text-emerald-700">
                  <span>Loyalty Discount ({trackedOrder.loyaltyPointsRedeemed || trackedOrder.discountAmount} pts)</span>
                  <span className="font-mono-num">-₹{trackedOrder.discountAmount}</span>
                </div>
              )}
              <div className="flex items-center justify-between py-2.5 text-sm font-bold text-[#292323]">
                <span>Total Price</span>
                <span className="font-mono-num text-base text-[#711B2B]">
                  ₹{trackedOrder.totalAmount}
                </span>
              </div>

              {trackedOrder.specialInstructions && (
                <p className="mt-2 text-xs text-[#4B101C] bg-[#FFF5E9] rounded-lg px-3.5 py-2.5 border border-[#711B2B]/10">
                  <strong>Special Instructions:</strong> {trackedOrder.specialInstructions}
                </p>
              )}

              {trackedOrder.statusHistory && trackedOrder.statusHistory.length > 0 && (
                <div className="mt-4 pt-3 border-t border-[#292323]/8 space-y-1.5">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#292323]/55">
                    Order Log
                  </p>
                  <div className="space-y-1">
                    {trackedOrder.statusHistory.map((h, idx) => (
                      <div
                        key={`${h.timestamp}-${idx}`}
                        className="flex items-center justify-between text-xs text-[#292323]/75"
                      >
                        <span>
                          <strong className="text-[#711B2B]">{h.status}</strong>
                          {h.note ? ` — ${h.note}` : ''}
                        </span>
                        <span className="font-mono-num text-[11px] text-[#292323]/50">
                          {new Date(h.timestamp).toLocaleTimeString('en-IN', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Personalized JOY'S CAFE Thank You Card CTA */}
            {cardEnabled && (
              <div className="rounded-xl bg-gradient-to-br from-[#4B101C] to-[#711B2B] text-white p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border border-[#C7A36A]/40">
                <div className="space-y-1">
                  <p className="text-xs font-bold tracking-wide text-[#C7A36A] flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" />
                    YOUR JOY&apos;S CAFE THANK YOU CARD ❤️
                  </p>
                  <p className="text-xs sm:text-sm text-[#FFF5E9]">
                    Create and download your personalized Instagram Thank You Card for Order{' '}
                    <span className="font-mono-num font-semibold">{trackedOrder.orderNumber}</span>.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenCard(trackedOrder)}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[#C7A36A] text-[#292323] text-xs font-bold hover:bg-[#D4B47E] transition-colors shrink-0 cursor-pointer"
                >
                  <Instagram className="w-4 h-4" />
                  CREATE MY THANK YOU CARD
                </button>
              </div>
            )}

            {/* Footer Meta & Feedback */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <button
                type="button"
                onClick={() => onNavigate('feedback', trackedOrder.orderNumber)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[#711B2B]/25 bg-[#FFF5E9] text-[#711B2B] text-xs font-semibold hover:bg-[#F5E6D3] transition-colors cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Rate Your Experience
              </button>
              <span className="text-xs font-mono-num text-[#292323]/55">
                Timer reference: {new Date(trackedOrder.createdAt).toLocaleTimeString('en-IN', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            </div>
          </div>

          {/* Post-Order Entertainment Hub */}
          <PostOrderEntertainment
            orderNumber={trackedOrder.orderNumber}
            orderStatus={tracking.stageLabel}
            initialActivity={initialEntertainment}
            onBackToOrderStatus={scrollToOrderStatus}
          />

          {/* Live Loyalty Balance from Firebase /loyalty/{phone} */}
          {loyaltyAccount && (
            <div className="bg-[#4B101C] text-white rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <Award className="w-7 h-7 text-[#C7A36A] shrink-0" />
                <div>
                  <p className="text-xs text-[#C7A36A] font-semibold">
                    JOY&apos;S CAFE Loyalty Balance ({loyaltyAccount.phone})
                  </p>
                  <p className="text-sm text-[#FFF5E9]/85 mt-0.5">
                    Earn 1 Loyalty Point per ₹10 spent · Redeem 1 Point = ₹1 off at checkout.
                  </p>
                </div>
              </div>
              <div className="text-right">
                <span className="font-mono-num text-3xl font-bold text-[#C7A36A]">
                  {loyaltyAccount.points}
                </span>
                <span className="text-xs text-[#FFF5E9] ml-1.5">pts</span>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-[#711B2B]/12 p-10 text-center space-y-3">
          <UtensilsCrossed className="w-10 h-10 text-[#711B2B]/35 mx-auto" />
          <h2 className="font-display text-xl font-bold text-[#292323]">
            Have an Order ID?
          </h2>
          <p className="text-sm text-[#292323]/70 max-w-md mx-auto">
            Enter your Order ID (for example <span className="font-mono-num font-semibold">JC-1001</span>)
            above to view live automatic preparation tracking synced directly from Firebase.
          </p>
          <button
            type="button"
            onClick={() => onNavigate('menu')}
            className="inline-flex items-center gap-2 mt-2 px-5 py-2.5 rounded-lg bg-[#711B2B] text-white text-sm font-semibold hover:bg-[#4B101C] transition-colors cursor-pointer"
          >
            Browse Menu &amp; Order Now
          </button>
        </div>
      )}
    </div>
  );
}
