import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Copy,
  Crosshair,
  Download,
  ExternalLink,
  Loader2,
  MapPin,
  MessageCircle,
  Plus,
  QrCode,
  Save,
  Send,
  ShieldCheck,
  Timer,
  Trash2,
  Upload,
} from 'lucide-react';
import { get, ref, update } from 'firebase/database';
import { apiRequest } from '../../lib/api';
import {
  downloadUniversalCafeQrPng,
  generateUniversalCafeQrDataUrl,
  getUniversalCafeUrl,
} from '../../lib/cafeQrExport';
import {
  clearOrdersInRtdb,
  rtdb,
  saveCafeConfigToRtdb,
  saveCafeLocationToRtdb,
  saveGpsEnabledToRtdb,
} from '../../lib/firebaseRtdb';
import { DEFAULT_TRACKING_STAGES, normalizeTrackingStages } from '../../lib/orderTracking';
import type { LoyaltyReward, TrackingStageConfig } from '../../types';

interface AdminSettingsSectionProps {
  token: string;
  tab: 'cafe' | 'whatsapp' | 'loyalty';
  refreshKey?: number;
  onSettingsSaved: () => void;
  onOpenWhatsappTab?: () => void;
}

interface AdminSettingsData {
  cafeName: string;
  logoUrl: string;
  heroImageUrl: string;
  aboutImageUrl: string;
  contactNumber: string;
  whatsappNumber: string;
  address: string;
  googleMapsUrl: string;
  openingHours: string;
  snacksTiming: string;
  ordersPaused: boolean;
  pauseMessage: string;
  dineInEnabled: boolean;
  takeawayEnabled: boolean;
  deliveryEnabled: boolean;
  guestCheckoutEnabled: boolean;
  loyaltyEarnPerRupees: number;
  loyaltyPointsPerUnit: number;
  loyaltyRedemptionRupeesPerPoint: number;
  loyaltyMinRedeemPoints: number;
  loyaltyRewards: LoyaltyReward[];
  soundAlertsEnabled: boolean;
  geoCheckEnabled: boolean;
  cafeLatitude: number;
  cafeLongitude: number;
  geoRadiusMeters: number;
  trackingStages: TrackingStageConfig;
  waOwnerCountryCode: string;
  waOwnerNumber: string;
  waOwnerDisplay: string;
  waOwnerE164?: string;
}

const COUNTRY_CODES = [
  { code: '+91', label: '+91 (India)' },
  { code: '+1', label: '+1 (US / Canada)' },
  { code: '+44', label: '+44 (UK)' },
  { code: '+971', label: '+971 (UAE)' },
  { code: '+65', label: '+65 (Singapore)' },
  { code: '+61', label: '+61 (Australia)' },
  { code: '+977', label: '+977 (Nepal)' },
];

function validateAdminWhatsappInput(countryCode: string, localNumber: string): string | null {
  const trimmed = String(localNumber ?? '').trim();
  if (!trimmed) {
    return 'Please enter the Admin WhatsApp Number.';
  }
  const ccDigits = String(countryCode ?? '').replace(/\D/g, '') || '91';
  let digits = String(trimmed ?? '').replace(/\D/g, '');
  if (digits.startsWith(ccDigits) && digits.length > 10) {
    digits = digits.slice(ccDigits.length);
  }
  digits = String(digits ?? '').replace(/^0+/, '');
  if (ccDigits === '91') {
    if (!/^[6-9]\d{9}$/.test(digits)) {
      return 'Please enter a valid 10-digit Indian mobile number starting with 6–9.';
    }
  } else if (digits.length < 7 || digits.length > 14) {
    return 'Please enter a valid WhatsApp phone number (7 to 14 digits).';
  }
  return null;
}

