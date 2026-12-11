import { useMemo, useState } from 'react';
import { Download, TrendingUp } from 'lucide-react';
import type { FoodCategory, FoodItem, OrderRecord } from '../../types';

interface AdminAnalyticsSectionProps {
  orders: OrderRecord[];
  menuItems?: FoodItem[];
  menuCategories?: FoodCategory[];
}

function toLocalDayKey(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function toLocalMonthKey(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function csvCell(raw: unknown): string {
  let val = String(raw ?? '');
  if (/^[=+\-@\t\r]/.test(val)) {
    val = `'${val}`;
  }
  if (/[",\n\r]/.test(val)) {
    return `"${String(val ?? '').replace(/"/g, '""')}"`;
  }
  return val;
}

export function AdminAnalyticsSection({
  orders,
  menuItems = [],
  menuCategories = [],
}: AdminAnalyticsSectionProps) {
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [downloading, setDownloading] = useState<string | null>(null);

  const data = useMemo(() => {
    const now = new Date();
    const todayKey = toLocalDayKey(now);
    const yest = new Date(now);
    yest.setDate(yest.getDate() - 1);
    const yesterdayKey = toLocalDayKey(yest);
    const weekStart = new Date(now);
    weekStart.setDate(weekStart.getDate() - 6);
    const weekStartKey = toLocalDayKey(weekStart);
    const currentMonthKey = toLocalMonthKey(now);

    const categoryNameById = new Map<number, string>();
    for (const c of menuCategories) {
      categoryNameById.set(c.id, c.name);
    }
    const categoryNameByItemId = new Map<number, string>();
    const categoryNameByItemName = new Map<string, string>();
    for (const it of menuItems) {
      const catName = categoryNameById.get(it.categoryId) || 'Cafe Specials';
      categoryNameByItemId.set(it.id, catName);
      categoryNameByItemName.set(it.name.toLowerCase(), catName);
    }

    let todayCollectedSales = 0;
    let yesterdayCollectedSales = 0;
    let weeklyCollectedSales = 0;
    let monthlyCollectedSales = 0;
    let totalCollectedRevenue = 0;
    let totalPaidOrders = 0;
    let pendingUnpaidAmount = 0;
    let filteredRevenue = 0;
    let filteredPaidCount = 0;

    // 14-day daily map
    const dailyMap = new Map<string, { date: string; revenue: number; orders: number }>();
    for (let i = 13; i >= 0; i -= 1) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      const key = toLocalDayKey(d);
      dailyMap.set(key, { date: key, revenue: 0, orders: 0 });
    }

    // 6-month monthly map
    const monthlyMap = new Map<string, { month: string; revenue: number; orders: number }>();
    for (let i = 5; i >= 0; i -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = toLocalMonthKey(d);
      monthlyMap.set(key, { month: key, revenue: 0, orders: 0 });
    }

    const foodSalesMap = new Map<
      string,
      { name: string; category: string; quantity: number; revenue: number }
    >();
    const categorySalesMap = new Map<
      string,
      { category: string; revenue: number; quantity: number }
    >();

    for (const o of orders) {
      const isCancelled = o.orderStatus === 'Cancelled' || o.orderStatus === 'Rejected';
      if (isCancelled) continue;

      const dayKey = toLocalDayKey(o.createdAt);
      const monthKey = toLocalMonthKey(o.createdAt);

      if (o.paymentStatus === 'Unpaid') {
        pendingUnpaidAmount += o.totalAmount;
        continue;
      }

      if (o.paymentStatus !== 'Paid') continue;

      totalCollectedRevenue += o.totalAmount;
      totalPaidOrders += 1;

      if (dayKey === todayKey) todayCollectedSales += o.totalAmount;
      if (dayKey === yesterdayKey) yesterdayCollectedSales += o.totalAmount;
      if (dayKey >= weekStartKey && dayKey <= todayKey) weeklyCollectedSales += o.totalAmount;
      if (monthKey === currentMonthKey) monthlyCollectedSales += o.totalAmount;

      const dBucket = dailyMap.get(dayKey);
      if (dBucket) {
        dBucket.revenue += o.totalAmount;
        dBucket.orders += 1;
      }
      const mBucket = monthlyMap.get(monthKey);
      if (mBucket) {
        mBucket.revenue += o.totalAmount;
        mBucket.orders += 1;
      }

      const inDateRange =
        (!dateFrom || dayKey >= dateFrom) && (!dateTo || dayKey <= dateTo);
      if (!inDateRange) continue;

      filteredRevenue += o.totalAmount;
      filteredPaidCount += 1;

      for (const item of o.items) {
        const cat =
          (item.foodItemId !== null ? categoryNameByItemId.get(item.foodItemId) : undefined) ||
          categoryNameByItemName.get(item.foodName.toLowerCase()) ||
          'Cafe Specials';

        const prevFood = foodSalesMap.get(item.foodName) || {
          name: item.foodName,
          category: cat,
          quantity: 0,
          revenue: 0,
        };
        prevFood.quantity += item.quantity;
        prevFood.revenue += item.lineTotal;
        foodSalesMap.set(item.foodName, prevFood);

        const prevCat = categorySalesMap.get(cat) || {
          category: cat,
          revenue: 0,
          quantity: 0,
        };
        prevCat.quantity += item.quantity;
        prevCat.revenue += item.lineTotal;
        categorySalesMap.set(cat, prevCat);
      }
    }

    const foodList = Array.from(foodSalesMap.values());
    const bestSellingFoods = [...foodList]
      .sort((a, b) => b.quantity - a.quantity || b.revenue - a.revenue)
      .slice(0, 8);
    const leastSellingFoods = [...foodList]
      .sort((a, b) => a.quantity - b.quantity || a.revenue - b.revenue)
      .slice(0, 8);
    const categorySales = Array.from(categorySalesMap.values()).sort(
      (a, b) => b.revenue - a.revenue,
    );

    return {
      summary: {
        todayCollectedSales,
        yesterdayCollectedSales,
        weeklyCollectedSales,
        monthlyCollectedSales,
        totalCollectedRevenue,
        totalPaidOrders,
        pendingUnpaidAmount,
        averageOrderValue:
          totalPaidOrders > 0 ? Math.round(totalCollectedRevenue / totalPaidOrders) : 0,
        filteredRevenue,
        filteredPaidCount,
      },
      bestSellingFoods,
      leastSellingFoods,
      categorySales,
      dailyTrends: Array.from(dailyMap.values()),
      monthlyTrends: Array.from(monthlyMap.values()),
    };
  }, [dateFrom, dateTo, menuCategories, menuItems, orders]);

  const handleExportCsv = (
    type: 'daily' | 'weekly' | 'monthly' | 'orders' | 'food_sales',
  ) => {
    setDownloading(type);
    try {
      let headers: string[] = [];
      let rows: Array<Array<string | number>> = [];

      if (type === 'daily') {
        headers = ['Date', 'Paid Orders', 'Collected Revenue (INR)'];
        rows = data.dailyTrends.map((d) => [d.date, d.orders, d.revenue]);
      } else if (type === 'weekly') {
        const last7 = data.dailyTrends.slice(-7);
        headers = ['Date', 'Paid Orders', 'Collected Revenue (INR)'];
        rows = last7.map((d) => [d.date, d.orders, d.revenue]);
      } else if (type === 'monthly') {
        headers = ['Month', 'Paid Orders', 'Collected Revenue (INR)'];
        rows = data.monthlyTrends.map((m) => [m.month, m.orders, m.revenue]);
      } else if (type === 'food_sales') {
        headers = ['Dish Name', 'Category', 'Quantity Sold', 'Revenue (INR)'];
        rows = data.bestSellingFoods.map((f) => [f.name, f.category, f.quantity, f.revenue]);
      } else {
        headers = [
          'Order ID',
          'Created At',
          'Customer',
          'Mobile',
          'Table',
          'Type',
          'Total (INR)',
          'Status',
          'Payment Status',
        ];
        rows = orders.map((o) => [
          o.orderNumber,
          new Date(o.createdAt).toLocaleString('en-IN'),
          o.customerName,
          o.customerPhone,
          o.table || o.tableNumber || '-',
          o.orderType,
          o.totalAmount,
          o.orderStatus,
          o.paymentStatus,
        ]);
      }

      const csvLines = [
        headers.map(csvCell).join(','),
        ...rows.map((r) => r.map(csvCell).join(',')),
      ];
      const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `joys-cafe-${type}-report-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setDownloading(null);
    }
  };

  const maxDailyRev = Math.max(1, ...data.dailyTrends.map((d) => d.revenue));
  const maxMonthlyRev = Math.max(1, ...data.monthlyTrends.map((m) => m.revenue));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-[#292323]">
            Sales Reports &amp; Revenue Analytics
          </h2>
          <p className="text-xs text-[#292323]/65">
            Synced live strictly with Firebase Realtime Database{' '}
            <code className="font-mono-num text-[#711B2B]">/orders</code>. Only confirmed Paid and
            non-Cancelled orders count toward collected sales revenue.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            aria-label="Filter start date"
            className="px-3 py-1.5 rounded-lg border border-[#711B2B]/20 text-xs font-mono-num bg-white"
          />
          <span className="text-xs text-[#292323]/55">to</span>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            aria-label="Filter end date"
            className="px-3 py-1.5 rounded-lg border border-[#711B2B]/20 text-xs font-mono-num bg-white"
          />
        </div>
      </div>

      {/* Revenue KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-[#711B2B]/12 p-5">
          <p className="text-xs text-[#292323]/60">Today&apos;s Collected Sales</p>
          <p className="font-mono-num text-2xl font-bold text-[#711B2B] mt-1">
            ₹{data.summary.todayCollectedSales.toLocaleString('en-IN')}
          </p>
          <p className="text-[11px] text-[#292323]/55 mt-1 font-mono-num">
            Yesterday: ₹{data.summary.yesterdayCollectedSales.toLocaleString('en-IN')}
          </p>
        </div>

        <div className="bg-white rounded-xl border border-[#711B2B]/12 p-5">
          <p className="text-xs text-[#292323]/60">Last 7 Days Revenue</p>
          <p className="font-mono-num text-2xl font-bold text-[#292323] mt-1">
            ₹{data.summary.weeklyCollectedSales.toLocaleString('en-IN')}
          </p>
          <p className="text-[11px] text-[#292323]/55 mt-1 font-mono-num">
            This Month: ₹{data.summary.monthlyCollectedSales.toLocaleString('en-IN')}
          </p>
        </div>

        <div className="bg-white rounded-xl border border-[#711B2B]/12 p-5">
          <p className="text-xs text-[#292323]/60">Total Collected Revenue</p>
          <p className="font-mono-num text-2xl font-bold text-emerald-700 mt-1">
            ₹{data.summary.totalCollectedRevenue.toLocaleString('en-IN')}
          </p>
          <p className="text-[11px] text-[#292323]/55 mt-1 font-mono-num">
            {data.summary.totalPaidOrders} Paid Orders · Avg ₹{data.summary.averageOrderValue}
          </p>
        </div>

        <div className="bg-white rounded-xl border border-amber-300/60 bg-amber-50/35 p-5">
          <p className="text-xs text-amber-900/75">Pending Pay at Counter</p>
          <p className="font-mono-num text-2xl font-bold text-amber-800 mt-1">
            ₹{data.summary.pendingUnpaidAmount.toLocaleString('en-IN')}
          </p>
          <p className="text-[11px] text-amber-900/65 mt-1">
            Excluded from revenue until confirmed
          </p>
        </div>
      </div>

      {/* CSV Exports */}
      <div className="bg-white rounded-xl border border-[#711B2B]/12 p-5">
        <h3 className="font-semibold text-sm text-[#292323] mb-3">
          Download Accounting &amp; Sales Reports (CSV)
        </h3>
        <div className="flex flex-wrap gap-2.5">
          {(
            [
              { id: 'daily', label: 'Daily Paid Sales' },
              { id: 'weekly', label: 'Weekly Paid Sales' },
              { id: 'monthly', label: 'Monthly Paid Sales' },
              { id: 'orders', label: 'All Orders Ledger' },
              { id: 'food_sales', label: 'Food Item Breakdown' },
            ] as const
          ).map((btn) => (
            <button
              key={btn.id}
              type="button"
              disabled={downloading !== null}
              onClick={() => handleExportCsv(btn.id)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#711B2B]/20 bg-[#FFF5E9]/50 text-xs font-semibold text-[#711B2B] hover:bg-[#FFF5E9] disabled:opacity-50 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {downloading === btn.id ? 'Exporting...' : btn.label}
            </button>
          ))}
        </div>
      </div>

      {/* Interactive Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Daily 14-Day Sales Trend */}
        <div className="bg-white rounded-xl border border-[#711B2B]/12 p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-sm text-[#292323] flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[#711B2B]" />
              14-Day Daily Revenue Trend
            </h3>
            <span className="text-xs text-[#292323]/55">Paid orders</span>
          </div>
          <div className="h-44 flex items-end gap-1.5 pt-4 border-b border-[#292323]/10">
            {data.dailyTrends.map((d) => {
              const pct = d.revenue > 0 ? Math.max(4, Math.round((d.revenue / maxDailyRev) * 100)) : 2;
              return (
                <div
                  key={d.date}
                  className="flex-1 flex flex-col items-center justify-end h-full group relative"
                  title={`${d.date}: ₹${d.revenue} (${d.orders} orders)`}
                >
                  <span className="hidden group-hover:block absolute -top-6 bg-[#292323] text-white text-[10px] font-mono-num px-1.5 py-0.5 rounded whitespace-nowrap z-10">
                    ₹{d.revenue}
                  </span>
                  <div
                    style={{ height: `${pct}%` }}
                    className={`w-full rounded-t transition-colors ${
                      d.revenue > 0 ? 'bg-[#711B2B] hover:bg-[#C7A36A]' : 'bg-[#711B2B]/12'
                    }`}
                  />
                </div>
              );
            })}
          </div>
          <div className="flex justify-between text-[10px] font-mono-num text-[#292323]/55 mt-2">
            <span>{data.dailyTrends[0]?.date.slice(5)}</span>
            <span>{data.dailyTrends[data.dailyTrends.length - 1]?.date.slice(5)}</span>
          </div>
        </div>

        {/* Monthly 6-Month Revenue */}
        <div className="bg-white rounded-xl border border-[#711B2B]/12 p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-sm text-[#292323]">
              6-Month Monthly Revenue
            </h3>
            <span className="text-xs text-[#292323]/55 font-mono-num">
              Filtered: ₹{data.summary.filteredRevenue.toLocaleString('en-IN')} (
              {data.summary.filteredPaidCount})
            </span>
          </div>
          <div className="h-44 flex items-end gap-3 pt-4 border-b border-[#292323]/10">
            {data.monthlyTrends.map((m) => {
              const pct = m.revenue > 0 ? Math.max(6, Math.round((m.revenue / maxMonthlyRev) * 100)) : 3;
              return (
                <div
                  key={m.month}
                  className="flex-1 flex flex-col items-center justify-end h-full group relative"
                  title={`${m.month}: ₹${m.revenue} (${m.orders} orders)`}
                >
                  <span className="text-[10px] font-mono-num text-[#292323]/70 mb-1">
                    ₹{m.revenue}
                  </span>
                  <div
                    style={{ height: `${pct}%` }}
                    className={`w-full max-w-[44px] rounded-t transition-colors ${
                      m.revenue > 0 ? 'bg-[#C7A36A] hover:bg-[#711B2B]' : 'bg-[#C7A36A]/20'
                    }`}
                  />
                </div>
              );
            })}
          </div>
          <div className="grid grid-cols-6 text-center text-[10px] font-mono-num text-[#292323]/65 mt-2">
            {data.monthlyTrends.map((m) => (
              <span key={m.month}>{m.month}</span>
            ))}
          </div>
        </div>
      </div>

      {/* Category & Best/Least Selling Items */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white rounded-xl border border-[#711B2B]/12 p-5">
          <h3 className="font-semibold text-sm text-[#292323] mb-3">
            Category-Wise Revenue
          </h3>
          {data.categorySales.length === 0 ? (
            <p className="text-xs text-[#292323]/60">No paid orders in selected range.</p>
          ) : (
            <div className="space-y-3">
              {data.categorySales.map((cat) => (
                <div key={cat.category} className="text-xs">
                  <div className="flex justify-between font-medium mb-1">
                    <span>{cat.category}</span>
                    <span className="font-mono-num font-semibold text-[#711B2B]">
                      ₹{cat.revenue.toLocaleString('en-IN')} ({cat.quantity} sold)
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-[#FFF5E9] overflow-hidden">
                    <div
                      className="h-full bg-[#711B2B]"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round(
                            (cat.revenue /
                              Math.max(1, data.categorySales[0]?.revenue || 1)) *
                              100,
                          ),
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white rounded-xl border border-[#711B2B]/12 p-5">
          <h3 className="font-semibold text-sm text-[#292323] mb-3">
            Best-Selling Dishes
          </h3>
          {data.bestSellingFoods.length === 0 ? (
            <p className="text-xs text-[#292323]/60">No paid food sales recorded yet.</p>
          ) : (
            <div className="divide-y divide-[#292323]/8">
              {data.bestSellingFoods.map((item) => (
                <div key={item.name} className="py-2 flex items-center justify-between text-xs">
                  <div>
                    <p className="font-semibold text-[#292323]">{item.name}</p>
                    <p className="text-[11px] text-[#292323]/55">{item.category}</p>
                  </div>
                  <div className="text-right font-mono-num">
                    <p className="font-semibold text-[#711B2B]">{item.quantity} sold</p>
                    <p className="text-[11px] text-[#292323]/60">₹{item.revenue}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white rounded-xl border border-[#711B2B]/12 p-5">
          <h3 className="font-semibold text-sm text-[#292323] mb-3">
            Lowest-Volume Paid Dishes
          </h3>
          {data.leastSellingFoods.length === 0 ? (
            <p className="text-xs text-[#292323]/60">No paid food sales recorded yet.</p>
          ) : (
            <div className="divide-y divide-[#292323]/8">
              {data.leastSellingFoods.map((item) => (
                <div key={item.name} className="py-2 flex items-center justify-between text-xs">
                  <div>
                    <p className="font-semibold text-[#292323]">{item.name}</p>
                    <p className="text-[11px] text-[#292323]/55">{item.category}</p>
                  </div>
                  <div className="text-right font-mono-num">
                    <p className="font-semibold text-[#292323]">{item.quantity} sold</p>
                    <p className="text-[11px] text-[#292323]/60">₹{item.revenue}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
