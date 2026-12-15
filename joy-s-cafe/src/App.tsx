import { useCallback, useEffect, useState } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import { MessageCircle } from 'lucide-react';
import { apiRequest } from './lib/api';
import {
  DEFAULT_GALLERY_IMAGES,
  DEFAULT_MENU_CATEGORIES,
  DEFAULT_PUBLIC_SETTINGS,
} from './lib/defaultCatalog';
import {
  subscribeToRtdbCafeLocation,
  subscribeToRtdbGpsEnabled,
  subscribeToRtdbTrackingStages,
} from './lib/firebaseRtdb';
import {
  exchangeFirebaseUserForAdminSession,
  signOutAdmin,
  subscribeToAdminAuthState,
} from './lib/firebaseAdminAuth';
import {
  formatTableLabel,
  purgeLegacyOrderStorage,
  readTableFromUrlOrSession,
  SCANNED_TABLE_STORAGE_KEY,
} from './lib/orderTracking';
import type {
  AdminSession,
  CartEntry,
  FeedbackEntry,
  FoodCategory,
  FoodItem,
  FoodItemOption,
  GalleryImageEntry,
  OrderRecord,
  PageRoute,
  PublicCafeSettings,
} from './types';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Navbar } from './components/Navbar';
import { Footer } from './components/Footer';
import { ThankYouModal } from './components/ThankYouModal';
import { InstagramCardGenerator } from './components/InstagramCardGenerator';
import type { EntertainmentActivity } from './components/PostOrderEntertainment';
import { HomePage } from './pages/HomePage';
import { MenuPage } from './pages/MenuPage';
import { AboutPage } from './pages/AboutPage';
import { GalleryPage } from './pages/GalleryPage';
import { ContactPage } from './pages/ContactPage';
import { WiFiPage } from './pages/WiFiPage';
import { FeedbackPage } from './pages/FeedbackPage';
import { OrdersPage } from './pages/OrdersPage';
import { CartPage } from './pages/CartPage';
import { AdminLoginPage } from './pages/AdminLoginPage';
import { AdminDashboardPage } from './pages/AdminDashboardPage';

const CART_STORAGE_KEY = 'joys_cafe_cart_v1';
const LAST_ORDER_ID_KEY = 'joys_cafe_last_order_id_v1';
const LAST_ORDER_PHONE_KEY = 'joys_cafe_last_order_phone_v1';
const ACTIVE_PAGE_KEY = 'joys_cafe_active_page_v1';

function getRtdbBaseUrl(): string {
  const raw =
    typeof import.meta !== 'undefined' && import.meta.env
      ? String(import.meta.env.VITE_FIREBASE_DATABASE_URL || '').trim()
      : '';
  return raw.replace(/\/+$/, '');
}

