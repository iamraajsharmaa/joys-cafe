import { useEffect, useState, type FormEvent } from 'react';
import { onValue, ref } from 'firebase/database';
import { Clock, MapPin, MessageCircle, Navigation, Phone, Send } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { rtdb } from '../lib/firebaseRtdb';
import type { PublicCafeSettings } from '../types';
import { CafeMap } from '../components/CafeMap';

interface ContactPageProps {
  settings: PublicCafeSettings;
}

function toSafeText(value: unknown, fallback: string): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || fallback;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.message === 'string' && record.message.trim()) {
      return record.message.trim();
    }
    if (typeof record.error === 'string' && record.error.trim()) {
      return record.error.trim();
    }
  }
  return fallback;
}

async function saveFeedbackToFirebaseRtdb(payload: {
  name: string;
  phone: string;
  email: string;
  message: string;
  cafeName: string;
}): Promise<boolean> {
  const envUrl =
    typeof import.meta !== 'undefined' && import.meta.env
      ? String(import.meta.env.VITE_FIREBASE_DATABASE_URL || '').trim()
      : '';
  const baseUrl = envUrl.replace(/\/+$/, '');
  if (!baseUrl) return false;

  const res = await fetch(`${baseUrl}/feedback.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...payload,
      createdAt: new Date().toISOString(),
    }),
  });
  return res.ok;
}

export function ContactPage({ settings }: ContactPageProps) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [rtdbSettings, setRtdbSettings] = useState<Record<string, unknown>>({});

  useEffect(() => {
    const settingsRef = ref(rtdb, 'settings');
    return onValue(
      settingsRef,
      (snapshot) => {
        if (!snapshot.exists()) return;
        const val = snapshot.val();
        if (val && typeof val === 'object' && !Array.isArray(val)) {
          setRtdbSettings(val as Record<string, unknown>);
        }
      },
      () => {},
    );
  }, []);

  const cafeName = toSafeText(rtdbSettings.cafeName ?? settings?.cafeName, "Joy's Cafe");
  const openingHours = toSafeText(
    rtdbSettings.openingHours ?? settings?.openingHours,
    'Open Daily',
  );
  const snacksTiming = toSafeText(
    rtdbSettings.snacksTiming ?? settings?.snacksTiming,
    'Available throughout the day',
  );
  const addressText = toSafeText(
    rtdbSettings.address ?? rtdbSettings.cafeAddress ?? settings?.address,
    'Located via Google Maps pin',
  );
  const contactNumber = toSafeText(
    rtdbSettings.contactNumber ?? settings?.contactNumber,
    '',
  );
  const whatsappNumber = toSafeText(
    rtdbSettings.whatsappNumber ?? rtdbSettings.waOwnerNumber ?? settings?.whatsappNumber,
    '',
  );
  const googleMapsUrl = toSafeText(
    rtdbSettings.googleMapsUrl ?? settings?.googleMapsUrl,
    'https://maps.google.com',
  );

  const whatsappDigits = whatsappNumber.replace(/\D/g, '');
  const whatsappBaseUrl = whatsappDigits
    ? `https://wa.me/${whatsappDigits.length === 10 ? `91${whatsappDigits}` : whatsappDigits}`
    : '';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setStatusMessage(null);

    const cleanName = name.trim();
    const cleanPhone = phone.trim();
    const cleanEmail = email.trim();
    const cleanMessage = message.trim();

    try {
      const res = await apiRequest<{ message?: unknown }>('/api/contact', {
        method: 'POST',
        body: {
          name: cleanName,
          phone: cleanPhone,
          email: cleanEmail,
          message: cleanMessage,
        },
      });

      const confirmationText = toSafeText(
        res?.message,
        `Thank you, ${cleanName || 'guest'}! Your message has been sent to ${cafeName}.`,
      );

      setStatusMessage({ type: 'success', text: confirmationText });
      setName('');
      setPhone('');
      setEmail('');
      setMessage('');
    } catch (apiErr) {
      try {
        const savedInRtdb = await saveFeedbackToFirebaseRtdb({
          name: cleanName,
          phone: cleanPhone,
          email: cleanEmail,
          message: cleanMessage,
          cafeName,
        });

        if (savedInRtdb) {
          setStatusMessage({
            type: 'success',
            text: `Thank you! Your feedback has been saved for ${cafeName}.`,
          });
          setName('');
          setPhone('');
          setEmail('');
          setMessage('');
        } else if (whatsappBaseUrl) {
          const waText = encodeURIComponent(
            `New Feedback for ${cafeName}\nName: ${cleanName}\nPhone: ${cleanPhone}${
              cleanEmail ? `\nEmail: ${cleanEmail}` : ''
            }\nMessage: ${cleanMessage}`,
          );
          window.open(`${whatsappBaseUrl}?text=${waText}`, '_blank', 'noopener,noreferrer');
          setStatusMessage({
            type: 'success',
            text: `Opening WhatsApp to send your message to ${cafeName}.`,
          });
          setName('');
          setPhone('');
          setEmail('');
          setMessage('');
        } else {
          setStatusMessage({
            type: 'error',
            text: toSafeText(apiErr, 'Unable to send message right now.'),
          });
        }
      } catch (fallbackErr) {
        setStatusMessage({
          type: 'error',
          text: toSafeText(fallbackErr, 'Unable to send message.'),
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-12">
      <div className="max-w-2xl">
        <p className="text-xs font-semibold text-[#711B2B]">Get In Touch</p>
        <h1 className="font-display text-3xl sm:text-4xl font-bold text-[#292323] mt-1">
          Contact {cafeName}
        </h1>
        <p className="mt-2 text-sm text-[#292323]/75">
          Questions about group dining, takeaway orders, or menu options? Reach out directly or visit us.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Left: Cafe Info + Map */}
        <div className="lg:col-span-6 space-y-6">
          <div className="bg-white rounded-xl border border-[#711B2B]/12 p-6 space-y-5">
            <h2 className="font-display text-2xl font-bold text-[#292323]">{cafeName}</h2>

            <div className="space-y-4 text-sm">
              <div className="flex items-start gap-3">
                <Clock className="w-5 h-5 text-[#711B2B] shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-[#292323]">Opening Hours</p>
                  <p className="text-[#292323]/75">{openingHours}</p>
                  <p className="text-xs text-[#711B2B] mt-1">
                    Snack&apos;s &amp; More: {snacksTiming}
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <MapPin className="w-5 h-5 text-[#711B2B] shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-[#292323]">Location</p>
                  <p className="text-[#292323]/75">{addressText}</p>
                </div>
              </div>

              {contactNumber && (
                <div className="flex items-start gap-3">
                  <Phone className="w-5 h-5 text-[#711B2B] shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-[#292323]">Contact Number</p>
                    <a
                      href={`tel:${contactNumber}`}
                      className="text-[#711B2B] font-mono-num hover:underline"
                    >
                      {contactNumber}
                    </a>
                  </div>
                </div>
              )}

              {whatsappNumber && (
                <div className="flex items-start gap-3">
                  <MessageCircle className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-[#292323]">WhatsApp Number</p>
                    <a
                      href={whatsappBaseUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-emerald-700 font-mono-num hover:underline"
                    >
                      {whatsappNumber}
                    </a>
                  </div>
                </div>
              )}
            </div>

            <div className="pt-2 flex flex-wrap gap-3">
              <a
                href={googleMapsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#711B2B] text-white text-sm font-semibold hover:bg-[#4B101C] transition-colors"
              >
                <Navigation className="w-4 h-4" />
                Get Directions
              </a>
              {whatsappBaseUrl && (
                <a
                  href={whatsappBaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 transition-colors"
                >
                  <MessageCircle className="w-4 h-4" />
                  Chat on WhatsApp
                </a>
              )}
            </div>
          </div>

          <CafeMap
            cafeName={cafeName}
            googleMapsUrl={googleMapsUrl}
            openingHours={openingHours}
          />
        </div>

        {/* Right: Contact Form */}
        <div className="lg:col-span-6">
          <form
            onSubmit={handleSubmit}
            className="bg-white rounded-xl border border-[#711B2B]/12 p-6 sm:p-8 space-y-5"
          >
            <div>
              <h2 className="font-display text-2xl font-bold text-[#292323]">
                Send Us a Message
              </h2>
              <p className="text-sm text-[#292323]/70 mt-1">
                Leave your contact details and message below. No sign-in needed.
              </p>
            </div>

            {statusMessage && (
              <div
                className={`rounded-lg px-4 py-3 text-sm border ${
                  statusMessage.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-900'
                }`}
              >
                {statusMessage.text}
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-[#292323]/80 mb-1.5">
                Full Name *
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name"
                className="w-full px-3.5 py-2.5 rounded-lg border border-[#711B2B]/20 text-sm focus:outline-none focus:border-[#711B2B]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#292323]/80 mb-1.5">
                  Mobile Number *
                </label>
                <input
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="10-digit mobile number"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#711B2B]/20 text-sm font-mono-num focus:outline-none focus:border-[#711B2B]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#292323]/80 mb-1.5">
                  Email (Optional)
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#711B2B]/20 text-sm focus:outline-none focus:border-[#711B2B]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#292323]/80 mb-1.5">
                Message *
              </label>
              <textarea
                required
                rows={5}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="How can we help you?"
                className="w-full px-3.5 py-2.5 rounded-lg border border-[#711B2B]/20 text-sm focus:outline-none focus:border-[#711B2B]"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-[#711B2B] text-white text-sm font-semibold hover:bg-[#4B101C] disabled:opacity-60 transition-colors cursor-pointer"
            >
              <Send className="w-4 h-4" />
              <span>{submitting ? 'Sending...' : 'Send Message'}</span>
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
