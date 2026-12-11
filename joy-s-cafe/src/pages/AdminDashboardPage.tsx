import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  BarChart3,
  Bell,
  BellRing,
  Camera,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Download,
  FileSpreadsheet,
  FolderTree,
  Instagram,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  MessageCircle,
  MessageSquare,
  Plus,
  QrCode,
  RefreshCw,
  Settings,
  Trash2,
  Users,
  UtensilsCrossed,
  Volume2,
  Wifi,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { downloadUniversalCafeQrPng } from '../lib/cafeQrExport';
import {
  adjustLoyaltyPointsInRtdb,
  clearOrdersInRtdb,
  normalizeLoyaltyPhone,
  rtdb,
  subscribeToRtdbLoyaltyAccounts,
  subscribeToRtdbOrders,
  subscribeToRtdbTrackingStages,
  type LoyaltyAccountRecord,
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
  FeedbackEntry,
  FoodCategory,
  FoodItem,
  OrderRecord,
  TrackingStageConfig,
} from '../types';
import { AdminOrdersSection } from '../components/admin/AdminOrdersSection';
import { AdminMenuSection } from '../components/admin/AdminMenuSection';
import { AdminAnalyticsSection } from '../components/admin/AdminAnalyticsSection';
import { AdminSettingsSection } from '../components/admin/AdminSettingsSection';
import { AdminGallerySection } from '../components/admin/AdminGallerySection';
import { AdminWifiInstagramSection } from '../components/admin/AdminWifiInstagramSection';

type AdminTab =
  | 'dashboard'
  | 'new-orders'
  | 'orders'
  | 'menu'
  | 'categories'
  | 'gallery'
  | 'customers'
  | 'reports'
  | 'analytics'
  | 'feedback'
  | 'loyalty'
  | 'whatsapp'
  | 'wifi'
  | 'instagram-card'
  | 'settings'
  | 'owner-account'
  | 'messages';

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

interface AdminCustomerRow {
  id: number;
  name: string;
  phone: string;
  email: string;
  totalOrders: number;
  totalSpent: number;
  lastOrderAt: string | null;
  pointsBalance: number;
  lifetimeEarned: number;
  lifetimeRedeemed: number;
  orders: OrderRecord[];
}

interface ContactMessageRow {
  id: number;
  name: string;
  phone: string;
  email: string;
  message: string;
  createdAt: string;
}

const SIDEBAR_ITEMS: Array<{ id: AdminTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'new-orders', label: 'New Orders', icon: BellRing },
  { id: 'orders', label: 'All Orders', icon: ClipboardList },
  { id: 'menu', label: 'Food Menu', icon: UtensilsCrossed },
  { id: 'categories', label: 'Categories', icon: FolderTree },
  { id: 'gallery', label: 'Gallery', icon: Camera },
  { id: 'customers', label: 'Customers', icon: Users },
  { id: 'reports', label: 'Sales Reports', icon: FileSpreadsheet },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'feedback', label: 'Feedback', icon: MessageSquare },
  { id: 'loyalty', label: 'Loyalty Points', icon: Award },
  { id: 'whatsapp', label: 'WhatsApp Settings', icon: MessageCircle },
  { id: 'wifi', label: 'Wi-Fi Settings', icon: Wifi },
  { id: 'instagram-card', label: 'Instagram Card Settings', icon: Instagram },
  { id: 'settings', label: 'Cafe Settings', icon: Settings },
  { id: 'owner-account', label: 'Owner Account Settings', icon: KeyRound },
  { id: 'messages', label: 'Contact Messages', icon: Mail },
];

