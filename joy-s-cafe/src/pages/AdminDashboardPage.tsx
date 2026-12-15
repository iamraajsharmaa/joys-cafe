import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Bell,
  BellRing,
  ClipboardList,
  Download,
  FileSpreadsheet,
  LayoutDashboard,
  LogOut,
  MessageCircle,
  QrCode,
  RefreshCw,
  Settings,
  Trash2,
  UtensilsCrossed,
  Volume2,
  Wifi,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { downloadUniversalCafeQrPng } from '../lib/cafeQrExport';
import {
  clearOrdersInRtdb,
  getMenuCategoriesFromRtdb,
  subscribeToRtdbOrders,
  subscribeToRtdbTrackingStages,
} from '../lib/firebaseRtdb';
import {
  computeOrderTrackingState,
  DEFAULT_TRACKING_STAGES,
  normalizeTrackingStages,
  purgeLegacyOrderStorage,
} from '../lib/orderTracking';
import {
  playOrderChime,
  requestBrowserNotificationPermission,
  showBrowserOrderNotification,
} from '../lib/notifications';
import type {
  AdminSession,
  FoodCategory,
  FoodItem,
  OrderRecord,
  TrackingStageConfig,
} from '../types';
import { AdminMenuSection } from '../components/admin/AdminMenuSection';
import { AdminOrdersSection } from '../components/admin/AdminOrdersSection';
import { AdminAnalyticsSection } from '../components/admin/AdminAnalyticsSection';
import { AdminSettingsSection } from '../components/admin/AdminSettingsSection';
import { AdminWifiInstagramSection } from '../components/admin/AdminWifiInstagramSection';

type AdminTab =
  | 'dashboard'
  | 'new-orders'
  | 'orders'
  | 'menu'
  | 'reports'
  | 'analytics'
  | 'whatsapp'
  | 'wifi'
  | 'settings';

interface AdminDashboardPageProps {
  session: AdminSession;
  onLogout: () => void;
  onStorefrontRefresh: () => void;
  onSessionUpdated: (next: AdminSession) => void;
}

interface DashboardStats {
  todaySales: number;
  yesterdaySales: number;
  totalSales: number;
  todayOrders: number;
  totalOrders: number;
  pendingOrders: number;
  acceptedOrders: number;
  preparingOrders: number;
  readyOrders: number;
  completedOrders: number;
  rejectedOrders: number;
  cancelledOrders: number;
  unpaidOrders: number;
  unpaidAmount: number;
  totalCustomers: number;
}

const NAV_ITEMS: Array<{ id: AdminTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'new-orders', label: 'New Orders', icon: BellRing },
  { id: 'orders', label: 'All Orders', icon: ClipboardList },
  { id: 'menu', label: 'Menu', icon: UtensilsCrossed },
  { id: 'reports', label: 'Sales Reports', icon: FileSpreadsheet },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'whatsapp', label: 'WhatsApp Settings', icon: MessageCircle },
  { id: 'wifi', label: 'Wi-Fi Settings', icon: Wifi },
  { id: 'settings', label: 'Cafe Settings', icon: Settings },
];