function subscribeToRtdbPublicSettings(
  onUpdate: (partial: Partial<PublicCafeSettings>) => void,
): () => void {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) {
    return () => {};
  }

  let stopped = false;
  let lastSerialized = '';

  const pollSettings = async () => {
    if (stopped) return;
    try {
      const res = await fetch(`${baseUrl}/settings.json`, {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data: unknown = await res.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) return;

      const serialized = JSON.stringify(data);
      if (serialized === lastSerialized) return;
      lastSerialized = serialized;

      const raw = data as Record<string, unknown>;
      const nextPartial: Partial<PublicCafeSettings> = {};

      if (typeof raw.cafeName === 'string' && raw.cafeName.trim()) {
        nextPartial.cafeName = raw.cafeName.trim();
      }
      if (typeof raw.address === 'string') {
        nextPartial.address = raw.address;
      }
      if (typeof raw.openingHours === 'string' && raw.openingHours.trim()) {
        nextPartial.openingHours = raw.openingHours.trim();
      }
      if (typeof raw.snacksTiming === 'string' && raw.snacksTiming.trim()) {
        nextPartial.snacksTiming = raw.snacksTiming.trim();
      }
      if (typeof raw.contactNumber === 'string') {
        nextPartial.contactNumber = raw.contactNumber;
      }
      if (typeof raw.whatsappNumber === 'string') {
        nextPartial.whatsappNumber = raw.whatsappNumber;
      }
      if (typeof raw.googleMapsUrl === 'string' && raw.googleMapsUrl.trim()) {
        nextPartial.googleMapsUrl = raw.googleMapsUrl.trim();
      }
      if (typeof raw.logoUrl === 'string') {
        nextPartial.logoUrl = raw.logoUrl;
      }
      if (typeof raw.ordersPaused === 'boolean') {
        nextPartial.ordersPaused = raw.ordersPaused;
      }
      if (typeof raw.pauseMessage === 'string' && raw.pauseMessage.trim()) {
        nextPartial.pauseMessage = raw.pauseMessage.trim();
      }
      if (typeof raw.dineInEnabled === 'boolean') {
        nextPartial.dineInEnabled = raw.dineInEnabled;
      }
      if (typeof raw.takeawayEnabled === 'boolean') {
        nextPartial.takeawayEnabled = raw.takeawayEnabled;
      }
      if (typeof raw.deliveryEnabled === 'boolean') {
        nextPartial.deliveryEnabled = raw.deliveryEnabled;
      }

      if (Object.keys(nextPartial).length > 0 && !stopped) {
        onUpdate(nextPartial);
      }
    } catch {
      // Ignore transient network errors
    }
  };

  void pollSettings();
  const intervalId = window.setInterval(() => {
    void pollSettings();
  }, 5000);

  return () => {
    stopped = true;
    window.clearInterval(intervalId);
  };
}