export function AdminDashboardPage({
  session,
  onLogout,
  onStorefrontRefresh,
  onSessionUpdated,
}: AdminDashboardPageProps) {
  const [activeTab, setActiveTab] = useState<AdminTab>('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // Orders & Loyalty are strictly synced live from Firebase Realtime Database (/orders & /loyalty)
  const [rtdbOrders, setRtdbOrders] = useState<OrderRecord[]>([]);
  const [rtdbLoyaltyAccounts, setRtdbLoyaltyAccounts] = useState<LoyaltyAccountRecord[]>([]);
  const [rtdbSyncError, setRtdbSyncError] = useState('');
  const knownRtdbOrderNumbersRef = useRef<Set<string> | null>(null);
  const [menuCategories, setMenuCategories] = useState<FoodCategory[]>([]);
  const [menuItems, setMenuItems] = useState<FoodItem[]>([]);
  const [serverCustomers, setServerCustomers] = useState<AdminCustomerRow[]>([]);
  const [feedbackList, setFeedbackList] = useState<FeedbackEntry[]>([]);
  const [contactMessages, setContactMessages] = useState<ContactMessageRow[]>([]);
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

  // Alerts & Permissions
  const [liveAlert, setLiveAlert] = useState<OrderRecord | null>(null);
  const [notifPermission, setNotifPermission] = useState<string>(
    typeof window !== 'undefined' && 'Notification' in window
      ? Notification.permission
      : 'unsupported',
  );

  // Customers & Loyalty Manual Adjustment UI
  const [customerSearch, setCustomerSearch] = useState('');
  const [expandedCustomerId, setExpandedCustomerId] = useState<number | null>(null);
  const [adjustCustomer, setAdjustCustomer] = useState<AdminCustomerRow | null>(null);
  const [adjustPhoneInput, setAdjustPhoneInput] = useState('');
  const [adjustNameInput, setAdjustNameInput] = useState('');
  const [showManualPhoneModal, setShowManualPhoneModal] = useState(false);
  const [adjustDelta, setAdjustDelta] = useState('10');
  const [adjustReason, setAdjustReason] = useState('Bonus points from cafe');
  const [adjustSaving, setAdjustSaving] = useState(false);
  const [customerNotice, setCustomerNotice] = useState('');

  // Feedback UI
  const [fbStatusFilter, setFbStatusFilter] = useState('all');
  const [fbRatingFilter, setFbRatingFilter] = useState('all');
  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({});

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
      setMenuCategories(menuRes.categories);
      setMenuItems(menuRes.items);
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

  const loadCustomers = useCallback(async () => {
    try {
      const res = await apiRequest<{ customers: AdminCustomerRow[] }>(
        '/api/admin/customers',
        { token: session.token },
      );
      setServerCustomers(res.customers);
    } catch (err) {
      if (err instanceof Error && err.message.includes('401')) {
        onLogout();
      }
    }
  }, [onLogout, session.token]);

  const loadFeedback = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (fbStatusFilter !== 'all') qs.set('status', fbStatusFilter);
      if (fbRatingFilter !== 'all') qs.set('rating', fbRatingFilter);
      const str = qs.toString();
      const res = await apiRequest<{ feedback: FeedbackEntry[] }>(
        `/api/admin/feedback${str ? `?${str}` : ''}`,
        { token: session.token },
      );
      setFeedbackList(res.feedback);
    } catch (err) {
      if (err instanceof Error && err.message.includes('401')) {
        onLogout();
      }
    }
  }, [fbRatingFilter, fbStatusFilter, onLogout, session.token]);

  const loadMessages = useCallback(async () => {
    try {
      const res = await apiRequest<{ messages: ContactMessageRow[] }>(
        '/api/admin/contact-messages',
        { token: session.token },
      );
      setContactMessages(res.messages);
    } catch (err) {
      if (err instanceof Error && err.message.includes('401')) {
        onLogout();
      }
    }
  }, [onLogout, session.token]);

  const handleRefreshAllData = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.allSettled([
        loadCoreData(),
        loadCustomers(),
        loadFeedback(),
        loadMessages(),
      ]);
      setRefreshVersion((v) => v + 1);
      onStorefrontRefresh();
    } finally {
      setRefreshing(false);
    }
  }, [loadCoreData, loadCustomers, loadFeedback, loadMessages, onStorefrontRefresh]);

  const handleDownloadCafeQr = useCallback(async () => {
    setDownloadingQr(true);
    try {
      await downloadUniversalCafeQrPng("JOY'S CAFE");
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
      // Delete /orders directly from Firebase Realtime Database
      await clearOrdersInRtdb();
      // Also clear any local server mirror so no stale records remain
      await apiRequest('/api/admin/orders', {
        method: 'DELETE',
        token: session.token,
      }).catch(() => {});
      purgeLegacyOrderStorage();
      setRtdbOrders([]);
      setServerCustomers([]);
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
    if (activeTab === 'customers') void loadCustomers();
    if (activeTab === 'feedback') void loadFeedback();
    if (activeTab === 'messages') void loadMessages();
  }, [activeTab, loadCustomers, loadFeedback, loadMessages]);

  // Automatic background refresh every 15s + on tab focus so orders stay fresh even if WS drops
  useEffect(() => {
    const syncVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadCoreData();
        if (activeTab === 'customers') void loadCustomers();
        if (activeTab === 'feedback') void loadFeedback();
        if (activeTab === 'messages') void loadMessages();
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
  }, [activeTab, loadCoreData, loadCustomers, loadFeedback, loadMessages]);

  // Real-time Firebase Realtime Database `/orders` listener (sole, strict source of truth)
  useEffect(() => {
    purgeLegacyOrderStorage();
    console.log(
      '[Admin Dashboard] Syncing live with Firebase databaseURL:',
      rtdb.app.options.databaseURL,
    );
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
                `New Order ${ord.orderNumber} – JOY'S CAFE`,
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

  // Live RTDB tracking stage config + /loyalty accounts listener + periodic clock tick
  useEffect(() => {
    const unsubStages = subscribeToRtdbTrackingStages((nextStages) => {
      setTrackingStages(nextStages);
    });
    const unsubLoyalty = subscribeToRtdbLoyaltyAccounts((accounts) => {
      setRtdbLoyaltyAccounts(accounts);
    });
    const tickId = window.setInterval(() => setClockNowMs(Date.now()), 10_000);
    return () => {
      unsubStages();
      unsubLoyalty();
      window.clearInterval(tickId);
    };
  }, []);

  const handleEnableBrowserNotif = async () => {
    const perm = await requestBrowserNotificationPermission();
    setNotifPermission(perm);
  };

  const handleAdjustPoints = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetPhone = normalizeLoyaltyPhone(
      showManualPhoneModal ? adjustPhoneInput : adjustCustomer?.phone || '',
    );
    const targetName = (
      showManualPhoneModal ? adjustNameInput : adjustCustomer?.name || ''
    ).trim();
    const deltaNum = Math.round(Number(adjustDelta));

    if (!targetPhone) {
      setCustomerNotice('Please enter a valid 10-digit mobile number.');
      return;
    }
    if (!Number.isFinite(deltaNum) || deltaNum === 0) {
      setCustomerNotice('Please enter a non-zero points adjustment (positive or negative).');
      return;
    }

    setCustomerNotice('');
    setAdjustSaving(true);
    try {
      const updated = await adjustLoyaltyPointsInRtdb({
        phone: targetPhone,
        name: targetName || undefined,
        pointsDelta: deltaNum,
        reason: adjustReason,
      });

      // Keep local server mirror in sync as well
      await apiRequest('/api/admin/loyalty/adjust', {
        method: 'POST',
        token: session.token,
        body: {
          phone: targetPhone,
          name: targetName || updated.name,
          customerId: adjustCustomer?.id,
          pointsDelta: deltaNum,
          description: adjustReason,
        },
      }).catch(() => {});

      setCustomerNotice(
        `Updated loyalty points for ${updated.name || targetPhone} (${targetPhone}): New balance is ${updated.points} pts.`,
      );
      setAdjustCustomer(null);
      setShowManualPhoneModal(false);
      setAdjustPhoneInput('');
      setAdjustNameInput('');
      setAdjustDelta('10');
      setAdjustReason('Bonus points from cafe');
      await loadCustomers();
    } catch (err) {
      setCustomerNotice(err instanceof Error ? err.message : 'Unable to adjust points.');
    } finally {
      setAdjustSaving(false);
    }
  };

  const handleModerateFeedback = async (
    id: number,
    status?: 'approved' | 'rejected',
    adminReply?: string,
  ) => {
    try {
      await apiRequest(`/api/admin/feedback/${id}`, {
        method: 'PATCH',
        token: session.token,
        body: {
          ...(status ? { status } : {}),
          ...(adminReply !== undefined ? { adminReply } : {}),
        },
      });
      await loadFeedback();
    } catch {
      // Reload latest feedback state if update fails
      await loadFeedback();
    }
  };

  // Strictly Firebase Realtime Database (/orders) — zero mock, localStorage, or local server fallback
  const firebaseOrders = rtdbOrders;
  const recentOrders = useMemo(() => firebaseOrders.slice(0, 10), [firebaseOrders]);

  // Merge live Firebase /loyalty/{phone} balances with live Firebase /orders
  const customers = useMemo<AdminCustomerRow[]>(() => {
    const serverByPhone = new Map<string, AdminCustomerRow>();
    for (const sc of serverCustomers) {
      const digits = normalizeLoyaltyPhone(sc.phone);
      if (digits) serverByPhone.set(digits, sc);
    }

    const loyaltyByPhone = new Map<string, LoyaltyAccountRecord>();
    for (const acc of rtdbLoyaltyAccounts) {
      loyaltyByPhone.set(acc.phone, acc);
    }

    const grouped = new Map<string, AdminCustomerRow>();
    let seq = 1;

    // 1. Seed from all live Firebase /loyalty/{phone} records first
    for (const acc of rtdbLoyaltyAccounts) {
      const serverMatch = serverByPhone.get(acc.phone);
      grouped.set(acc.phone, {
        id: serverMatch?.id ?? seq++,
        name: acc.name || serverMatch?.name || 'Cafe Member',
        phone: acc.phone,
        email: serverMatch?.email ?? '',
        totalOrders: acc.ordersCount,
        totalSpent: acc.totalSpent,
        lastOrderAt: acc.lastUpdated || serverMatch?.lastOrderAt || null,
        pointsBalance: acc.points,
        lifetimeEarned: serverMatch?.lifetimeEarned ?? acc.points,
        lifetimeRedeemed: serverMatch?.lifetimeRedeemed ?? 0,
        orders: [],
      });
    }

    // 2. Attach live Firebase /orders
    for (const o of firebaseOrders) {
      const phoneDigits = normalizeLoyaltyPhone(o.customerPhone);
      const key = phoneDigits || `guest:${o.customerName.toLowerCase()}`;
      const serverMatch = phoneDigits ? serverByPhone.get(phoneDigits) : undefined;
      const loyaltyMatch = phoneDigits ? loyaltyByPhone.get(phoneDigits) : undefined;
      const existing = grouped.get(key);
      const isActiveOrder = o.orderStatus !== 'Cancelled' && o.orderStatus !== 'Rejected';

      if (!existing) {
        grouped.set(key, {
          id: serverMatch?.id ?? seq++,
          name: o.customerName,
          phone: phoneDigits || o.customerPhone || 'No mobile',
          email: serverMatch?.email ?? '',
          totalOrders: 1,
          totalSpent: isActiveOrder ? o.totalAmount : 0,
          lastOrderAt: o.createdAt,
          pointsBalance: loyaltyMatch?.points ?? 0,
          lifetimeEarned: loyaltyMatch?.points ?? 0,
          lifetimeRedeemed: 0,
          orders: [o],
        });
      } else {
        existing.orders.push(o);
        if (!loyaltyMatch) {
          existing.totalOrders += 1;
          if (isActiveOrder) existing.totalSpent += o.totalAmount;
        } else {
          existing.totalOrders = Math.max(loyaltyMatch.ordersCount, existing.orders.length);
          existing.pointsBalance = loyaltyMatch.points;
        }
        if (
          !existing.lastOrderAt ||
          new Date(o.createdAt).getTime() > new Date(existing.lastOrderAt).getTime()
        ) {
          existing.lastOrderAt = o.createdAt;
          if (o.customerName) existing.name = o.customerName;
        }
      }
    }

    const list = Array.from(grouped.values()).sort((a, b) => {
      if (b.pointsBalance !== a.pointsBalance) return b.pointsBalance - a.pointsBalance;
      const ta = a.lastOrderAt ? new Date(a.lastOrderAt).getTime() : 0;
      const tb = b.lastOrderAt ? new Date(b.lastOrderAt).getTime() : 0;
      return tb - ta;
    });

    const q = customerSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q),
    );
  }, [customerSearch, firebaseOrders, rtdbLoyaltyAccounts, serverCustomers]);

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
    <div className="min-h-screen bg-[#FFF5E9]/45 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col bg-[#4B101C] text-[#FFF5E9] shrink-0">
        <div className="p-6 border-b border-[#C7A36A]/25">
          <p className="font-display text-xl font-bold text-white">JOY&apos;S CAFE</p>
          <p className="text-xs text-[#C7A36A] mt-0.5">Admin Control Panel</p>
        </div>
        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {SIDEBAR_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#711B2B] text-white border border-[#C7A36A]/40'
                    : 'text-[#FFF5E9]/80 hover:bg-[#711B2B]/50 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'new-orders' && pendingAcceptanceCount > 0 && (
                  <span className="font-mono-num text-[11px] font-bold px-2 py-0.5 rounded bg-[#C7A36A] text-[#292323] shrink-0">
                    {pendingAcceptanceCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        <div className="p-4 border-t border-[#C7A36A]/20">
          <p className="text-xs text-[#FFF5E9]/70 truncate">
            Signed in as <strong className="text-white">{session.displayName}</strong>
          </p>
          {session.email && (
            <p className="text-[11px] text-[#C7A36A] truncate mb-2.5">{session.email}</p>
          )}
          <button
            type="button"
            onClick={onLogout}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold text-white cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Logout
          </button>
        </div>
      </aside>

      {/* Mobile Sidebar Drawer */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/50" onClick={() => setSidebarOpen(false)} />
          <aside className="relative z-10 w-64 bg-[#4B101C] text-[#FFF5E9] flex flex-col h-full">
            <div className="p-5 border-b border-[#C7A36A]/25 flex items-center justify-between">
              <span className="font-display text-lg font-bold text-white">JOY&apos;S CAFE</span>
              <button type="button" onClick={() => setSidebarOpen(false)}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {SIDEBAR_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setSidebarOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-sm font-medium ${
                      activeTab === item.id ? 'bg-[#711B2B] text-white' : 'text-[#FFF5E9]/85'
                    }`}
                  >
                    <span className="flex items-center gap-3 min-w-0">
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.id === 'new-orders' && pendingAcceptanceCount > 0 && (
                      <span className="font-mono-num text-[11px] font-bold px-2 py-0.5 rounded bg-[#C7A36A] text-[#292323]">
                        {pendingAcceptanceCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-[#C7A36A]/20">
              <button
                type="button"
                onClick={onLogout}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-white/10 text-xs font-semibold text-white"
              >
                <LogOut className="w-3.5 h-3.5" />
                Logout
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Workspace */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Utility Header */}
        <header className="bg-white border-b border-[#711B2B]/12 px-4 sm:px-6 h-16 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-[#711B2B]/20 text-[#711B2B]"
              aria-label="Open admin menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="font-display text-lg sm:text-xl font-bold text-[#292323]">
              {SIDEBAR_ITEMS.find((s) => s.id === activeTab)?.label || 'Dashboard'}
            </h1>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void handleRefreshAllData()}
              title="Refresh all admin panel data"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#711B2B]/25 bg-[#FFF5E9] text-xs font-semibold text-[#711B2B] hover:bg-[#711B2B] hover:text-white transition-colors disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{refreshing ? 'Refreshing...' : 'Refresh Data'}</span>
            </button>
            {notifPermission === 'default' && (
              <button
                type="button"
                onClick={() => void handleEnableBrowserNotif()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#711B2B]/25 bg-[#FFF5E9] text-xs font-semibold text-[#711B2B] cursor-pointer"
              >
                <Bell className="w-3.5 h-3.5" />
                Enable Alerts
              </button>
            )}
            <button
              type="button"
              onClick={() => playOrderChime()}
              title="Test order chime sound"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#711B2B]/20 text-xs font-medium text-[#292323] hover:bg-[#FFF5E9] cursor-pointer"
            >
              <Volume2 className="w-3.5 h-3.5 text-[#711B2B]" />
              <span className="hidden sm:inline">Test Sound</span>
            </button>
            <button
              type="button"
              disabled={downloadingQr}
              onClick={() => void handleDownloadCafeQr()}
              title="Download high-resolution Universal Cafe QR PNG"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#711B2B]/30 bg-[#FFF5E9] text-xs font-semibold text-[#711B2B] hover:bg-[#711B2B] hover:text-white transition-colors disabled:opacity-60 cursor-pointer"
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
              onClick={() => setActiveTab('analytics')}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#711B2B] text-white text-xs font-semibold hover:bg-[#4B101C] cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Sales Reports
            </button>
            <button
              type="button"
              onClick={() => setShowClearOrdersModal(true)}
              title="Delete all orders from Firebase /orders"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-300 bg-red-50 text-xs font-semibold text-red-800 hover:bg-red-700 hover:text-white transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Clear All Orders</span>
            </button>
            <button
              type="button"
              onClick={onLogout}
              title="Sign out of Admin Dashboard"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 text-xs font-semibold text-red-800 hover:bg-red-100 transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Logout</span>
            </button>
          </div>
        </header>

        {/* Clear All Orders Feedback / Firebase Sync Error Banner */}
        {clearOrdersBanner && (
          <div
            className={`mx-4 sm:mx-6 mt-4 rounded-xl px-4 py-3 text-xs sm:text-sm border flex items-center justify-between gap-3 ${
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
          <div className="mx-4 sm:mx-6 mt-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 px-4 py-3 text-xs sm:text-sm">
            Firebase Realtime Database <code className="font-mono-num">/orders</code> sync notice:{' '}
            {rtdbSyncError}
          </div>
        )}

        {/* Live New Order Banner */}
        {liveAlert && (
          <div className="mx-4 sm:mx-6 mt-4 rounded-xl bg-[#711B2B] text-white px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 shadow-lg">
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

        {/* Active View Content */}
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

          {(activeTab === 'menu' || activeTab === 'categories') && (
            <AdminMenuSection
              token={session.token}
              mode={activeTab === 'categories' ? 'categories' : 'items'}
              categories={menuCategories}
              items={menuItems}
              onRefresh={() => {
                void loadCoreData();
                onStorefrontRefresh();
              }}
            />
          )}

          {activeTab === 'gallery' && (
            <AdminGallerySection
              token={session.token}
              refreshKey={refreshVersion}
              onRefresh={() => {
                void loadCoreData();
                onStorefrontRefresh();
              }}
            />
          )}

          {(activeTab === 'analytics' || activeTab === 'reports') && (
            <AdminAnalyticsSection
              orders={firebaseOrders}
              menuItems={menuItems}
              menuCategories={menuCategories}
            />
          )}

          {activeTab === 'customers' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-2xl font-bold text-[#292323]">
                    Customer Directory &amp; Loyalty Balances
                  </h2>
                  <p className="text-xs text-[#292323]/65">
                    Live synced with Firebase <code className="font-mono-num text-[#711B2B]">/loyalty</code> — view balances and manually add or adjust points.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="search"
                    value={customerSearch}
                    onChange={(e) => setCustomerSearch(e.target.value)}
                    placeholder="Search name or phone..."
                    className="px-3.5 py-2 rounded-lg border border-[#711B2B]/20 bg-white text-sm w-56"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setAdjustCustomer(null);
                      setAdjustPhoneInput('');
                      setAdjustNameInput('');
                      setAdjustDelta('50');
                      setAdjustReason('Bonus loyalty points from cafe');
                      setShowManualPhoneModal(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#711B2B] text-white text-xs font-semibold hover:bg-[#4B101C] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add / Adjust Points
                  </button>
                </div>
              </div>

              {customerNotice && (
                <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-sm text-emerald-900">
                  {customerNotice}
                </div>
              )}

              <div className="bg-white rounded-xl border border-[#711B2B]/12 overflow-x-auto">
                {customers.length === 0 ? (
                  <p className="p-8 text-center text-sm text-[#292323]/65">
                    No customer loyalty records yet. Customers appear automatically when they order with a 10-digit mobile number or when you add points manually.
                  </p>
                ) : (
                  <table className="w-full text-left text-xs sm:text-sm min-w-[760px]">
                    <thead className="bg-[#FFF5E9]/45 text-[#292323]/65 border-b border-[#292323]/10 text-xs">
                      <tr>
                        <th className="py-3 px-4">Customer</th>
                        <th className="py-3 px-4">Orders</th>
                        <th className="py-3 px-4">Total Spent</th>
                        <th className="py-3 px-4">Loyalty Points</th>
                        <th className="py-3 px-4">Last Updated</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#292323]/8">
                      {customers.map((c) => {
                        const expanded = expandedCustomerId === c.id;
                        const hasPhone = Boolean(normalizeLoyaltyPhone(c.phone));
                        return (
                          <tr key={`${c.phone}-${c.id}`} className="align-top">
                            <td colSpan={6} className="p-0">
                              <div className="grid grid-cols-6 items-center px-4 py-3">
                                <div>
                                  <p className="font-semibold text-[#292323]">{c.name}</p>
                                  <p className="text-xs text-[#292323]/65 font-mono-num">
                                    {c.phone}
                                  </p>
                                </div>
                                <div className="font-mono-num">{c.totalOrders}</div>
                                <div className="font-mono-num font-semibold text-emerald-700">
                                  ₹{c.totalSpent}
                                </div>
                                <div className="font-mono-num font-bold text-[#711B2B]">
                                  {c.pointsBalance} pts
                                </div>
                                <div className="text-xs font-mono-num text-[#292323]/70">
                                  {c.lastOrderAt
                                    ? new Date(c.lastOrderAt).toLocaleDateString('en-IN')
                                    : '—'}
                                </div>
                                <div className="text-right space-x-2">
                                  {hasPhone && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setShowManualPhoneModal(false);
                                        setAdjustCustomer(c);
                                        setAdjustDelta('10');
                                        setAdjustReason('Bonus points from cafe');
                                      }}
                                      className="px-2.5 py-1 rounded border border-[#711B2B]/25 text-xs font-semibold text-[#711B2B] hover:bg-[#FFF5E9] cursor-pointer"
                                    >
                                      Adjust Points
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedCustomerId(expanded ? null : c.id)
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#292323]/15 text-xs cursor-pointer"
                                  >
                                    {expanded ? (
                                      <ChevronUp className="w-3.5 h-3.5" />
                                    ) : (
                                      <ChevronDown className="w-3.5 h-3.5" />
                                    )}
                                    History
                                  </button>
                                </div>
                              </div>
                              {expanded && (
                                <div className="bg-[#FFF5E9]/45 px-6 py-3 border-t border-[#711B2B]/10 space-y-1.5">
                                  {c.orders.length === 0 ? (
                                    <p className="text-xs text-[#292323]/60">No orders in active queue for this phone number.</p>
                                  ) : (
                                    c.orders.map((ord) => (
                                      <div
                                        key={ord.id}
                                        className="flex items-center justify-between text-xs py-1"
                                      >
                                        <span className="font-mono-num font-semibold text-[#711B2B]">
                                          {ord.orderNumber}
                                        </span>
                                        <span className="font-mono-num text-[#292323]/70">
                                          {new Date(ord.createdAt).toLocaleString('en-IN')}
                                        </span>
                                        <span>{ord.orderStatus}</span>
                                        <span>{ord.paymentStatus}</span>
                                        <span className="font-mono-num font-bold">
                                          ₹{ord.totalAmount}
                                        </span>
                                      </div>
                                    ))
                                  )}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}

          {activeTab === 'feedback' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-2xl font-bold text-[#292323]">
                    Customer Feedback Moderation
                  </h2>
                  <p className="text-xs text-[#292323]/65">
                    Approve verified customer reviews to display them on the homepage and feedback wall, or reply directly.
                  </p>
                </div>
                <div className="flex gap-2">
                  <select
                    value={fbStatusFilter}
                    onChange={(e) => setFbStatusFilter(e.target.value)}
                    className="px-3 py-2 rounded-lg border border-[#711B2B]/20 bg-white text-xs"
                  >
                    <option value="all">All Statuses</option>
                    <option value="pending">Pending Review</option>
                    <option value="approved">Approved</option>
                    <option value="rejected">Rejected</option>
                  </select>
                  <select
                    value={fbRatingFilter}
                    onChange={(e) => setFbRatingFilter(e.target.value)}
                    className="px-3 py-2 rounded-lg border border-[#711B2B]/20 bg-white text-xs"
                  >
                    <option value="all">All Ratings</option>
                    <option value="5">5 Stars</option>
                    <option value="4">4 Stars</option>
                    <option value="3">3 Stars</option>
                    <option value="2">2 Stars</option>
                    <option value="1">1 Star</option>
                  </select>
                </div>
              </div>

              {feedbackList.length === 0 ? (
                <div className="bg-white rounded-xl border border-[#711B2B]/12 p-10 text-center text-sm text-[#292323]/65">
                  No customer feedback matching these filters.
                </div>
              ) : (
                <div className="space-y-4">
                  {feedbackList.map((fb) => (
                    <div
                      key={fb.id}
                      className="bg-white rounded-xl border border-[#711B2B]/12 p-5 space-y-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <p className="font-semibold text-[#292323]">
                            {fb.customerName}{' '}
                            {fb.customerPhone && (
                              <span className="text-xs font-mono-num text-[#292323]/60 ml-1">
                                ({fb.customerPhone})
                              </span>
                            )}
                          </p>
                          <p className="text-xs text-[#292323]/65 mt-0.5">
                            Overall: {fb.overallRating}/5 · Food: {fb.foodRating}/5 · Service:{' '}
                            {fb.serviceRating}/5 · Staff: {fb.staffRating}/5
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`text-xs font-semibold ${
                              fb.status === 'approved'
                                ? 'text-emerald-700'
                                : fb.status === 'rejected'
                                  ? 'text-red-700'
                                  : 'text-amber-700'
                            }`}
                          >
                            {fb.status}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleModerateFeedback(fb.id, 'approved')}
                            className="px-2.5 py-1 rounded bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleModerateFeedback(fb.id, 'rejected')}
                            className="px-2.5 py-1 rounded bg-red-700 text-white text-xs font-semibold cursor-pointer"
                          >
                            Reject
                          </button>
                        </div>
                      </div>
                      {fb.comment && <p className="text-sm text-[#292323]/85">{fb.comment}</p>}
                      <div className="flex gap-2 pt-2 border-t border-[#292323]/8">
                        <input
                          type="text"
                          value={replyDrafts[fb.id] ?? fb.adminReply ?? ''}
                          onChange={(e) =>
                            setReplyDrafts((prev) => ({ ...prev, [fb.id]: e.target.value }))
                          }
                          placeholder="Write an official response from JOY'S CAFE..."
                          className="flex-1 px-3 py-1.5 rounded-lg border border-[#711B2B]/20 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            void handleModerateFeedback(
                              fb.id,
                              undefined,
                              replyDrafts[fb.id] ?? fb.adminReply ?? '',
                            )
                          }
                          className="px-3 py-1.5 rounded-lg bg-[#711B2B] text-white text-xs font-semibold cursor-pointer"
                        >
                          Save Reply
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'loyalty' && (
            <div className="space-y-8">
              {/* Live Customer Loyalty Balances from Firebase /loyalty/{phone} */}
              <div className="bg-white rounded-xl border border-[#711B2B]/12 p-5 sm:p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-2xl font-bold text-[#292323]">
                      Customer Loyalty Balances
                    </h2>
                    <p className="text-xs text-[#292323]/65 mt-0.5">
                      Live synced with Firebase Realtime Database{' '}
                      <code className="font-mono-num text-[#711B2B]">/loyalty/{'{phone}'}</code> ·
                      1 Point per ₹10 spent · 1 Point = ₹1 discount at checkout.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setAdjustCustomer(null);
                      setAdjustPhoneInput('');
                      setAdjustNameInput('');
                      setAdjustDelta('50');
                      setAdjustReason('Bonus loyalty points from cafe');
                      setShowManualPhoneModal(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#711B2B] text-white text-xs font-semibold hover:bg-[#4B101C] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add / Adjust Points by Phone
                  </button>
                </div>

                {customerNotice && (
                  <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-sm text-emerald-900">
                    {customerNotice}
                  </div>
                )}

                {rtdbLoyaltyAccounts.length === 0 ? (
                  <p className="py-6 text-center text-sm text-[#292323]/65">
                    No customer loyalty accounts in Firebase{' '}
                    <code className="font-mono-num text-[#711B2B]">/loyalty</code> yet. Use{' '}
                    <strong>Add / Adjust Points by Phone</strong> or wait for customers to order
                    with their mobile number.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs sm:text-sm min-w-[680px]">
                      <thead className="bg-[#FFF5E9]/45 text-[#292323]/65 border-b border-[#292323]/10 text-xs">
                        <tr>
                          <th className="py-2.5 px-3">Mobile Number</th>
                          <th className="py-2.5 px-3">Customer</th>
                          <th className="py-2.5 px-3">Points Balance</th>
                          <th className="py-2.5 px-3">Orders</th>
                          <th className="py-2.5 px-3">Total Spent</th>
                          <th className="py-2.5 px-3">Last Updated</th>
                          <th className="py-2.5 px-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#292323]/8">
                        {rtdbLoyaltyAccounts.map((acc) => (
                          <tr key={acc.phone}>
                            <td className="py-3 px-3 font-mono-num font-semibold text-[#292323]">
                              {acc.phone}
                            </td>
                            <td className="py-3 px-3 text-[#292323]/85">
                              {acc.name || 'Cafe Member'}
                            </td>
                            <td className="py-3 px-3 font-mono-num font-bold text-[#711B2B]">
                              {acc.points} pts
                            </td>
                            <td className="py-3 px-3 font-mono-num">{acc.ordersCount}</td>
                            <td className="py-3 px-3 font-mono-num font-semibold text-emerald-700">
                              ₹{acc.totalSpent}
                            </td>
                            <td className="py-3 px-3 text-xs font-mono-num text-[#292323]/70">
                              {acc.lastUpdated
                                ? new Date(acc.lastUpdated).toLocaleDateString('en-IN')
                                : '—'}
                            </td>
                            <td className="py-3 px-3 text-right">
                              <button
                                type="button"
                                onClick={() => {
                                  setShowManualPhoneModal(false);
                                  setAdjustCustomer({
                                    id: 0,
                                    name: acc.name || 'Cafe Member',
                                    phone: acc.phone,
                                    email: '',
                                    totalOrders: acc.ordersCount,
                                    totalSpent: acc.totalSpent,
                                    lastOrderAt: acc.lastUpdated,
                                    pointsBalance: acc.points,
                                    lifetimeEarned: acc.points,
                                    lifetimeRedeemed: 0,
                                    orders: [],
                                  });
                                  setAdjustDelta('10');
                                  setAdjustReason('Bonus points from cafe');
                                }}
                                className="px-2.5 py-1 rounded border border-[#711B2B]/25 text-xs font-semibold text-[#711B2B] hover:bg-[#FFF5E9] cursor-pointer"
                              >
                                Adjust Points
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <AdminSettingsSection
                token={session.token}
                tab="loyalty"
                refreshKey={refreshVersion}
                onSettingsSaved={onStorefrontRefresh}
              />
            </div>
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

          {(activeTab === 'wifi' ||
            activeTab === 'instagram-card' ||
            activeTab === 'owner-account') && (
            <AdminWifiInstagramSection
              token={session.token}
              session={session}
              tab={activeTab}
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

          {activeTab === 'messages' && (
            <div className="space-y-4">
              <h2 className="font-display text-2xl font-bold text-[#292323]">
                Contact Form Messages
              </h2>
              {contactMessages.length === 0 ? (
                <div className="bg-white rounded-xl border border-[#711B2B]/12 p-10 text-center text-sm text-[#292323]/65">
                  No contact inquiries received yet.
                </div>
              ) : (
                <div className="space-y-3">
                  {contactMessages.map((m) => (
                    <div
                      key={m.id}
                      className="bg-white rounded-xl border border-[#711B2B]/12 p-5 space-y-1.5"
                    >
                      <div className="flex flex-wrap justify-between gap-2 text-xs text-[#292323]/65">
                        <span className="font-semibold text-sm text-[#292323]">
                          {m.name} · <span className="font-mono-num">{m.phone}</span>
                          {m.email ? ` · ${m.email}` : ''}
                        </span>
                        <span className="font-mono-num">
                          {new Date(m.createdAt).toLocaleString('en-IN')}
                        </span>
                      </div>
                      <p className="text-sm text-[#292323]/85 pt-1">{m.message}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Adjust / Add Loyalty Points Modal (writes directly to Firebase /loyalty/{phone}) */}
      {(adjustCustomer || showManualPhoneModal) && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleAdjustPoints}
            className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 border border-[#711B2B]/15 shadow-xl"
          >
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-display text-xl font-bold text-[#711B2B]">
                {showManualPhoneModal
                  ? 'Add / Adjust Loyalty Points'
                  : `Adjust Points — ${adjustCustomer?.name}`}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setAdjustCustomer(null);
                  setShowManualPhoneModal(false);
                }}
                className="p-1 rounded hover:bg-[#FFF5E9] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {showManualPhoneModal ? (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold mb-1">
                    Customer 10-Digit Mobile Number *
                  </label>
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={12}
                    required
                    value={adjustPhoneInput}
                    onChange={(e) => setAdjustPhoneInput(e.target.value)}
                    placeholder="e.g. 9876543210"
                    className="w-full px-3 py-2 rounded-lg border border-[#711B2B]/20 text-sm font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">
                    Customer Name (Optional)
                  </label>
                  <input
                    type="text"
                    value={adjustNameInput}
                    onChange={(e) => setAdjustNameInput(e.target.value)}
                    placeholder="e.g. Rahul Sharma"
                    className="w-full px-3 py-2 rounded-lg border border-[#711B2B]/20 text-sm"
                  />
                </div>
              </div>
            ) : (
              <p className="text-xs text-[#292323]/70">
                Mobile: <strong className="font-mono-num">{adjustCustomer?.phone}</strong> ·
                Current Balance:{' '}
                <strong className="font-mono-num text-[#711B2B]">
                  {adjustCustomer?.pointsBalance} pts
                </strong>
              </p>
            )}

            <div>
              <label className="block text-xs font-semibold mb-1">
                Points Delta (use negative number like -20 to deduct)
              </label>
              <input
                type="number"
                required
                value={adjustDelta}
                onChange={(e) => setAdjustDelta(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-[#711B2B]/20 text-sm font-mono-num"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Reason / Note</label>
              <input
                type="text"
                required
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-[#711B2B]/20 text-sm"
              />
            </div>

            <div className="flex gap-2 justify-end pt-1">
              <button
                type="button"
                disabled={adjustSaving}
                onClick={() => {
                  setAdjustCustomer(null);
                  setShowManualPhoneModal(false);
                }}
                className="px-4 py-2 rounded-lg border border-[#292323]/20 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={adjustSaving}
                className="px-4 py-2 rounded-lg bg-[#711B2B] text-white text-xs font-semibold hover:bg-[#4B101C] disabled:opacity-60 cursor-pointer"
              >
                {adjustSaving ? 'Saving...' : 'Save to Firebase'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Clear All Orders Confirmation Modal */}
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
              <strong>0 orders</strong> and <strong>₹0 revenue</strong>. Menu items and cafe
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