export function AdminDashboardPage({
  session,
  onLogout,
  onStorefrontRefresh,
  onSessionUpdated,
}: AdminDashboardPageProps) {
  const [activeTab, setActiveTab] = useState<AdminTab>('dashboard');

  const [rtdbOrders, setRtdbOrders] = useState<OrderRecord[]>([]);
  const [rtdbSyncError, setRtdbSyncError] = useState('');
  const knownRtdbOrderNumbersRef = useRef<Set<string> | null>(null);
  const [menuCategories, setMenuCategories] = useState<FoodCategory[]>([]);
  const [menuItems, setMenuItems] = useState<FoodItem[]>([]);
  const [soundAlertsEnabled, setSoundAlertsEnabled] = useState(true);
  const [ownerWaNumber, setOwnerWaNumber] = useState('');
  const [trackingStages, setTrackingStages] = useState<TrackingStageConfig>(DEFAULT_TRACKING_STAGES);
  const [clockNowMs, setClockNowMs] = useState<number>(() => Date.now());
  const [refreshing, setRefreshing] = useState(false);
  const [downloadingQr, setDownloadingQr] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [showClearOrdersModal, setShowClearOrdersModal] = useState(false);
  const [clearingOrders, setClearingOrders] = useState(false);
  const [clearOrdersBanner, setClearOrdersBanner] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const [liveAlert, setLiveAlert] = useState<OrderRecord | null>(null);
  const [notifPermission, setNotifPermission] = useState<string>(
    typeof window !== 'undefined' && 'Notification' in window
      ? Notification.permission
      : 'unsupported',
  );

  const loadCoreData = useCallback(async () => {
    try {
      const [menuRes, settingsRes] = await Promise.all([
        apiRequest<{ categories: FoodCategory[]; items: FoodItem[] }>('/api/admin/menu', {
          token: session.token,
        }),
        apiRequest<{
          settings: {
            soundAlertsEnabled: boolean;
            waOwnerNumber: string;
            waOwnerDisplay?: string;
            waApiConfigured?: boolean;
            trackingStages?: TrackingStageConfig;
          };
        }>('/api/admin/settings', { token: session.token }),
      ]);
      const resolvedCategories = await getMenuCategoriesFromRtdb(menuRes.categories || []);
      setMenuCategories(resolvedCategories);
      const flatItems = resolvedCategories.flatMap((cat) => cat.items || []);
      setMenuItems(flatItems.length > 0 ? flatItems : menuRes.items || []);
      setSoundAlertsEnabled(settingsRes.settings.soundAlertsEnabled);
      setOwnerWaNumber(
        settingsRes.settings.waOwnerDisplay || settingsRes.settings.waOwnerNumber || '',
      );
      if (settingsRes.settings.trackingStages) {
        setTrackingStages(normalizeTrackingStages(settingsRes.settings.trackingStages));
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('401')) {
        onLogout();
      }
    }
  }, [onLogout, session.token]);

  const handleCategoriesChange = useCallback(
    (nextCategories: FoodCategory[]) => {
      setMenuCategories(nextCategories);
      setMenuItems(nextCategories.flatMap((cat) => cat.items || []));
      onStorefrontRefresh();
    },
    [onStorefrontRefresh],
  );

  const handleRefreshAllData = useCallback(async () => {
    setRefreshing(true);
    try {
      await loadCoreData();
      setRefreshVersion((v) => v + 1);
      onStorefrontRefresh();
    } finally {
      setRefreshing(false);
    }
  }, [loadCoreData, onStorefrontRefresh]);

  const handleDownloadCafeQr = useCallback(async () => {
    setDownloadingQr(true);
    try {
      await downloadUniversalCafeQrPng("Joy's Cafe");
    } catch {
      // Ignore transient canvas errors
    } finally {
      setDownloadingQr(false);
    }
  }, []);

  const handleClearAllOrders = useCallback(async () => {
    if (clearingOrders) return;
    setClearingOrders(true);
    setClearOrdersBanner(null);
    try {
      await clearOrdersInRtdb();
      await apiRequest('/api/admin/orders', {
        method: 'DELETE',
        token: session.token,
      }).catch(() => {});
      purgeLegacyOrderStorage();
      setRtdbOrders([]);
      setLiveAlert(null);
      knownRtdbOrderNumbersRef.current = new Set();
      setShowClearOrdersModal(false);
      setClearOrdersBanner({
        type: 'ok',
        text: 'All orders deleted from Firebase Realtime Database (/orders). Dashboard reset to 0 orders and ₹0 revenue.',
      });
    } catch (err) {
      setClearOrdersBanner({
        type: 'err',
        text:
          err instanceof Error
            ? err.message
            : 'Unable to delete /orders from Firebase Realtime Database. Check Firebase rules and try again.',
      });
    } finally {
      setClearingOrders(false);
    }
  }, [clearingOrders, session.token]);

  useEffect(() => {
    void loadCoreData();
  }, [loadCoreData]);

  useEffect(() => {
    const syncVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadCoreData();
      }
    };

    const intervalId = window.setInterval(syncVisible, 15000);
    window.addEventListener('focus', syncVisible);
    document.addEventListener('visibilitychange', syncVisible);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', syncVisible);
      document.removeEventListener('visibilitychange', syncVisible);
    };
  }, [loadCoreData]);

  useEffect(() => {
    purgeLegacyOrderStorage();
    const unsubscribe = subscribeToRtdbOrders(
      (liveList) => {
        setRtdbSyncError('');
        setRtdbOrders(liveList);

        const seen = knownRtdbOrderNumbersRef.current;
        if (seen === null) {
          knownRtdbOrderNumbersRef.current = new Set(
            liveList.map((o) => o.orderNumber.toUpperCase()),
          );
          return;
        }

        if (liveList.length === 0) {
          knownRtdbOrderNumbersRef.current = new Set();
          setLiveAlert(null);
          return;
        }

        for (const ord of liveList) {
          const key = ord.orderNumber.toUpperCase();
          if (!seen.has(key)) {
            seen.add(key);
            if (ord.orderStatus !== 'Cancelled' && ord.orderStatus !== 'Rejected') {
              setLiveAlert(ord);
              if (soundAlertsEnabled) {
                playOrderChime();
              }
              showBrowserOrderNotification(
                `New Order ${ord.orderNumber} – Joy's Cafe`,
                `${ord.customerName} · ₹${ord.totalAmount} (Automatic Tracking Started)`,
              );
            }
          }
        }
      },
      (err) => {
        setRtdbOrders([]);
        setRtdbSyncError(err.message || 'Unable to sync with Firebase /orders.');
      },
    );

    return () => {
      unsubscribe();
    };
  }, [soundAlertsEnabled]);

  useEffect(() => {
    const unsubStages = subscribeToRtdbTrackingStages((nextStages) => {
      setTrackingStages(nextStages);
    });
    const tickId = window.setInterval(() => setClockNowMs(Date.now()), 10_000);
    return () => {
      unsubStages();
      window.clearInterval(tickId);
    };
  }, []);

  const handleEnableBrowserNotif = async () => {
    const perm = await requestBrowserNotificationPermission();
    setNotifPermission(perm);
  };

  const firebaseOrders = rtdbOrders;
  const recentOrders = useMemo(() => firebaseOrders.slice(0, 10), [firebaseOrders]);

  const liveStats = useMemo<DashboardStats>(() => {
    const toLocalDayKey = (iso: string) => {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    };

    const now = new Date();
    const todayKey = toLocalDayKey(now.toISOString());
    const yest = new Date(now);
    yest.setDate(yest.getDate() - 1);
    const yesterdayKey = toLocalDayKey(yest.toISOString());

    let todaySales = 0;
    let yesterdaySales = 0;
    let totalSales = 0;
    let todayOrders = 0;
    let pendingOrders = 0;
    let acceptedOrders = 0;
    let preparingOrders = 0;
    let readyOrders = 0;
    let completedOrders = 0;
    let rejectedOrders = 0;
    let cancelledOrders = 0;
    let unpaidOrders = 0;
    let unpaidAmount = 0;
    const uniquePhones = new Set<string>();

    for (const o of firebaseOrders) {
      if (o.customerPhone) uniquePhones.add(String(o.customerPhone ?? '').replace(/\D/g, ''));
      const dayKey = toLocalDayKey(o.createdAt);
      if (dayKey === todayKey) todayOrders += 1;

      const autoState = computeOrderTrackingState(o, trackingStages, clockNowMs);
      if (autoState.stageLabel === 'Order Received') pendingOrders += 1;
      else if (autoState.stageLabel === 'Preparing your food') preparingOrders += 1;
      else if (autoState.stageLabel === 'Plating your food') acceptedOrders += 1;
      else if (autoState.stageLabel === 'Served') readyOrders += 1;
      else if (autoState.stageLabel === 'Rejected') rejectedOrders += 1;
      else if (autoState.stageLabel === 'Cancelled') cancelledOrders += 1;

      const isActive = !autoState.isTerminal;
      if (o.paymentStatus === 'Paid' && isActive) {
        totalSales += o.totalAmount;
        if (dayKey === todayKey) todaySales += o.totalAmount;
        if (dayKey === yesterdayKey) yesterdaySales += o.totalAmount;
      } else if (o.paymentStatus === 'Unpaid' && isActive) {
        unpaidOrders += 1;
        unpaidAmount += o.totalAmount;
      }
    }

    return {
      todaySales,
      yesterdaySales,
      totalSales,
      todayOrders,
      totalOrders: firebaseOrders.length,
      pendingOrders,
      acceptedOrders,
      preparingOrders,
      readyOrders,
      completedOrders,
      rejectedOrders,
      cancelledOrders,
      unpaidOrders,
      unpaidAmount,
      totalCustomers: uniquePhones.size,
    };
  }, [clockNowMs, firebaseOrders, trackingStages]);

  const kpiCards = [
    { label: "Today's Sales", value: `₹${liveStats.todaySales.toLocaleString('en-IN')}`, tone: 'text-[#711B2B]' },
    { label: "Yesterday's Sales", value: `₹${(liveStats.yesterdaySales ?? 0).toLocaleString('en-IN')}`, tone: 'text-[#4B101C]' },
    { label: 'Total Sales', value: `₹${liveStats.totalSales.toLocaleString('en-IN')}`, tone: 'text-emerald-700' },
    { label: "Today's Orders", value: String(liveStats.todayOrders), tone: 'text-[#292323]' },
    { label: 'Total Orders', value: String(liveStats.totalOrders), tone: 'text-[#292323]' },
    { label: 'Order Received', value: String(liveStats.pendingOrders), tone: 'text-amber-700' },
    { label: 'Preparing Food', value: String(liveStats.preparingOrders), tone: 'text-orange-700' },
    { label: 'Plating Food', value: String(liveStats.acceptedOrders), tone: 'text-blue-700' },
    { label: 'Served', value: String(liveStats.readyOrders), tone: 'text-emerald-700' },
    { label: 'Cancelled Orders', value: String(liveStats.cancelledOrders), tone: 'text-red-700' },
    { label: 'Unpaid Orders', value: `${liveStats.unpaidOrders} (₹${liveStats.unpaidAmount})`, tone: 'text-amber-800' },
    { label: 'Total Customers', value: String(liveStats.totalCustomers), tone: 'text-[#711B2B]' },
  ];

  const pendingAcceptanceCount =
    liveStats.pendingOrders +
    liveStats.preparingOrders +
    liveStats.acceptedOrders;

  return (
    <div className="min-h-screen bg-[#FFF5E9]/45 flex flex-col">
      <header className="sticky top-0 z-30 shadow-sm">
        <div className="bg-[#4B101C] text-[#FFF5E9] px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3 border-b border-[#C7A36A]/25">
          <div className="flex items-center gap-3 min-w-0">
            <div>
              <p className="font-display text-lg sm:text-xl font-bold text-white leading-tight">
                JOY&apos;S CAFE
              </p>
              <p className="text-[11px] text-[#C7A36A]">
                Admin Control Panel · Signed in as{' '}
                <strong className="text-white">{session.displayName}</strong>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void handleRefreshAllData()}
              title="Refresh all admin panel data"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold text-white transition-colors disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{refreshing ? 'Refreshing...' : 'Refresh Data'}</span>
            </button>
            {notifPermission === 'default' && (
              <button
                type="button"
                onClick={() => void handleEnableBrowserNotif()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#C7A36A] text-[#292323] text-xs font-semibold cursor-pointer"
              >
                <Bell className="w-3.5 h-3.5" />
                Enable Alerts
              </button>
            )}
            <button
              type="button"
              onClick={() => playOrderChime()}
              title="Test order chime sound"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-medium text-white cursor-pointer"
            >
              <Volume2 className="w-3.5 h-3.5 text-[#C7A36A]" />
              <span className="hidden sm:inline">Test Sound</span>
            </button>
            <button
              type="button"
              disabled={downloadingQr}
              onClick={() => void handleDownloadCafeQr()}
              title="Download high-resolution Universal QR PNG"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#C7A36A] text-[#292323] hover:bg-[#d8b882] text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer"
            >
              {downloadingQr ? (
                <Download className="w-3.5 h-3.5 animate-bounce" />
              ) : (
                <QrCode className="w-3.5 h-3.5" />
              )}
              <span>{downloadingQr ? 'Generating...' : 'Download Cafe QR'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowClearOrdersModal(true)}
              title="Delete all orders from Firebase /orders"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600/90 hover:bg-red-700 text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Clear All Orders</span>
            </button>
            <button
              type="button"
              onClick={onLogout}
              title="Sign out of Admin Dashboard"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Logout</span>
            </button>
          </div>
        </div>

        <nav
          aria-label="Admin sections"
          className="bg-white border-b border-[#711B2B]/15 px-3 sm:px-6 py-2 overflow-x-auto"
        >
          <div className="max-w-7xl mx-auto flex items-center gap-1.5 min-w-max">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-[#711B2B] text-white shadow-xs'
                      : 'text-[#292323]/75 hover:bg-[#FFF5E9] hover:text-[#711B2B]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                  {item.id === 'new-orders' && pendingAcceptanceCount > 0 && (
                    <span
                      className={`font-mono-num text-[11px] font-bold px-1.5 py-0.2 rounded ${
                        active
                          ? 'bg-[#C7A36A] text-[#292323]'
                          : 'bg-[#711B2B] text-white'
                      }`}
                    >
                      {pendingAcceptanceCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>
      </header>

      <div className="flex-1 flex flex-col min-w-0">
        {clearOrdersBanner && (
          <div
            className={`mx-4 sm:mx-6 mt-4 rounded-xl px-4 py-3 text-xs sm:text-sm border flex items-center justify-between gap-3 max-w-7xl w-full self-center ${
              clearOrdersBanner.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            <span>{clearOrdersBanner.text}</span>
            <button
              type="button"
              onClick={() => setClearOrdersBanner(null)}
              className="p-1 opacity-70 hover:opacity-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {rtdbSyncError && (
          <div className="mx-4 sm:mx-6 mt-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 px-4 py-3 text-xs sm:text-sm max-w-7xl w-full self-center">
            Firebase Realtime Database <code className="font-mono-num">/orders</code> sync notice:{' '}
            {rtdbSyncError}
          </div>
        )}

        {liveAlert && (
          <div className="mx-4 sm:mx-6 mt-4 rounded-xl bg-[#711B2B] text-white px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 shadow-lg max-w-7xl w-full self-center">
            <div className="text-sm">
              <span className="font-bold text-[#C7A36A] mr-2">NEW LIVE ORDER:</span>
              <span className="font-mono-num font-semibold">{liveAlert.orderNumber}</span> ·{' '}
              {liveAlert.customerName} ·{' '}
              <span className="font-mono-num font-bold">₹{liveAlert.totalAmount}</span> (
              {liveAlert.paymentMethod} · Automatic Tracking Started)
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('new-orders');
                  setLiveAlert(null);
                }}
                className="px-3 py-1 rounded bg-white text-[#711B2B] text-xs font-bold cursor-pointer"
              >
                View Live Order
              </button>
              <button
                type="button"
                onClick={() => setLiveAlert(null)}
                className="p-1 text-white/80 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto">
          {activeTab === 'dashboard' && (
            <div className="space-y-6">
              {pendingAcceptanceCount > 0 && (
                <div className="rounded-xl bg-[#FFF5E9] border border-[#711B2B]/25 p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <BellRing className="w-5 h-5 text-[#711B2B]" />
                    <p className="text-sm font-semibold text-[#292323]">
                      You have{' '}
                      <span className="font-mono-num text-[#711B2B]">
                        {pendingAcceptanceCount}
                      </span>{' '}
                      active {pendingAcceptanceCount === 1 ? 'order' : 'orders'} in the automatic
                      kitchen queue.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('new-orders')}
                    className="px-4 py-2 rounded-lg bg-[#711B2B] text-white text-xs font-semibold hover:bg-[#4B101C] cursor-pointer"
                  >
                    Open Live Orders Queue
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                {kpiCards.map((card) => (
                  <div
                    key={card.label}
                    className="bg-white rounded-xl border border-[#711B2B]/12 p-4 sm:p-5"
                  >
                    <p className="text-xs text-[#292323]/65">{card.label}</p>
                    <p className={`font-mono-num text-xl sm:text-2xl font-bold mt-1.5 ${card.tone}`}>
                      {card.value}
                    </p>
                  </div>
                ))}
              </div>

              <div className="bg-white rounded-xl border border-[#711B2B]/12 p-5">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="font-display text-xl font-bold text-[#292323]">
                    Recent Orders
                  </h2>
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      onClick={() => setActiveTab('new-orders')}
                      className="text-xs font-semibold text-[#711B2B] hover:underline cursor-pointer"
                    >
                      New Orders Queue
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('orders')}
                      className="text-xs font-semibold text-[#711B2B] hover:underline cursor-pointer"
                    >
                      Manage All Orders &rarr;
                    </button>
                  </div>
                </div>
                {recentOrders.length === 0 ? (
                  <p className="text-sm text-[#292323]/65 py-6 text-center">
                    No customer orders placed yet.
                  </p>
                ) : (
                  <div className="divide-y divide-[#292323]/8">
                    {recentOrders.map((o) => {
                      const autoStage = computeOrderTrackingState(
                        o,
                        trackingStages,
                        clockNowMs,
                      ).stageLabel;
                      return (
                        <div
                          key={o.id}
                          className="py-3 flex flex-wrap items-center justify-between gap-3 text-sm"
                        >
                          <div>
                            <span className="font-mono-num font-bold text-[#711B2B] mr-2">
                              {o.orderNumber}
                            </span>
                            <span className="font-semibold text-[#292323]">{o.customerName}</span>
                            <span className="text-xs text-[#292323]/60 ml-2 font-mono-num">
                              {o.customerPhone}
                            </span>
                          </div>
                          <div className="flex items-center gap-4 text-xs">
                            <span className="font-mono-num font-bold text-[#292323]">
                              ₹{o.totalAmount}
                            </span>
                            <span
                              className={`font-semibold ${
                                o.paymentStatus === 'Paid' ? 'text-emerald-700' : 'text-amber-700'
                              }`}
                            >
                              {o.paymentStatus}
                            </span>
                            <span className="font-semibold text-[#711B2B]">{autoStage}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'menu' && (
            <AdminMenuSection
              categories={menuCategories}
              onCategoriesChange={handleCategoriesChange}
            />
          )}

          {(activeTab === 'new-orders' || activeTab === 'orders') && (
            <AdminOrdersSection
              token={session.token}
              orders={firebaseOrders}
              trackingStages={trackingStages}
              ownerWhatsappNumber={ownerWaNumber}
              viewMode={activeTab === 'new-orders' ? 'new' : 'all'}
              onRefresh={() => void loadCoreData()}
              onRequestClearAllOrders={() => setShowClearOrdersModal(true)}
            />
          )}

          {(activeTab === 'analytics' || activeTab === 'reports') && (
            <AdminAnalyticsSection
              orders={firebaseOrders}
              menuItems={menuItems}
              menuCategories={menuCategories}
            />
          )}

          {activeTab === 'whatsapp' && (
            <AdminSettingsSection
              token={session.token}
              tab="whatsapp"
              refreshKey={refreshVersion}
              onSettingsSaved={() => {
                void loadCoreData();
                onStorefrontRefresh();
              }}
            />
          )}

          {activeTab === 'wifi' && (
            <AdminWifiInstagramSection
              token={session.token}
              session={session}
              tab="wifi"
              onSettingsSaved={onStorefrontRefresh}
              onSessionUpdated={onSessionUpdated}
            />
          )}

          {activeTab === 'settings' && (
            <AdminSettingsSection
              token={session.token}
              tab="cafe"
              refreshKey={refreshVersion}
              onSettingsSaved={() => {
                void handleRefreshAllData();
              }}
              onOpenWhatsappTab={() => setActiveTab('whatsapp')}
            />
          )}
        </main>
      </div>

      {showClearOrdersModal && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 border border-red-200 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-xl font-bold text-red-800 flex items-center gap-2">
                  <Trash2 className="w-5 h-5" />
                  Clear All Orders?
                </h3>
                <p className="text-xs text-[#292323]/70 mt-1">
                  Currently synced:{' '}
                  <strong className="font-mono-num">{firebaseOrders.length}</strong>{' '}
                  {firebaseOrders.length === 1 ? 'order' : 'orders'} in Firebase{' '}
                  <code className="font-mono-num text-[#711B2B]">/orders</code>.
                </p>
              </div>
              <button
                type="button"
                disabled={clearingOrders}
                onClick={() => setShowClearOrdersModal(false)}
                className="p-1 rounded hover:bg-[#FFF5E9] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-[#292323]/80 leading-relaxed">
              This will permanently delete the entire{' '}
              <code className="font-mono-num text-[#711B2B]">/orders</code> node from Firebase
              Realtime Database and immediately reset the Admin Dashboard to{' '}
              <strong>0 orders</strong> and <strong>₹0 revenue</strong>. Menu items and
              settings will not be affected.
            </p>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={clearingOrders}
                onClick={() => setShowClearOrdersModal(false)}
                className="px-4 py-2 rounded-lg border border-[#292323]/20 text-xs font-semibold text-[#292323] hover:bg-[#FFF5E9] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={clearingOrders}
                onClick={() => void handleClearAllOrders()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-red-700 text-white text-xs font-semibold hover:bg-red-800 disabled:opacity-60 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {clearingOrders ? 'Deleting /orders...' : 'Yes, Clear All Orders'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