function normalizeWaFields(countryCode: string, localNumber: string) {
  const ccDigits = String(countryCode ?? '+91').replace(/\D/g, '') || '91';
  let digits = String(localNumber ?? '').replace(/\D/g, '');
  if (digits.startsWith(ccDigits) && digits.length > 10) {
    digits = digits.slice(ccDigits.length);
  }
  digits = digits.replace(/^0+/, '');
  const e164 = `${ccDigits}${digits}`;
  return {
    waOwnerCountryCode: `+${ccDigits}`,
    waOwnerNumber: digits,
    waOwnerDisplay: `+${ccDigits} ${digits}`,
    waOwnerE164: e164,
    whatsappNumber: `+${ccDigits} ${digits}`,
  };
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

export function AdminSettingsSection({
  token,
  tab,
  refreshKey = 0,
  onSettingsSaved,
  onOpenWhatsappTab,
}: AdminSettingsSectionProps) {
  const [settings, setSettings] = useState<AdminSettingsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingWa, setTestingWa] = useState(false);
  const [testWaUrl, setTestWaUrl] = useState('');
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [resettingData, setResettingData] = useState(false);
  const [locatingCafe, setLocatingCafe] = useState(false);
  const [togglingGps, setTogglingGps] = useState(false);
  const [downloadingQr, setDownloadingQr] = useState(false);
  const [universalQrPreviewUrl, setUniversalQrPreviewUrl] = useState('');
  const [copiedQrLink, setCopiedQrLink] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const universalCafeUrl = getUniversalCafeUrl();

  useEffect(() => {
    let active = true;
    generateUniversalCafeQrDataUrl(universalCafeUrl)
      .then((dataUrl) => {
        if (active) setUniversalQrPreviewUrl(dataUrl);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [universalCafeUrl]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [sRes, rtdbSnap] = await Promise.all([
        apiRequest<{ settings: AdminSettingsData }>('/api/admin/settings', {
          token,
        }).catch(() => ({ settings: {} as AdminSettingsData })),
        get(ref(rtdb, 'settings')).catch(() => null),
      ]);

      const rtdbVal =
        rtdbSnap && rtdbSnap.exists() && rtdbSnap.val() && typeof rtdbSnap.val() === 'object'
          ? (rtdbSnap.val() as Partial<AdminSettingsData>)
          : {};

      const merged = {
        ...sRes.settings,
        ...rtdbVal,
      };

      const rawWaNumber =
        (typeof rtdbVal.waOwnerNumber === 'string' && rtdbVal.waOwnerNumber.trim()) ||
        (typeof rtdbVal.whatsappNumber === 'string' && rtdbVal.whatsappNumber.trim()) ||
        merged.waOwnerNumber ||
        merged.whatsappNumber ||
        '8376990095';

      const waNorm = normalizeWaFields(
        (typeof rtdbVal.waOwnerCountryCode === 'string' && rtdbVal.waOwnerCountryCode.trim()) ||
          merged.waOwnerCountryCode ||
          '+91',
        rawWaNumber,
      );

      setSettings({
        ...merged,
        ...waNorm,
        geoCheckEnabled:
          typeof merged.geoCheckEnabled === 'boolean' ? merged.geoCheckEnabled : false,
        cafeLatitude: Number.isFinite(merged.cafeLatitude) ? merged.cafeLatitude : 28.5406295,
        cafeLongitude: Number.isFinite(merged.cafeLongitude) ? merged.cafeLongitude : 77.1851131,
        geoRadiusMeters: merged.geoRadiusMeters || 80,
        trackingStages: normalizeTrackingStages(merged.trackingStages || DEFAULT_TRACKING_STAGES),
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load settings.',
      });
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshKey]);

  const handleToggleGpsLock = async (nextEnabled: boolean) => {
    if (!settings || togglingGps) return;
    setFeedback(null);
    setTogglingGps(true);
    const prevEnabled = settings.geoCheckEnabled;
    const nextSettings: AdminSettingsData = {
      ...settings,
      geoCheckEnabled: nextEnabled,
    };
    setSettings(nextSettings);

    try {
      await apiRequest('/api/admin/settings', {
        method: 'PUT',
        token,
        body: { geoCheckEnabled: nextEnabled },
      });
      const updatedAt = new Date().toISOString();
      await Promise.allSettled([
        saveGpsEnabledToRtdb(nextEnabled),
        saveCafeLocationToRtdb({
          lat: nextSettings.cafeLatitude,
          lng: nextSettings.cafeLongitude,
          radius: nextSettings.geoRadiusMeters || 80,
          enabled: nextEnabled,
          updatedAt,
        }),
      ]);
      setFeedback({
        type: 'ok',
        text: nextEnabled
          ? `GPS Geofencing Lock turned ON (${nextSettings.geoRadiusMeters || 80}m radius enforced at checkout) and saved to Firebase /settings/gpsEnabled.`
          : 'GPS Geofencing Lock turned OFF — orders allowed from anywhere (saved to Firebase /settings/gpsEnabled).',
      });
      onSettingsSaved();
    } catch (err) {
      setSettings((curr) => (curr ? { ...curr, geoCheckEnabled: prevEnabled } : curr));
      setFeedback({
        type: 'err',
        text:
          err instanceof Error
            ? err.message
            : 'Unable to update GPS Geofencing Lock. Please try again.',
      });
    } finally {
      setTogglingGps(false);
    }
  };

  const handleSetCurrentLocationAsCafe = () => {
    if (!settings) return;
    setFeedback(null);
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setFeedback({
        type: 'err',
        text: 'GPS geolocation is not supported by this browser. Enter coordinates manually instead.',
      });
      return;
    }

    setLocatingCafe(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const nextLat = Number(pos.coords.latitude.toFixed(7));
        const nextLng = Number(pos.coords.longitude.toFixed(7));
        const nextRadius = Math.max(10, Math.round(settings.geoRadiusMeters || 80));
        const currentGpsEnabled = Boolean(settings.geoCheckEnabled);
        const nextSettings: AdminSettingsData = {
          ...settings,
          cafeLatitude: nextLat,
          cafeLongitude: nextLng,
          geoRadiusMeters: nextRadius,
          geoCheckEnabled: currentGpsEnabled,
        };
        setSettings(nextSettings);

        try {
          const normalizedStages = normalizeTrackingStages(nextSettings.trackingStages);
          await apiRequest('/api/admin/settings', {
            method: 'PUT',
            token,
            body: {
              ...nextSettings,
              trackingStages: normalizedStages,
            },
          });
          const updatedAt = new Date().toISOString();
          await Promise.allSettled([
            saveCafeConfigToRtdb({
              gpsEnabled: currentGpsEnabled,
              trackingStages: normalizedStages,
              geoCheckEnabled: currentGpsEnabled,
              cafeLatitude: nextLat,
              cafeLongitude: nextLng,
              geoRadiusMeters: nextRadius,
              updatedAt,
            }),
            saveGpsEnabledToRtdb(currentGpsEnabled),
            saveCafeLocationToRtdb({
              lat: nextLat,
              lng: nextLng,
              radius: nextRadius,
              enabled: currentGpsEnabled,
              updatedAt,
            }),
          ]);

          setFeedback({
            type: 'ok',
            text: `Cafe location set to ${nextLat}, ${nextLng} (${nextRadius}m radius) and saved live to Firebase /settings/location.`,
          });
          onSettingsSaved();
        } catch (err) {
          setFeedback({
            type: 'err',
            text:
              err instanceof Error
                ? err.message
                : 'Coordinates captured, but saving to server failed. Click Save Changes to retry.',
          });
        } finally {
          setLocatingCafe(false);
        }
      },
      (err) => {
        setLocatingCafe(false);
        const msg =
          err.code === err.PERMISSION_DENIED
            ? 'Location permission was denied. Please allow location access in your browser and try again.'
            : 'Unable to read current GPS location. Please ensure GPS is enabled and try again.';
        setFeedback({ type: 'err', text: msg });
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 },
    );
  };

  const handleDownloadCafeQr = async () => {
    setFeedback(null);
    setDownloadingQr(true);
    try {
      await downloadUniversalCafeQrPng(settings?.cafeName || "JOY'S CAFE", universalCafeUrl);
      setFeedback({
        type: 'ok',
        text: `Downloaded high-resolution Universal Cafe QR PNG for ${universalCafeUrl}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to generate Cafe QR PNG.',
      });
    } finally {
      setDownloadingQr(false);
    }
  };

  const handleResetOrdersData = async () => {
    setResettingData(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>('/api/admin/data/reset', {
        method: 'POST',
        token,
      });
      await clearOrdersInRtdb().catch(() => {});
      setShowResetConfirm(false);
      setFeedback({
        type: 'ok',
        text: res.message || 'Orders, sales stats, customers, and messages have been reset.',
      });
      onSettingsSaved();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to reset admin data.',
      });
    } finally {
      setResettingData(false);
    }
  };

  const handleUploadSettingImage = async (
    e: ChangeEvent<HTMLInputElement>,
    field: 'heroImageUrl' | 'aboutImageUrl' | 'logoUrl',
  ) => {
    const file = e.target.files?.[0];
    if (!file || !settings) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const res = await apiRequest<{ imageUrl: string }>('/api/admin/upload', {
          method: 'POST',
          token,
          body: { filename: file.name, dataUrl: reader.result },
        });
        setSettings({ ...settings, [field]: res.imageUrl });
        setFeedback({ type: 'ok', text: 'Image uploaded. Click Save Changes to publish.' });
      } catch (err) {
        setFeedback({
          type: 'err',
          text: err instanceof Error ? err.message : 'Upload failed.',
        });
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setFeedback(null);

    if (tab === 'whatsapp') {
      const validationErr = validateAdminWhatsappInput(
        settings.waOwnerCountryCode || '+91',
        settings.waOwnerNumber || '',
      );
      if (validationErr) {
        setFeedback({ type: 'err', text: validationErr });
        return;
      }
    }

    setSaving(true);
    setTestWaUrl('');
    try {
      const normalizedStages = normalizeTrackingStages(settings.trackingStages);
      const waNorm = normalizeWaFields(
        settings.waOwnerCountryCode || '+91',
        settings.waOwnerNumber || settings.whatsappNumber || '',
      );
      const payload: AdminSettingsData = {
        ...settings,
        ...waNorm,
        trackingStages: normalizedStages,
      };
      setSettings(payload);

      await update(ref(rtdb, 'settings'), {
        waOwnerCountryCode: waNorm.waOwnerCountryCode,
        waOwnerNumber: waNorm.waOwnerNumber,
        waOwnerDisplay: waNorm.waOwnerDisplay,
        waOwnerE164: waNorm.waOwnerE164,
        whatsappNumber: waNorm.whatsappNumber,
        cafeName: payload.cafeName,
        ordersPaused: Boolean(payload.ordersPaused),
        pauseMessage: payload.pauseMessage || '',
        updatedAt: new Date().toISOString(),
      });

      await apiRequest('/api/admin/settings', {
        method: 'PUT',
        token,
        body: payload,
      }).catch(() => {});

      await Promise.allSettled([
        saveCafeConfigToRtdb({
          gpsEnabled: Boolean(payload.geoCheckEnabled),
          trackingStages: normalizedStages,
          geoCheckEnabled: Boolean(payload.geoCheckEnabled),
          cafeLatitude: payload.cafeLatitude,
          cafeLongitude: payload.cafeLongitude,
          geoRadiusMeters: payload.geoRadiusMeters,
          updatedAt: new Date().toISOString(),
        }),
        saveGpsEnabledToRtdb(Boolean(payload.geoCheckEnabled)),
      ]);

      setFeedback({
        type: 'ok',
        text:
          tab === 'whatsapp'
            ? `Admin WhatsApp Number (${waNorm.waOwnerDisplay}) saved! All new customer orders will automatically open WhatsApp to this updated number.`
            : 'Settings saved and synced live to Firebase Realtime Database & storefront.',
      });
      onSettingsSaved();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestNotification = async () => {
    if (!settings) return;
    setFeedback(null);
    setTestWaUrl('');

    const validationErr = validateAdminWhatsappInput(
      settings.waOwnerCountryCode || '+91',
      settings.waOwnerNumber || '',
    );
    if (validationErr) {
      setFeedback({ type: 'err', text: validationErr });
      return;
    }

    setTestingWa(true);
    try {
      const waNorm = normalizeWaFields(
        settings.waOwnerCountryCode || '+91',
        settings.waOwnerNumber || '',
      );
      await update(ref(rtdb, 'settings'), {
        ...waNorm,
        updatedAt: new Date().toISOString(),
      });

      const testUrl = `https://wa.me/${waNorm.waOwnerE164}?text=${encodeURIComponent(
        `Hello! Test order alert from ${settings.cafeName || "JOY'S CAFE"} Admin Panel.`,
      )}`;

      setSettings((prev) => (prev ? { ...prev, ...waNorm } : prev));
      setTestWaUrl(testUrl);
      setFeedback({
        type: 'ok',
        text: `Saved & opening pre-filled WhatsApp message for ${waNorm.waOwnerDisplay}.`,
      });
      openExternalLink(testUrl);
      onSettingsSaved();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to prepare test WhatsApp link.',
      });
    } finally {
      setTestingWa(false);
    }
  };

  if (loading || !settings) {
    return (
      <div className="bg-white rounded-xl border border-[#711B2B]/12 p-10 text-center text-sm text-[#292323]/65">
        Loading configuration...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-2xl font-bold text-[#292323]">
          {tab === 'cafe'
            ? 'Cafe Settings & Operations'
            : tab === 'whatsapp'
              ? 'WhatsApp Notification Settings'
              : 'Loyalty Rewards & Earning Rules'}
        </h2>
        <p className="text-xs text-[#292323]/65">
          {tab === 'cafe'
            ? 'Configure cafe timings, contact channels, ordering modes, sound alerts, and pause switches.'
            : tab === 'whatsapp'
              ? 'Manage the Admin WhatsApp Number that receives pre-filled customer order messages via direct WhatsApp links — no Meta Cloud API required.'
              : 'Set points earned per ₹100 paid and configure redeemable rewards.'}
        </p>
      </div>

      {feedback && (
        <div
          className={`rounded-lg px-4 py-3 text-sm border flex flex-wrap items-center justify-between gap-2 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{feedback.text}</span>
          {testWaUrl && (
            <a
              href={testWaUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Open Test WhatsApp Chat
            </a>
          )}
        </div>
      )}

      <form onSubmit={handleSave} className="bg-white rounded-xl border border-[#711B2B]/12 p-6 space-y-5">
        {tab === 'cafe' && (
          <>
            <div className="rounded-xl border-2 border-[#711B2B]/20 bg-[#FFF5E9]/55 p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-lg font-bold text-[#711B2B] flex items-center gap-2">
                    <MapPin className="w-4 h-4" />
                    GPS Geofencing &amp; Universal Table QR
                  </h3>
                  <p className="text-xs text-[#292323]/70 mt-0.5">
                    Cafe coordinates &amp; radius (default 80m) sync live to Firebase{' '}
                    <code className="font-mono-num text-[#711B2B]">/settings/location</code>.
                    Orders are verified by GPS geofencing and a 5-minute cooldown.
                  </p>
                </div>
                <span className="text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded">
                  5-Min Cooldown Active
                </span>
              </div>

              <div
                className={`rounded-xl border p-4 flex flex-wrap items-center justify-between gap-4 transition-colors ${
                  settings.geoCheckEnabled
                    ? 'bg-emerald-50/75 border-emerald-200'
                    : 'bg-amber-50/70 border-amber-200'
                }`}
              >
                <div className="space-y-1 max-w-xl">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-[#292323]">
                      GPS Geofencing Lock
                    </span>
                    <span
                      className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded ${
                        settings.geoCheckEnabled
                          ? 'bg-emerald-700 text-white'
                          : 'bg-amber-600 text-white'
                      }`}
                    >
                      {settings.geoCheckEnabled ? 'ON · In-Cafe Only' : 'OFF · Order From Anywhere'}
                    </span>
                  </div>
                  <p className="text-xs text-[#292323]/75">
                    Saved live at{' '}
                    <code className="font-mono-num text-[#711B2B]">/settings/gpsEnabled</code>.{' '}
                    {settings.geoCheckEnabled
                      ? `Customers must be within ${settings.geoRadiusMeters || 80}m of Joy's Cafe to place an order.`
                      : 'GPS verification and location warnings are hidden at checkout so you can test ordering from anywhere.'}
                  </p>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.geoCheckEnabled}
                  aria-label="Toggle GPS Geofencing Lock"
                  disabled={togglingGps}
                  onClick={() => void handleToggleGpsLock(!settings.geoCheckEnabled)}
                  className="inline-flex items-center gap-3 cursor-pointer disabled:opacity-60 shrink-0"
                >
                  <span
                    className={`relative inline-flex h-7 w-13 items-center rounded-full transition-colors ${
                      settings.geoCheckEnabled ? 'bg-emerald-600' : 'bg-[#292323]/30'
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                        settings.geoCheckEnabled ? 'translate-x-7' : 'translate-x-1'
                      }`}
                    />
                  </span>
                  <span className="text-xs font-bold uppercase tracking-wider text-[#292323] min-w-[30px] text-left">
                    {togglingGps ? '...' : settings.geoCheckEnabled ? 'ON' : 'OFF'}
                  </span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold mb-1">Cafe Latitude</label>
                  <input
                    type="number"
                    step="0.0000001"
                    value={settings.cafeLatitude}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        cafeLatitude: Number(e.target.value) || 28.5406295,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-[#711B2B]/20 bg-white text-sm font-mono-num"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold mb-1">Cafe Longitude</label>
                  <input
                    type="number"
                    step="0.0000001"
                    value={settings.cafeLongitude}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        cafeLongitude: Number(e.target.value) || 77.1851131,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-[#711B2B]/20 bg-white text-sm font-mono-num"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold mb-1">Allowed Radius (meters)</label>
                  <input
                    type="number"
                    min={10}
                    max={5000}
                    value={settings.geoRadiusMeters}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        geoRadiusMeters: Math.max(10, Math.round(Number(e.target.value) || 80)),
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-[#711B2B]/20 bg-white text-sm font-mono-num"
                  />
                  <p className="text-[11px] text-[#292323]/60 mt-1">Default: 80 meters</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-[#292323]/70">
                  Use your phone or laptop inside Joy&apos;s Cafe to save exact coordinates to{' '}
                  <code className="font-mono-num text-[#711B2B]">/settings/location</code>.
                </p>

                <button
                  type="button"
                  disabled={locatingCafe}
                  onClick={handleSetCurrentLocationAsCafe}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#711B2B] text-white text-xs font-semibold hover:bg-[#4B101C] disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {locatingCafe ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Crosshair className="w-3.5 h-3.5" />
                  )}
                  {locatingCafe
                    ? 'Detecting Cafe GPS...'
                    : 'Set Current Location as Cafe Location'}
                </button>
              </div>

              <div className="pt-4 border-t border-[#711B2B]/15 grid grid-cols-1 md:grid-cols-[auto_1fr] gap-5 items-center">
                <div className="flex justify-center md:justify-start">
                  <div className="bg-white p-2.5 rounded-xl border border-[#711B2B]/20 shadow-sm">
                    {universalQrPreviewUrl ? (
                      <img
                        src={universalQrPreviewUrl}
                        alt="Universal Joy's Cafe QR Code"
                        className="w-32 h-32 object-contain"
                      />
                    ) : (
                      <div className="w-32 h-32 flex items-center justify-center text-[#711B2B]/40">
                        <QrCode className="w-10 h-10" />
                      </div>
                    )}
                  </div>
                </div>

                <div className="space-y-2.5">
                  <div>
                    <p className="text-sm font-bold text-[#711B2B] flex items-center gap-1.5">
                      <QrCode className="w-4 h-4" />
                      Universal Cafe QR Code (Works on All Tables 1–15)
                    </p>
                    <p className="text-xs text-[#292323]/75 mt-0.5">
                      Print and place this single QR code on every table. Guests scan it to open
                      your menu, choose their Table Number (1–15) at checkout, and are verified via
                      GPS geofencing.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <code className="text-[11px] bg-white px-2.5 py-1.5 rounded-lg border border-[#711B2B]/15 font-mono-num text-[#711B2B] break-all">
                      {universalCafeUrl}
                    </code>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 pt-1">
                    <button
                      type="button"
                      disabled={downloadingQr}
                      onClick={() => void handleDownloadCafeQr()}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#711B2B] text-white text-xs font-semibold hover:bg-[#4B101C] disabled:opacity-60 transition-colors cursor-pointer"
                    >
                      {downloadingQr ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      {downloadingQr ? 'Generating PNG...' : 'Download Cafe QR'}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(universalCafeUrl);
                        setCopiedQrLink(true);
                        window.setTimeout(() => setCopiedQrLink(false), 1800);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#711B2B]/25 bg-white text-xs font-semibold text-[#711B2B] hover:bg-[#FFF5E9] cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      {copiedQrLink ? 'Copied!' : 'Copy Website URL'}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {(() => {
              const st = normalizeTrackingStages(settings.trackingStages);
              const t1 = st.receivedMins;
              const t2 = t1 + st.preparingMins;
              const t3 = t2 + st.platingMins;
              return (
                <div className="rounded-xl border border-[#711B2B]/20 bg-white p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="font-display text-lg font-bold text-[#711B2B] flex items-center gap-2">
                        <Timer className="w-4 h-4" />
                        Automatic Live Tracking Stage Durations
                      </h3>
                      <p className="text-xs text-[#292323]/70 mt-0.5">
                        Customer progress bars and countdown timers update automatically from each
                        order&apos;s <span className="font-mono-num">createdAt</span> timestamp in
                        Firebase Realtime Database.
                      </p>
                    </div>
                    <span className="font-mono-num text-xs font-bold text-[#711B2B] bg-[#FFF5E9] px-3 py-1 rounded border border-[#711B2B]/20">
                      Total Est: {st.totalEstimatedMins} mins
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div>
                      <label className="block text-xs font-semibold mb-1">
                        1. Order Received (mins)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={60}
                        value={settings.trackingStages.receivedMins}
                        onChange={(e) => {
                          const val = Math.max(1, Math.round(Number(e.target.value) || 1));
                          const nextSum =
                            val +
                            settings.trackingStages.preparingMins +
                            settings.trackingStages.platingMins;
                          setSettings({
                            ...settings,
                            trackingStages: {
                              ...settings.trackingStages,
                              receivedMins: val,
                              totalEstimatedMins: Math.max(
                                settings.trackingStages.totalEstimatedMins,
                                nextSum,
                              ),
                            },
                          });
                        }}
                        className="w-full px-3 py-2 rounded-lg border border-[#711B2B]/25 text-sm font-mono-num"
                      />
                      <p className="text-[11px] text-[#292323]/60 mt-1">0 to {t1} mins</p>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold mb-1">
                        2. Preparing Food (mins)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={120}
                        value={settings.trackingStages.preparingMins}
                        onChange={(e) => {
                          const val = Math.max(1, Math.round(Number(e.target.value) || 1));
                          const nextSum =
                            settings.trackingStages.receivedMins +
                            val +
                            settings.trackingStages.platingMins;
                          setSettings({
                            ...settings,
                            trackingStages: {
                              ...settings.trackingStages,
                              preparingMins: val,
                              totalEstimatedMins: Math.max(
                                settings.trackingStages.totalEstimatedMins,
                                nextSum,
                              ),
                            },
                          });
                        }}
                        className="w-full px-3 py-2 rounded-lg border border-[#711B2B]/25 text-sm font-mono-num"
                      />
                      <p className="text-[11px] text-[#292323]/60 mt-1">
                        {t1} to {t2} mins
                      </p>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold mb-1">
                        3. Plating Food (mins)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={60}
                        value={settings.trackingStages.platingMins}
                        onChange={(e) => {
                          const val = Math.max(1, Math.round(Number(e.target.value) || 1));
                          const nextSum =
                            settings.trackingStages.receivedMins +
                            settings.trackingStages.preparingMins +
                            val;
                          setSettings({
                            ...settings,
                            trackingStages: {
                              ...settings.trackingStages,
                              platingMins: val,
                              totalEstimatedMins: Math.max(
                                settings.trackingStages.totalEstimatedMins,
                                nextSum,
                              ),
                            },
                          });
                        }}
                        className="w-full px-3 py-2 rounded-lg border border-[#711B2B]/25 text-sm font-mono-num"
                      />
                      <p className="text-[11px] text-[#292323]/60 mt-1">
                        {t2} to {t3} mins
                      </p>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold mb-1">
                        Total Ready Estimate (mins)
                      </label>
                      <input
                        type="number"
                        min={t3}
                        max={240}
                        value={settings.trackingStages.totalEstimatedMins}
                        onChange={(e) => {
                          const val = Math.max(t3, Math.round(Number(e.target.value) || t3));
                          setSettings({
                            ...settings,
                            trackingStages: {
                              ...settings.trackingStages,
                              totalEstimatedMins: val,
                            },
                          });
                        }}
                        className="w-full px-3 py-2 rounded-lg border border-[#711B2B]/25 text-sm font-mono-num font-bold text-[#711B2B]"
                      />
                      <p className="text-[11px] text-[#292323]/60 mt-1">
                        Served after {t3} mins
                      </p>
                    </div>
                  </div>

                  <div className="rounded-lg bg-[#FFF5E9]/70 border border-[#711B2B]/12 px-3.5 py-2.5 text-xs text-[#292323]/80 flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[#711B2B]">Timeline Preview:</span>
                    <span className="font-mono-num">0–{t1}m Order Received</span>
                    <span>&rarr;</span>
                    <span className="font-mono-num">{t1}–{t2}m Preparing your food</span>
                    <span>&rarr;</span>
                    <span className="font-mono-num">{t2}–{t3}m Plating your food</span>
                    <span>&rarr;</span>
                    <span className="font-mono-num font-semibold text-emerald-800">
                      After {t3}m Served
                    </span>
                  </div>
                </div>
              );
            })()}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold mb-1">Cafe Brand Name</label>
                <input
                  type="text"
                  required
                  value={settings.cafeName}
                  onChange={(e) => setSettings({ ...settings, cafeName: e.target.value })}
                  className="w-full px-3.5 py-2 rounded-lg border border-[#711B2B]/20 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Cafe Logo URL / Upload</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={settings.logoUrl}
                    onChange={(e) => setSettings({ ...settings, logoUrl: e.target.value })}
                    placeholder="Optional logo URL"
                    className="flex-1 px-3 py-2 rounded-lg border border-[#711B2B]/20 text-xs"
                  />
                  <label className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-[#FFF5E9] border border-[#711B2B]/20 text-xs font-semibold text-[#711B2B] cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={(e) => void handleUploadSettingImage(e, 'logoUrl')}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Contact Phone Number</label>
                <input
                  type="tel"
                  value={settings.contactNumber}
                  onChange={(e) => setSettings({ ...settings, contactNumber: e.target.value })}
                  placeholder="e.g., +91 98XXXXXXXX"
                  className="w-full px-3.5 py-2 rounded-lg border border-[#711B2B]/20 text-sm font-mono-num"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Public WhatsApp Number</label>
                <input
                  type="tel"
                  value={settings.whatsappNumber}
                  onChange={(e) => setSettings({ ...settings, whatsappNumber: e.target.value })}
                  placeholder="9198XXXXXXXX (for customer chat button)"
                  className="w-full px-3.5 py-2 rounded-lg border border-[#711B2B]/20 text-sm font-mono-num"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Opening Hours</label>
                <input
                  type="text"
                  value={settings.openingHours}
                  onChange={(e) => setSettings({ ...settings, openingHours: e.target.value })}
                  className="w-full px-3.5 py-2 rounded-lg border border-[#711B2B]/20 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Snack&apos;s &amp; More Timings</label>
                <input
                  type="text"
                  value={settings.snacksTiming}
                  onChange={(e) => setSettings({ ...settings, snacksTiming: e.target.value })}
                  className="w-full px-3.5 py-2 rounded-lg border border-[#711B2B]/20 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Cafe Street Address</label>
                <input
                  type="text"
                  value={settings.address}
                  onChange={(e) => setSettings({ ...settings, address: e.target.value })}
                  placeholder="Optional street address"
                  className="w-full px-3.5 py-2 rounded-lg border border-[#711B2B]/20 text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-[#292323]/10">
              <div>
                <label className="block text-xs font-semibold mb-1">Hero Banner Photo URL</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={settings.heroImageUrl}
                    onChange={(e) => setSettings({ ...settings, heroImageUrl: e.target.value })}
                    className="flex-1 px-3 py-2 rounded-lg border border-[#711B2B]/20 text-xs"
                  />
                  <label className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-[#FFF5E9] border border-[#711B2B]/20 text-xs font-semibold text-[#711B2B] cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={(e) => void handleUploadSettingImage(e, 'heroImageUrl')}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">About Page Photo URL</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={settings.aboutImageUrl}
                    onChange={(e) => setSettings({ ...settings, aboutImageUrl: e.target.value })}
                    className="flex-1 px-3 py-2 rounded-lg border border-[#711B2B]/20 text-xs"
                  />
                  <label className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-[#FFF5E9] border border-[#711B2B]/20 text-xs font-semibold text-[#711B2B] cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={(e) => void handleUploadSettingImage(e, 'aboutImageUrl')}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-2 border-t border-[#292323]/10 text-sm">
              <label className="flex items-center gap-2.5">
                <input
                  type="checkbox"
                  checked={settings.dineInEnabled}
                  onChange={(e) => setSettings({ ...settings, dineInEnabled: e.target.checked })}
                />
                <span>Enable Dine-In (Table Number)</span>
              </label>
              <label className="flex items-center gap-2.5">
                <input
                  type="checkbox"
                  checked={settings.takeawayEnabled}
                  onChange={(e) => setSettings({ ...settings, takeawayEnabled: e.target.checked })}
                />
                <span>Enable Takeaway</span>
              </label>
              <label className="flex items-center gap-2.5">
                <input
                  type="checkbox"
                  checked={settings.deliveryEnabled}
                  onChange={(e) => setSettings({ ...settings, deliveryEnabled: e.target.checked })}
                />
                <span>Enable Home Delivery</span>
              </label>
              <label className="flex items-center gap-2.5">
                <input
                  type="checkbox"
                  checked={settings.guestCheckoutEnabled}
                  onChange={(e) =>
                    setSettings({ ...settings, guestCheckoutEnabled: e.target.checked })
                  }
                />
                <span>Allow Guest Ordering</span>
              </label>
              <label className="flex items-center gap-2.5">
                <input
                  type="checkbox"
                  checked={settings.soundAlertsEnabled}
                  onChange={(e) =>
                    setSettings({ ...settings, soundAlertsEnabled: e.target.checked })
                  }
                />
                <span>Play New Order Sound Chime</span>
              </label>
            </div>

            <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-4 space-y-3">
              <label className="flex items-center gap-2.5 font-semibold text-sm text-amber-950">
                <input
                  type="checkbox"
                  checked={settings.ordersPaused}
                  onChange={(e) => setSettings({ ...settings, ordersPaused: e.target.checked })}
                />
                <span>Temporarily Pause New Online Orders</span>
              </label>
              <input
                type="text"
                value={settings.pauseMessage}
                onChange={(e) => setSettings({ ...settings, pauseMessage: e.target.value })}
                placeholder="Message displayed when orders are paused..."
                className="w-full px-3 py-2 rounded-lg border border-amber-300 bg-white text-xs"
              />
            </div>

            {onOpenWhatsappTab && (
              <div className="rounded-xl border border-[#711B2B]/15 bg-[#FFF5E9]/70 p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <p className="text-sm font-bold text-[#711B2B] flex items-center gap-1.5">
                    <MessageCircle className="w-4 h-4" />
                    WhatsApp Order Link Settings
                  </p>
                  <p className="text-xs text-[#292323]/75">
                    Saved Admin WhatsApp Number:{' '}
                    <strong className="font-mono-num text-[#292323]">
                      {settings.waOwnerDisplay || '+91 8376990095'}
                    </strong>{' '}
                    · <strong className="text-emerald-700">Direct WhatsApp Link Active</strong>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onOpenWhatsappTab}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#711B2B] text-white text-xs font-semibold hover:bg-[#4B101C] cursor-pointer"
                >
                  Edit Admin WhatsApp Number
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </>
        )}

        {tab === 'whatsapp' && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="rounded-xl border border-[#711B2B]/15 bg-[#FFF5E9]/70 p-4 space-y-1">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#711B2B]">
                  Currently Saved Admin WhatsApp Number
                </p>
                <p className="font-mono-num text-lg font-bold text-[#292323]">
                  {settings.waOwnerDisplay || '+91 8376990095'}
                </p>
                <p className="text-xs text-[#292323]/65">
                  Pre-filled order messages automatically open WhatsApp to this number.
                </p>
              </div>

              <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 space-y-1">
                <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
                  Direct WhatsApp Link Mode
                </p>
                <p className="text-base font-bold flex items-center gap-1.5 text-emerald-700">
                  <CheckCircle2 className="w-4 h-4" />
                  Active &amp; Ready (No API Required)
                </p>
                <p className="text-xs text-emerald-950/75 font-mono-num truncate">
                  https://wa.me/{settings.waOwnerE164 || '918376990095'}?text=...
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-[#711B2B]/20 bg-[#FFF5E9]/35 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-lg font-bold text-[#711B2B]">
                    Admin WhatsApp Number (Dynamic &amp; Editable)
                  </h3>
                  <p className="text-xs text-[#292323]/70">
                    Updating this number takes effect immediately for every new customer order
                    without any API keys or code changes.
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#711B2B]">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Admin Protected
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-4">
                  <label
                    htmlFor="wa-country-code"
                    className="block text-xs font-semibold text-[#292323] mb-1"
                  >
                    Country Code
                  </label>
                  <select
                    id="wa-country-code"
                    value={settings.waOwnerCountryCode || '+91'}
                    onChange={(e) =>
                      setSettings({ ...settings, waOwnerCountryCode: e.target.value })
                    }
                    className="w-full px-3 py-2.5 rounded-lg border border-[#711B2B]/25 bg-white text-sm font-mono-num"
                  >
                    {COUNTRY_CODES.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-8">
                  <label
                    htmlFor="wa-owner-number"
                    className="block text-xs font-semibold text-[#292323] mb-1"
                  >
                    Admin WhatsApp Number
                  </label>
                  <input
                    id="wa-owner-number"
                    type="tel"
                    required
                    value={settings.waOwnerNumber}
                    onChange={(e) => setSettings({ ...settings, waOwnerNumber: e.target.value })}
                    placeholder={
                      (settings.waOwnerCountryCode || '+91') === '+91'
                        ? 'Enter 10-digit WhatsApp mobile number (e.g., 8376990095)'
                        : 'Enter WhatsApp number without country code'
                    }
                    className="w-full px-3.5 py-2.5 rounded-lg border border-[#711B2B]/25 bg-white text-sm font-mono-num focus:outline-none focus:border-[#711B2B]"
                  />
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-[#292323]/12 bg-[#FFF5E9]/30 p-4 space-y-2">
              <p className="text-xs font-bold uppercase tracking-wider text-[#292323]/65">
                How Customer Order WhatsApp Messages Work
              </p>
              <p className="text-xs text-[#292323]/75">
                When a guest clicks <strong>Place Order</strong>, their order is saved immediately
                in your Admin Panel (under <strong>New Orders</strong>) and a pre-filled WhatsApp
                chat opens automatically with their Order ID, Name, Mobile, Items &amp; Quantities,
                Total Amount, Order Type / Table Number, and Special Instructions so they can hit
                Send directly to{' '}
                <strong className="font-mono-num">
                  {settings.waOwnerDisplay || '+91 8376990095'}
                </strong>
                .
              </p>
            </div>
          </>
        )}

        {tab === 'loyalty' && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-semibold mb-1">Spend Unit (₹)</label>
                <input
                  type="number"
                  min={1}
                  value={settings.loyaltyEarnPerRupees}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      loyaltyEarnPerRupees: Math.max(1, Number(e.target.value) || 100),
                    })
                  }
                  className="w-full px-3.5 py-2 rounded-lg border border-[#711B2B]/20 text-sm font-mono-num"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Points per Unit</label>
                <input
                  type="number"
                  min={0}
                  value={settings.loyaltyPointsPerUnit}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      loyaltyPointsPerUnit: Math.max(0, Number(e.target.value) || 1),
                    })
                  }
                  className="w-full px-3.5 py-2 rounded-lg border border-[#711B2B]/20 text-sm font-mono-num"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Value per Point (₹)</label>
                <input
                  type="number"
                  min={1}
                  value={settings.loyaltyRedemptionRupeesPerPoint}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      loyaltyRedemptionRupeesPerPoint: Math.max(1, Number(e.target.value) || 1),
                    })
                  }
                  className="w-full px-3.5 py-2 rounded-lg border border-[#711B2B]/20 text-sm font-mono-num"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Minimum Redeem Points</label>
                <input
                  type="number"
                  min={1}
                  value={settings.loyaltyMinRedeemPoints}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      loyaltyMinRedeemPoints: Math.max(1, Number(e.target.value) || 10),
                    })
                  }
                  className="w-full px-3.5 py-2 rounded-lg border border-[#711B2B]/20 text-sm font-mono-num"
                />
              </div>
            </div>

            <div className="pt-4 border-t border-[#292323]/10 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-sm text-[#292323]">Redeemable Rewards Catalog</h3>
                <button
                  type="button"
                  onClick={() =>
                    setSettings({
                      ...settings,
                      loyaltyRewards: [
                        ...settings.loyaltyRewards,
                        {
                          id: `reward-${Date.now().toString(36)}`,
                          title: 'New Reward',
                          description: 'Discount on your order',
                          pointsRequired: 10,
                          discountAmount: 50,
                          isActive: true,
                        },
                      ],
                    })
                  }
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#711B2B] hover:underline cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Reward
                </button>
              </div>

              {settings.loyaltyRewards.map((rw, idx) => (
                <div
                  key={rw.id}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 p-3 rounded-lg border border-[#711B2B]/15 bg-[#FFF5E9]/30 items-center"
                >
                  <input
                    type="text"
                    value={rw.title}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        loyaltyRewards: settings.loyaltyRewards.map((r, i) =>
                          i === idx ? { ...r, title: e.target.value } : r,
                        ),
                      })
                    }
                    placeholder="Title"
                    className="sm:col-span-3 px-2.5 py-1.5 rounded border border-[#711B2B]/20 bg-white text-xs"
                  />
                  <input
                    type="text"
                    value={rw.description}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        loyaltyRewards: settings.loyaltyRewards.map((r, i) =>
                          i === idx ? { ...r, description: e.target.value } : r,
                        ),
                      })
                    }
                    placeholder="Description"
                    className="sm:col-span-4 px-2.5 py-1.5 rounded border border-[#711B2B]/20 bg-white text-xs"
                  />
                  <input
                    type="number"
                    min={1}
                    value={rw.pointsRequired}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        loyaltyRewards: settings.loyaltyRewards.map((r, i) =>
                          i === idx ? { ...r, pointsRequired: Number(e.target.value) || 1 } : r,
                        ),
                      })
                    }
                    title="Points Required"
                    className="sm:col-span-2 px-2.5 py-1.5 rounded border border-[#711B2B]/20 bg-white text-xs font-mono-num"
                  />
                  <input
                    type="number"
                    min={1}
                    value={rw.discountAmount}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        loyaltyRewards: settings.loyaltyRewards.map((r, i) =>
                          i === idx ? { ...r, discountAmount: Number(e.target.value) || 1 } : r,
                        ),
                      })
                    }
                    title="Discount ₹"
                    className="sm:col-span-1 px-2 py-1.5 rounded border border-[#711B2B]/20 bg-white text-xs font-mono-num"
                  />
                  <label className="sm:col-span-1 flex items-center gap-1 text-xs">
                    <input
                      type="checkbox"
                      checked={rw.isActive}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          loyaltyRewards: settings.loyaltyRewards.map((r, i) =>
                            i === idx ? { ...r, isActive: e.target.checked } : r,
                          ),
                        })
                      }
                    />
                    On
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setSettings({
                        ...settings,
                        loyaltyRewards: settings.loyaltyRewards.filter((_, i) => i !== idx),
                      })
                    }
                    className="sm:col-span-1 text-red-700 flex justify-end cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </>
        )}

        <div className="pt-2 flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={saving || testingWa}
            className="inline-flex items-center gap-2 px-6 py-2.5 rounded-lg bg-[#711B2B] text-white text-sm font-semibold hover:bg-[#4B101C] disabled:opacity-60 cursor-pointer"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Saving...' : 'Save Changes'}
          </button>

          {tab === 'whatsapp' && (
            <button
              type="button"
              disabled={saving || testingWa}
              onClick={() => void handleTestNotification()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg border border-emerald-700/35 bg-emerald-50 text-emerald-800 text-sm font-semibold hover:bg-emerald-100 disabled:opacity-60 cursor-pointer"
            >
              <Send className="w-4 h-4" />
              {testingWa ? 'Opening WhatsApp...' : 'Test WhatsApp Link'}
            </button>
          )}
        </div>
      </form>

      {tab === 'cafe' && (
        <div className="bg-white rounded-xl border border-red-200 p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-xl">
            <h3 className="font-display text-lg font-bold text-red-900">
              Reset Orders &amp; Sales Data
            </h3>
            <p className="text-xs text-[#292323]/70 mt-1">
              Clear all test or old orders, sales totals, customer order history, loyalty logs,
              feedback, and contact messages, and restart order IDs from JC-1001. Your food menu,
              categories, gallery photos, cafe settings, and owner login remain untouched.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowResetConfirm(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-red-300 bg-red-50 text-red-800 text-xs font-semibold hover:bg-red-100 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
            Reset Orders &amp; Sales
          </button>
        </div>
      )}

      {showResetConfirm && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 border border-red-200 shadow-xl">
            <h3 className="font-display text-xl font-bold text-red-900">
              Reset All Orders &amp; Sales Data?
            </h3>
            <p className="text-sm text-[#292323]/80">
              This permanently clears all orders, sales counters, customer records, feedback, and
              contact messages. Your menu items, gallery, WhatsApp number, and owner account will
              stay saved.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={resettingData}
                onClick={() => setShowResetConfirm(false)}
                className="px-4 py-2 rounded-lg border border-[#292323]/20 text-xs font-semibold text-[#292323] hover:bg-[#FFF5E9] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={resettingData}
                onClick={() => void handleResetOrdersData()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-red-700 text-white text-xs font-semibold hover:bg-red-800 disabled:opacity-60 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {resettingData ? 'Resetting...' : 'Yes, Reset Data'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
