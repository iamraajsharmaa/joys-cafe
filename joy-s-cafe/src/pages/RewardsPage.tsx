import { useEffect, useState, type FormEvent } from 'react';
import {
  Award,
  CheckCircle2,
  Gift,
  History,
  Phone,
  Search,
  ShoppingBag,
  Sparkles,
} from 'lucide-react';
import { DEFAULT_LOYALTY_REWARDS } from '../lib/defaultCatalog';
import {
  getLoyaltyAccountFromRtdb,
  normalizeLoyaltyPhone,
  subscribeToRtdbLoyaltyAccountByPhone,
  type LoyaltyAccountRecord,
} from '../lib/firebaseRtdb';
import type { PageRoute, PublicCafeSettings } from '../types';

interface RewardsPageProps {
  settings: PublicCafeSettings;
  onNavigate: (page: PageRoute) => void;
}

function emptyLoyaltyAccount(phone: string): LoyaltyAccountRecord {
  return {
    phone,
    name: 'Guest Member',
    points: 0,
    totalSpent: 0,
    ordersCount: 0,
    lastUpdated: '',
    history: [],
  };
}

export function RewardsPage({ settings, onNavigate }: RewardsPageProps) {
  const [phoneInput, setPhoneInput] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [checkedPhone, setCheckedPhone] = useState('');
  const [account, setAccount] = useState<LoyaltyAccountRecord | null>(null);

  const rewardTiers =
    settings.loyaltyRewards && settings.loyaltyRewards.length > 0
      ? settings.loyaltyRewards
      : DEFAULT_LOYALTY_REWARDS;

  // Strictly subscribe to Firebase RTDB /loyalty/{phone} so deletions immediately show 0 pts, 0 orders, ₹0 spent
  useEffect(() => {
    if (!checkedPhone) return;
    const unsubscribe = subscribeToRtdbLoyaltyAccountByPhone(
      checkedPhone,
      (liveAccount) => {
        setAccount(liveAccount ?? emptyLoyaltyAccount(checkedPhone));
      },
      () => {
        setAccount(emptyLoyaltyAccount(checkedPhone));
      },
    );
    return () => {
      unsubscribe();
    };
  }, [checkedPhone]);

  const handleCheckBalance = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const cleanPhone = normalizeLoyaltyPhone(phoneInput);
    if (!cleanPhone) {
      setError('Please enter a valid 10-digit mobile number.');
      return;
    }

    setChecking(true);
    try {
      // Strictly read directly from Firebase Realtime Database /loyalty/{phone} — zero localStorage or server fallback
      const found = await getLoyaltyAccountFromRtdb(cleanPhone);
      setCheckedPhone(cleanPhone);
      setAccount(found ?? emptyLoyaltyAccount(cleanPhone));
    } catch (err) {
      setCheckedPhone(cleanPhone);
      setAccount(emptyLoyaltyAccount(cleanPhone));
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to read /loyalty from Firebase Realtime Database right now.',
      );
    } finally {
      setChecking(false);
    }
  };

  const currentPoints = account?.points ?? 0;
  const sortedTiers = [...rewardTiers].sort((a, b) => a.pointsRequired - b.pointsRequired);
  const nextTier = sortedTiers.find((t) => currentPoints < t.pointsRequired) || null;
  const topTierPoints = sortedTiers[sortedTiers.length - 1]?.pointsRequired || 200;
  const progressPct = Math.min(100, Math.round((currentPoints / Math.max(1, topTierPoints)) * 100));

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-12">
      {/* Hero + Check My Points Box */}
      <div className="bg-[#711B2B] text-white rounded-2xl p-8 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
        <div className="lg:col-span-7 space-y-3">
          <p className="text-xs font-semibold text-[#C7A36A] tracking-wide uppercase">
            {settings.cafeName} Loyalty Rewards
          </p>
          <h1 className="font-display text-3xl sm:text-4xl font-bold leading-tight">
            Earn 1 Loyalty Point for Every ₹10 Spent
          </h1>
          <p className="text-sm sm:text-base text-[#FFF5E9]/85 leading-relaxed max-w-xl">
            Just enter your 10-digit mobile number at checkout to earn points automatically. Redeem{' '}
            <strong className="text-white">1 Point = ₹1 discount</strong> directly on your next
            checkout bill, or save up for free Cold Coffee, bill discounts, and Burgers or Pizzas!
          </p>
          <div className="flex flex-wrap gap-3 pt-2 text-xs text-[#FFF5E9]/90">
            <span className="inline-flex items-center gap-1.5 bg-white/10 border border-white/15 rounded-lg px-3 py-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#C7A36A]" />
              1 Point per ₹10 spent
            </span>
            <span className="inline-flex items-center gap-1.5 bg-white/10 border border-white/15 rounded-lg px-3 py-1.5">
              <Gift className="w-3.5 h-3.5 text-[#C7A36A]" />
              1 Point = ₹1 off at checkout
            </span>
          </div>
        </div>

        {/* Clean Check My Points Box */}
        <div className="lg:col-span-5 bg-white text-[#292323] rounded-xl p-6 shadow-md border border-[#C7A36A]/40">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="font-display text-xl font-bold text-[#711B2B]">Check My Points</h2>
              <p className="text-xs text-[#292323]/65">
                Enter your 10-digit mobile number to view your live balance.
              </p>
            </div>
            <Award className="w-6 h-6 text-[#C7A36A] shrink-0" />
          </div>

          <form onSubmit={handleCheckBalance} className="space-y-3">
            {error && (
              <p className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {error}
              </p>
            )}
            <div className="relative">
              <Phone className="w-4 h-4 text-[#711B2B]/60 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="tel"
                inputMode="numeric"
                maxLength={12}
                required
                value={phoneInput}
                onChange={(e) => setPhoneInput(e.target.value)}
                placeholder="Enter 10-digit mobile number"
                className="w-full pl-10 pr-3.5 py-2.5 rounded-lg border border-[#711B2B]/25 text-sm font-mono-num text-[#292323] focus:outline-none focus:border-[#711B2B]"
              />
            </div>
            <button
              type="submit"
              disabled={checking}
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[#711B2B] text-white text-xs sm:text-sm font-bold hover:bg-[#4B101C] disabled:opacity-60 transition-colors cursor-pointer"
            >
              <Search className="w-4 h-4" />
              {checking ? 'Checking Balance...' : 'Check Balance'}
            </button>
          </form>
        </div>
      </div>

      {/* Live Customer Loyalty Balance Summary */}
      {account && checkedPhone && (
        <section className="bg-white rounded-2xl border border-[#711B2B]/15 p-6 sm:p-8 shadow-xs space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#292323]/10 pb-5">
            <div>
              <p className="text-xs font-semibold text-[#711B2B] uppercase tracking-wide">
                Loyalty Account · {checkedPhone}
              </p>
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#292323] mt-0.5">
                {account.name || 'Cafe Member'}
              </h2>
              {account.lastUpdated ? (
                <p className="text-xs text-[#292323]/60 mt-1">
                  Last updated: {new Date(account.lastUpdated).toLocaleString('en-IN')}
                </p>
              ) : (
                <p className="text-xs text-[#292323]/65 mt-1">
                  No orders linked to this number yet — place your next order with {checkedPhone} to
                  start earning!
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={() => onNavigate('menu')}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#711B2B] text-white text-xs font-semibold hover:bg-[#4B101C] cursor-pointer"
            >
              <ShoppingBag className="w-3.5 h-3.5" />
              Order &amp; {currentPoints > 0 ? 'Redeem Points' : 'Earn Points'}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-xl bg-[#FFF5E9]/70 border border-[#C7A36A]/45 p-5">
              <p className="text-xs font-semibold text-[#711B2B]">Current Loyalty Points</p>
              <p className="font-mono-num text-4xl font-bold text-[#711B2B] mt-1">
                {account.points} <span className="text-base font-semibold">pts</span>
              </p>
              <p className="text-xs text-emerald-700 font-semibold mt-1">
                Worth ₹{account.points} discount at checkout
              </p>
            </div>

            <div className="rounded-xl bg-[#FFF5E9]/35 border border-[#711B2B]/12 p-5">
              <p className="text-xs font-semibold text-[#292323]/70">Total Orders</p>
              <p className="font-mono-num text-3xl font-bold text-[#292323] mt-1">
                {account.ordersCount}
              </p>
              <p className="text-xs text-[#292323]/60 mt-1">
                Placed with mobile {checkedPhone}
              </p>
            </div>

            <div className="rounded-xl bg-[#FFF5E9]/35 border border-[#711B2B]/12 p-5">
              <p className="text-xs font-semibold text-[#292323]/70">Total Spent</p>
              <p className="font-mono-num text-3xl font-bold text-emerald-800 mt-1">
                ₹{account.totalSpent}
              </p>
              <p className="text-xs text-[#292323]/60 mt-1">
                Earning 1 pt for every ₹10 spent
              </p>
            </div>
          </div>

          {/* Progress bar toward reward tiers */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-[#292323]">
                {nextTier
                  ? `${nextTier.pointsRequired - currentPoints} more pts to unlock ${nextTier.title}`
                  : 'All reward tiers unlocked!'}
              </span>
              <span className="font-mono-num font-bold text-[#711B2B]">
                {currentPoints} / {topTierPoints} pts
              </span>
            </div>
            <div className="w-full h-2.5 rounded-full bg-[#711B2B]/10 overflow-hidden">
              <div
                className="h-full rounded-full bg-[#711B2B] transition-all duration-500"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        </section>
      )}

      {/* Reward Tiers */}
      <section className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold text-[#711B2B]">Redeemable Reward Tiers</p>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#292323] mt-1">
              Joy&apos;s Cafe Loyalty Rewards
            </h2>
            <p className="text-xs text-[#292323]/70 mt-1">
              Redeem points directly at checkout (1 Point = ₹1 discount) or unlock these milestone
              cafe rewards.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('menu')}
            className="px-4 py-2 rounded-lg bg-[#711B2B] text-white text-xs font-semibold hover:bg-[#4B101C] cursor-pointer"
          >
            Order &amp; Earn Points
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {sortedTiers.map((reward) => {
            const unlocked = account !== null && account.points >= reward.pointsRequired;
            const remaining = Math.max(0, reward.pointsRequired - currentPoints);
            return (
              <div
                key={reward.id}
                className={`bg-white rounded-xl border p-6 flex flex-col justify-between transition-colors ${
                  unlocked
                    ? 'border-emerald-300 ring-1 ring-emerald-200'
                    : 'border-[#711B2B]/12'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <Gift
                      className={`w-5 h-5 ${unlocked ? 'text-emerald-700' : 'text-[#711B2B]'}`}
                    />
                    <span className="font-mono-num text-xs font-bold px-2.5 py-1 rounded-md bg-[#FFF5E9] text-[#711B2B] border border-[#C7A36A]/40">
                      {reward.pointsRequired} pts
                    </span>
                  </div>
                  <h3 className="font-display text-xl font-bold text-[#292323]">{reward.title}</h3>
                  <p className="text-sm text-[#292323]/75 mt-2">{reward.description}</p>
                </div>

                <div className="mt-5 pt-3 border-t border-[#292323]/8 flex items-center justify-between text-xs">
                  <span className="font-mono-num font-semibold text-emerald-700">
                    Value ₹{reward.discountAmount}
                  </span>
                  {account ? (
                    unlocked ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700 font-bold">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Unlocked!
                      </span>
                    ) : (
                      <span className="font-mono-num text-[#292323]/60">
                        {remaining} pts to go
                      </span>
                    )
                  ) : (
                    <span className="text-[#292323]/55">Check balance above</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Recent Loyalty Activity */}
      {account && (
        <section className="space-y-4">
          <div className="flex items-center gap-2">
            <History className="w-5 h-5 text-[#711B2B]" />
            <h2 className="font-display text-2xl font-bold text-[#292323]">
              Loyalty Points History
            </h2>
          </div>

          {account.history.length === 0 ? (
            <div className="bg-white rounded-xl border border-[#711B2B]/12 p-8 text-center text-sm text-[#292323]/70">
              <Award className="w-8 h-8 text-[#711B2B]/40 mx-auto mb-2" />
              No points activity yet for {checkedPhone}. Enter this mobile number on your next order
              to earn 1 point per ₹10 spent!
            </div>
          ) : (
            <div className="bg-white rounded-xl border border-[#711B2B]/12 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#292323]/10 text-xs text-[#292323]/65 bg-[#FFF5E9]/40">
                  <tr>
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Type</th>
                    <th className="py-3 px-4">Details</th>
                    <th className="py-3 px-4 text-right">Points</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292323]/8">
                  {account.history.map((tx) => (
                    <tr key={tx.id}>
                      <td className="py-3 px-4 text-xs text-[#292323]/70 whitespace-nowrap font-mono-num">
                        {new Date(tx.timestamp).toLocaleString('en-IN')}
                      </td>
                      <td className="py-3 px-4 text-xs capitalize font-medium">
                        {String(tx.type ?? '').replace('_', ' ')}
                      </td>
                      <td className="py-3 px-4 text-xs sm:text-sm text-[#292323]">
                        {tx.description}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono-num font-bold ${
                          tx.delta >= 0 ? 'text-emerald-700' : 'text-[#711B2B]'
                        }`}
                      >
                        {tx.delta >= 0 ? `+${tx.delta}` : tx.delta} pts
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