function readInitialCart(): CartEntry[] {
  try {
    const raw = localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function readSavedOrderId(): string {
  try {
    return String(localStorage.getItem(LAST_ORDER_ID_KEY) || '').trim().toUpperCase();
  } catch {
    return '';
  }
}

function readSavedOrderPhone(): string {
  try {
    return String(localStorage.getItem(LAST_ORDER_PHONE_KEY) || '').trim();
  } catch {
    return '';
  }
}

function readInitialPage(): PageRoute {
  try {
    const savedOrder = readSavedOrderId();
    const savedPage = String(localStorage.getItem(ACTIVE_PAGE_KEY) || '').trim() as PageRoute;
    const validStorefrontPages: PageRoute[] = [
      'home',
      'menu',
      'about',
      'gallery',
      'contact',
      'wifi',
      'feedback',
      'orders',
      'cart',
    ];
    if (savedOrder && (savedPage === 'orders' || !savedPage)) {
      return 'orders';
    }
    if (validStorefrontPages.includes(savedPage)) {
      return savedPage;
    }
  } catch {
    // Ignore storage errors
  }
  return 'home';
}

export default function App() {
  const [currentPage, setCurrentPage] = useState<PageRoute>(readInitialPage);
  const [menuCategorySlug, setMenuCategorySlug] = useState<string | undefined>(undefined);
  const [feedbackOrderPrefill, setFeedbackOrderPrefill] = useState<string | undefined>(undefined);

  const [settings, setSettings] = useState<PublicCafeSettings>(DEFAULT_PUBLIC_SETTINGS);
  const [categories, setCategories] = useState<FoodCategory[]>(DEFAULT_MENU_CATEGORIES);
  const [reviews, setReviews] = useState<FeedbackEntry[]>([]);
  const [galleryImages, setGalleryImages] = useState<GalleryImageEntry[]>(DEFAULT_GALLERY_IMAGES);
  const [cart, setCart] = useState<CartEntry[]>(readInitialCart);
  const [scannedTable, setScannedTable] = useState<string>(readTableFromUrlOrSession);

  const [adminSession, setAdminSession] = useState<AdminSession | null>(null);
  const [adminAuthChecking, setAdminAuthChecking] = useState(true);
  const [adminAuthNotice, setAdminAuthNotice] = useState('');

  const [thankYouOrder, setThankYouOrder] = useState<OrderRecord | null>(null);
  const [thankYouWhatsappUrl, setThankYouWhatsappUrl] = useState<string>('');
  const [cardModalOrder, setCardModalOrder] = useState<OrderRecord | null>(null);
  const [activeTrackOrder, setActiveTrackOrder] = useState<OrderRecord | null>(null);
  const [savedOrderId, setSavedOrderId] = useState<string>(readSavedOrderId);
  const [savedOrderPhone, setSavedOrderPhone] = useState<string>(readSavedOrderPhone);
  const [activeTrackToken, setActiveTrackToken] = useState('');
  const [pendingEntertainment, setPendingEntertainment] = useState<EntertainmentActivity>(null);

  const [gmpQuotaExceeded, setGmpQuotaExceeded] = useState(false);
  const [cartToast, setCartToast] = useState<string | null>(null);

  const loadStorefront = useCallback(async () => {
    try {
      const [settingsRes, menuRes, revRes, galRes] = await Promise.all([
        apiRequest<PublicCafeSettings>('/api/settings/public'),
        apiRequest<{ categories: FoodCategory[] }>('/api/menu'),
        apiRequest<{ reviews: FeedbackEntry[] }>('/api/feedback/approved'),
        apiRequest<{ images: GalleryImageEntry[] }>('/api/gallery'),
      ]);
      if (settingsRes && typeof settingsRes === 'object' && !Array.isArray(settingsRes)) {
        setSettings((prev) => ({ ...DEFAULT_PUBLIC_SETTINGS, ...prev, ...settingsRes }));
      }
      if (Array.isArray(menuRes?.categories)) {
        setCategories(menuRes.categories);
      }
      if (Array.isArray(revRes?.reviews)) {
        setReviews(revRes.reviews);
      }
      if (Array.isArray(galRes?.images)) {
        setGalleryImages(galRes.images);
      }
    } catch {
      // Keep graceful defaults if offline or initializing
    }
  }, []);

  useEffect(() => {
    purgeLegacyOrderStorage();
    void loadStorefront();
  }, [loadStorefront]);

  useEffect(() => {
    const unsubSettings = subscribeToRtdbPublicSettings((partial) => {
      setSettings((prev) => ({ ...prev, ...partial }));
    });
    return () => {
      unsubSettings();
    };
  }, []);

  useEffect(() => {
    try {
      if (
        currentPage === 'orders' ||
        currentPage === 'home' ||
        currentPage === 'menu' ||
        currentPage === 'cart'
      ) {
        localStorage.setItem(ACTIVE_PAGE_KEY, currentPage);
      }
    } catch {
      // Ignore storage errors
    }
  }, [currentPage]);

  useEffect(() => {
    const onResume = () => {
      if (document.visibilityState === 'visible') {
        const latestOrderId = readSavedOrderId();
        if (latestOrderId) {
          setSavedOrderId(latestOrderId);
          setCurrentPage((prev) => (prev === 'home' ? 'orders' : prev));
        }
      }
    };
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('focus', onResume);
    return () => {
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('focus', onResume);
    };
  }, []);

  useEffect(() => {
    const unsubStages = subscribeToRtdbTrackingStages((stages) => {
      setSettings((prev) => ({ ...prev, trackingStages: stages }));
    });
    const unsubLocation = subscribeToRtdbCafeLocation((loc) => {
      setSettings((prev) => ({
        ...prev,
        cafeLatitude: loc.lat,
        cafeLongitude: loc.lng,
        geoRadiusMeters: loc.radius,
      }));
    });
    const unsubGpsEnabled = subscribeToRtdbGpsEnabled((enabled) => {
      setSettings((prev) => ({
        ...prev,
        geoCheckEnabled: enabled,
      }));
    });
    return () => {
      unsubStages();
      unsubLocation();
      unsubGpsEnabled();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeToAdminAuthState((user) => {
      if (!active) return;
      if (!user) {
        setAdminSession(null);
        setAdminAuthChecking(false);
        return;
      }

      setAdminAuthChecking(true);
      void exchangeFirebaseUserForAdminSession(user)
        .then((session) => {
          if (!active) return;
          setAdminSession(session);
          setAdminAuthNotice('');
        })
        .catch(() => {
          if (!active) return;
          setAdminSession(null);
          setAdminAuthNotice('Your admin session expired. Please sign in again.');
          void signOutAdmin().catch(() => {});
        })
        .finally(() => {
          if (active) {
            setAdminAuthChecking(false);
          }
        });
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (adminAuthChecking) return;
    if (currentPage === 'admin-login' && adminSession) {
      setCurrentPage('admin-dashboard');
    } else if (currentPage === 'admin-dashboard' && !adminSession) {
      setCurrentPage('admin-login');
    }
  }, [adminAuthChecking, adminSession, currentPage]);

  useEffect(() => {
    let closed = false;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    ws.onopen = () => {
      if (closed) {
        ws.close();
      }
    };
    ws.onerror = () => {
      // Ignore transient WebSocket errors
    };
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data) as { type?: string };
        if (msg.type === 'menu:updated' || msg.type === 'settings:updated') {
          void loadStorefront();
        }
      } catch {
        // Ignore non-JSON frames
      }
    };
    return () => {
      closed = true;
      if (ws.readyState === WebSocket.OPEN) {
        ws.close();
      }
    };
  }, [loadStorefront]);

  useEffect(() => {
    try {
      localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
    } catch {
      // Ignore storage quota issues
    }
  }, [cart]);

  useEffect(() => {
    const onQuota = () => setGmpQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuota);
  }, []);

  const navigate = (page: PageRoute, extra?: string) => {
    if (page === 'menu') {
      setMenuCategorySlug(extra);
    } else if (page === 'feedback' && extra) {
      setFeedbackOrderPrefill(extra);
    } else if (page === 'orders') {
      const latestId = readSavedOrderId();
      if (latestId && !savedOrderId) {
        setSavedOrderId(latestId);
      }
    }
    setCurrentPage(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleAddToCart = (item: FoodItem, option: FoodItemOption | null, quantity: number) => {
    const key = `${item.id}:${option?.id ?? 'base'}`;
    const unitPrice = option ? option.price : item.price;
    const optionLabel = option ? option.label : '';

    setCart((prev) => {
      const existing = prev.find((c) => c.key === key);
      if (existing) {
        return prev.map((c) =>
          c.key === key ? { ...c, quantity: Math.min(50, c.quantity + quantity) } : c,
        );
      }
      return [
        ...prev,
        {
          key,
          foodItemId: item.id,
          optionId: option?.id ?? null,
          name: item.name,
          optionLabel,
          unitPrice,
          quantity,
          vegType: item.vegType,
          imageUrl: item.imageUrl,
          illustrationKey: item.illustrationKey,
        },
      ];
    });

    setCartToast(`Added ${item.name}${optionLabel ? ` (${optionLabel})` : ''} to cart`);
    setTimeout(() => setCartToast(null), 2400);
  };

  const handleUpdateQty = (key: string, quantity: number) => {
    if (quantity <= 0) {
      setCart((prev) => prev.filter((c) => c.key !== key));
    } else {
      setCart((prev) =>
        prev.map((c) => (c.key === key ? { ...c, quantity: Math.min(50, quantity) } : c)),
      );
    }
  };

  const handleRemoveCartItem = (key: string) => {
    setCart((prev) => prev.filter((c) => c.key !== key));
  };

  const handleOrderConfirmed = (
    order: OrderRecord,
    accessToken: string,
    whatsappOrderUrl?: string,
  ) => {
    const upperOrderId = String(order.orderNumber || '').trim().toUpperCase();
    const phone = String(order.customerPhone || '').trim();
    try {
      if (upperOrderId) localStorage.setItem(LAST_ORDER_ID_KEY, upperOrderId);
      if (phone) localStorage.setItem(LAST_ORDER_PHONE_KEY, phone);
      localStorage.setItem(ACTIVE_PAGE_KEY, 'orders');
    } catch {
      // Ignore storage errors
    }

    setActiveTrackOrder(order);
    setSavedOrderId(upperOrderId);
    setSavedOrderPhone(phone);
    setActiveTrackToken(accessToken);
    setPendingEntertainment(null);
    setThankYouWhatsappUrl(whatsappOrderUrl || '');
    setThankYouOrder(order);
    setCurrentPage('orders');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const cartCount = cart.reduce((sum, entry) => sum + entry.quantity, 0);
  const waDigits = String(settings?.whatsappNumber ?? '').replace(/\D/g, '');
  const waFloatingUrl = waDigits
    ? `https://wa.me/${waDigits.length === 10 ? `91${waDigits}` : waDigits}?text=${encodeURIComponent(
        "Hello JOY'S CAFE! I would like to inquire about an order.",
      )}`
    : null;

  const handleAdminLogout = useCallback(() => {
    setAdminSession(null);
    setAdminAuthNotice('');
    void signOutAdmin().catch(() => {});
    setCurrentPage('admin-login');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  if (currentPage === 'admin-dashboard' && adminSession) {
    return (
      <ErrorBoundary>
        <AdminDashboardPage
          session={adminSession}
          onLogout={handleAdminLogout}
          onStorefrontRefresh={() => void loadStorefront()}
          onSessionUpdated={setAdminSession}
        />
      </ErrorBoundary>
    );
  }

  const mapsApiKey = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim();

  const storefrontContent = (
    <div className="min-h-screen flex flex-col bg-[#FFF5E9] text-[#292323]">
      {gmpQuotaExceeded && (
        <div
          id="gmp-quota-banner"
          className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm"
        >
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      <Navbar
        currentPage={currentPage}
        onNavigate={(p) => navigate(p)}
        cartCount={cartCount}
        cafeName={settings.cafeName}
        logoUrl={settings.logoUrl}
        tableLabel={formatTableLabel(scannedTable)}
        activeOrderId={savedOrderId}
      />

      {scannedTable && currentPage !== 'admin-login' && (
        <div className="bg-[#711B2B] text-white border-b border-[#C7A36A]/40 px-4 py-2 text-center text-xs sm:text-sm font-semibold flex items-center justify-center gap-3 flex-wrap">
          <span>
            Dining at{' '}
            <span className="font-mono-num text-[#C7A36A] font-bold">
              {formatTableLabel(scannedTable)}
            </span>{' '}
            · Table QR Locked for Checkout
          </span>
          {!(
            typeof window !== 'undefined' &&
            new URLSearchParams(window.location.search).get('table')
          ) && (
            <button
              type="button"
              onClick={() => {
                setScannedTable('');
                try {
                  sessionStorage.removeItem(SCANNED_TABLE_STORAGE_KEY);
                } catch {
                  // Ignore storage restrictions
                }
              }}
              className="text-[11px] underline text-[#FFF5E9]/85 hover:text-white cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>
      )}

      {settings.ordersPaused && currentPage !== 'admin-login' && (
        <div className="bg-amber-50 border-b border-amber-200 px-4 py-2.5 text-center text-xs sm:text-sm text-amber-950 font-medium">
          {settings.pauseMessage}
        </div>
      )}

      <main className="flex-1">
        {currentPage === 'home' && (
          <HomePage
            settings={settings}
            categories={categories}
            reviews={reviews}
            galleryImages={galleryImages}
            onNavigate={navigate}
            onAddToCart={handleAddToCart}
          />
        )}

        {currentPage === 'menu' && (
          <MenuPage
            categories={categories}
            settings={settings}
            initialCategorySlug={menuCategorySlug}
            onAddToCart={handleAddToCart}
          />
        )}

        {currentPage === 'about' && <AboutPage settings={settings} onNavigate={navigate} />}

        {currentPage === 'gallery' && <GalleryPage images={galleryImages} />}

        {currentPage === 'contact' && <ContactPage settings={settings} />}

        {currentPage === 'wifi' && <WiFiPage settings={settings} />}

        {currentPage === 'feedback' && (
          <FeedbackPage
            settings={settings}
            reviews={reviews}
            initialOrderNumber={feedbackOrderPrefill}
            onSubmitted={() => void loadStorefront()}
          />
        )}

        {currentPage === 'orders' && (
          <OrdersPage
            activeTrackOrder={activeTrackOrder}
            initialOrderId={savedOrderId}
            initialOrderPhone={savedOrderPhone}
            activeTrackToken={activeTrackToken}
            trackingStages={settings.trackingStages}
            initialEntertainment={pendingEntertainment}
            cardEnabled={settings.instagramCard?.isEnabled ?? true}
            onOpenCard={(ord) => setCardModalOrder(ord)}
            onNavigate={navigate}
          />
        )}

        {currentPage === 'cart' && (
          <CartPage
            cart={cart}
            settings={settings}
            scannedTable={scannedTable}
            onUpdateQty={handleUpdateQty}
            onRemoveItem={handleRemoveCartItem}
            onClearCart={() => setCart([])}
            onOrderConfirmed={handleOrderConfirmed}
            onNavigate={(p) => navigate(p)}
          />
        )}

        {(currentPage === 'admin-login' || (currentPage === 'admin-dashboard' && !adminSession)) && (
          <AdminLoginPage
            cafeName={settings.cafeName}
            logoUrl={settings.logoUrl}
            authChecking={adminAuthChecking}
            authNotice={adminAuthNotice}
            onLoginSuccess={(sess) => {
              setAdminSession(sess);
              setAdminAuthNotice('');
              void loadStorefront();
              navigate('admin-dashboard');
            }}
            onNavigate={(p) => navigate(p)}
          />
        )}
      </main>

      <Footer settings={settings} onNavigate={(p) => navigate(p)} />

      {cartToast && (
        <div className="fixed bottom-20 sm:bottom-6 left-1/2 -translate-x-1/2 z-40 rounded-lg bg-[#4B101C] text-white px-4 py-2.5 text-xs sm:text-sm font-medium shadow-xl border border-[#C7A36A]/40">
          {cartToast}
        </div>
      )}

      {waFloatingUrl ? (
        <a
          href={waFloatingUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Chat on WhatsApp"
          className="fixed bottom-5 right-5 z-40 w-12 h-12 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white shadow-lg flex items-center justify-center transition-transform hover:scale-105"
        >
          <MessageCircle className="w-6 h-6" />
        </a>
      ) : (
        <button
          type="button"
          onClick={() => navigate('contact')}
          aria-label="Contact JOY'S CAFE"
          className="fixed bottom-5 right-5 z-40 w-12 h-12 rounded-full bg-[#711B2B] hover:bg-[#4B101C] text-white shadow-lg flex items-center justify-center transition-transform hover:scale-105 cursor-pointer"
        >
          <MessageCircle className="w-6 h-6" />
        </button>
      )}

      {thankYouOrder && (
        <ThankYouModal
          order={thankYouOrder}
          whatsappOrderUrl={thankYouWhatsappUrl}
          cardEnabled={settings.instagramCard?.isEnabled ?? true}
          onTrackOrder={() => {
            setPendingEntertainment(null);
            setThankYouOrder(null);
            navigate('orders');
          }}
          onBackHome={() => {
            setPendingEntertainment(null);
            setThankYouOrder(null);
            navigate('home');
          }}
          onCreateCard={() => {
            const ord = thankYouOrder;
            setPendingEntertainment(null);
            setThankYouOrder(null);
            navigate('orders');
            setCardModalOrder(ord);
          }}
          onOpenEntertainment={(activity) => {
            setPendingEntertainment(activity);
            setThankYouOrder(null);
            navigate('orders');
          }}
        />
      )}

      {cardModalOrder && (
        <InstagramCardGenerator
          order={cardModalOrder}
          settings={settings}
          onClose={() => setCardModalOrder(null)}
        />
      )}
    </div>
  );

  return (
    <ErrorBoundary>
      {mapsApiKey ? (
        <APIProvider apiKey={mapsApiKey} libraries={['marker']} language="en" region="IN">
          {storefrontContent}
        </APIProvider>
      ) : (
        storefrontContent
      )}
    </ErrorBoundary>
  );
}
