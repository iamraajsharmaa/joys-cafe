import { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChefHat,
  Clock,
  Download,
  MessageCircle,
  Plus,
  Printer,
  Search,
  Timer,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { updateOrderInRtdb } from '../../lib/firebaseRtdb';
import {
  computeOrderTrackingState,
  DEFAULT_TRACKING_STAGES,
  formatTableLabel,
  type AutoTrackingStageLabel,
} from '../../lib/orderTracking';
import type { OrderRecord, TrackingStageConfig } from '../../types';

interface AdminOrdersSectionProps {
  token: string;
  orders: OrderRecord[];
  trackingStages?: TrackingStageConfig;
  ownerWhatsappNumber: string;
  viewMode: 'new' | 'all';
  onRefresh: () => void;
  onRequestClearAllOrders?: () => void;
}

const STAGE_FILTERS: Array<'All' | AutoTrackingStageLabel> = [
  'All',
  'Order Received',
  'Preparing your food',
  'Plating your food',
  'Served',
  'Cancelled',
];

function formatOrderType(o: OrderRecord): string {
  if (o.orderType === 'dine_in') {
    const tbl = formatTableLabel(o.tableNumber);
    return tbl ? `Dine-in (${tbl})` : 'Dine-in';
  }
  if (o.orderType === 'delivery') return 'Delivery';
  return 'Takeaway';
}

function getStageBadgeClass(stage: AutoTrackingStageLabel): string {
  switch (stage) {
    case 'Order Received':
      return 'bg-amber-100 text-amber-900 border-amber-300';
    case 'Preparing your food':
      return 'bg-orange-100 text-orange-900 border-orange-300';
    case 'Plating your food':
      return 'bg-blue-100 text-blue-900 border-blue-300';
    case 'Served':
      return 'bg-emerald-100 text-emerald-900 border-emerald-300';
    case 'Rejected':
      return 'bg-rose-100 text-rose-900 border-rose-300';
    case 'Cancelled':
      return 'bg-red-100 text-red-900 border-red-300';
  }
}

export function AdminOrdersSection({
  token,
  orders,
  trackingStages = DEFAULT_TRACKING_STAGES,
  ownerWhatsappNumber,
  viewMode,
  onRefresh,
  onRequestClearAllOrders,
}: AdminOrdersSectionProps) {
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState<'All' | AutoTrackingStageLabel>('All');
  const [paymentFilter, setPaymentFilter] = useState('All');
  const [dateFilter, setDateFilter] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [selectedOrder, setSelectedOrder] = useState<OrderRecord | null>(null);
  const [cancelTarget, setCancelTarget] = useState<OrderRecord | null>(null);
  const [toast, setToast] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  // Live 1-second clock for automatic stage badges & countdown timers
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const enrichedOrders = orders.map((o) => ({
    order: o,
    tracking: computeOrderTrackingState(o, trackingStages, nowMs),
  }));

  const activeLiveOrders = enrichedOrders.filter(
    ({ tracking }) => !tracking.isTerminal && !tracking.isReady,
  );
  const recentlyReadyOrders = enrichedOrders.filter(
    ({ tracking }) => !tracking.isTerminal && tracking.isReady,
  );

  const filtered = enrichedOrders.filter(({ order: o, tracking }) => {
    if (stageFilter !== 'All' && tracking.stageLabel !== stageFilter) return false;
    if (paymentFilter !== 'All' && o.paymentStatus !== paymentFilter) return false;
    if (dateFilter) {
      const orderDay = new Date(o.createdAt).toISOString().slice(0, 10);
      if (orderDay !== dateFilter) return false;
    }
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      if (
        !o.orderNumber.toLowerCase().includes(q) &&
        !o.customerName.toLowerCase().includes(q) &&
        !o.customerPhone.toLowerCase().includes(q) &&
        !formatTableLabel(o.tableNumber).toLowerCase().includes(q)
      ) {
        return false;
      }
    }
    return true;
  });

  // Override 1: +5 Mins Delay (writes directly to Firebase RTDB /orders)
  const handleAddDelay = async (targetOrder: OrderRecord) => {
    setBusyId(targetOrder.id);
    setToast(null);
    try {
      const nowIso = new Date().toISOString();
      const baseMs = new Date(targetOrder.createdAt).getTime();
      const safeBaseMs = Number.isFinite(baseMs) ? baseMs : Date.now();
      const updatedOrder: OrderRecord = {
        ...targetOrder,
        createdAt: new Date(safeBaseMs + 5 * 60_000).toISOString(),
        delayMinutes: (targetOrder.delayMinutes || 0) + 5,
        updatedAt: nowIso,
        statusHistory: [
          ...(Array.isArray(targetOrder.statusHistory) ? targetOrder.statusHistory : []),
          {
            status: '+5 Mins Delay',
            changedBy: 'Admin',
            note: 'Added 5 minutes to preparation timer',
            timestamp: nowIso,
          },
        ],
      };

      await updateOrderInRtdb(updatedOrder);
      void apiRequest(`/api/admin/orders/${targetOrder.id}/delay`, {
        method: 'POST',
        token,
        body: {
          minutes: 5,
          orderNumber: targetOrder.orderNumber,
        },
      }).catch(() => {});

      setToast({
        type: 'ok',
        text: `Added +5 mins delay to Order ${updatedOrder.orderNumber}. Customer countdown updated automatically.`,
      });
      if (selectedOrder?.orderNumber === targetOrder.orderNumber) setSelectedOrder(updatedOrder);
      onRefresh();
    } catch (err) {
      setToast({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to add delay in Firebase.',
      });
    } finally {
      setBusyId(null);
    }
  };

  // Override 2: Cancel Order (writes directly to Firebase RTDB /orders)
  const handleCancelOrder = async (targetOrder: OrderRecord) => {
    setBusyId(targetOrder.id);
    setToast(null);
    setCancelTarget(null);
    try {
      const nowIso = new Date().toISOString();
      const updatedOrder: OrderRecord = {
        ...targetOrder,
        orderStatus: 'Cancelled',
        updatedAt: nowIso,
        statusHistory: [
          ...(Array.isArray(targetOrder.statusHistory) ? targetOrder.statusHistory : []),
          {
            status: 'Cancelled',
            changedBy: 'Admin',
            note: 'Cancelled by Admin',
            timestamp: nowIso,
          },
        ],
      };

      await updateOrderInRtdb(updatedOrder);
      void apiRequest(`/api/admin/orders/${targetOrder.id}/status`, {
        method: 'PATCH',
        token,
        body: {
          orderStatus: 'Cancelled',
          orderNumber: targetOrder.orderNumber,
          note: 'Cancelled by Admin',
        },
      }).catch(() => {});

      setToast({
        type: 'ok',
        text: `Order ${updatedOrder.orderNumber} has been cancelled in Firebase.`,
      });
      if (selectedOrder?.orderNumber === targetOrder.orderNumber) setSelectedOrder(updatedOrder);
      onRefresh();
    } catch (err) {
      setToast({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to cancel order in Firebase.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmPayment = async (targetOrder: OrderRecord) => {
    setBusyId(targetOrder.id);
    setToast(null);
    try {
      const nowIso = new Date().toISOString();
      const updatedOrder: OrderRecord = {
        ...targetOrder,
        paymentStatus: 'Paid',
        updatedAt: nowIso,
        statusHistory: [
          ...(Array.isArray(targetOrder.statusHistory) ? targetOrder.statusHistory : []),
          {
            status: 'Payment Confirmed (Paid)',
            changedBy: 'Admin',
            note: 'Collected at counter',
            timestamp: nowIso,
          },
        ],
      };

      await updateOrderInRtdb(updatedOrder);
      void apiRequest(`/api/admin/orders/${targetOrder.id}/confirm-payment`, {
        method: 'POST',
        token,
        body: {
          notes: 'Collected at counter',
          orderNumber: targetOrder.orderNumber,
        },
      }).catch(() => {});

      setToast({
        type: 'ok',
        text: `Counter payment confirmed for ${updatedOrder.orderNumber} (₹${updatedOrder.totalAmount}).`,
      });
      if (selectedOrder?.orderNumber === targetOrder.orderNumber) setSelectedOrder(updatedOrder);
      onRefresh();
    } catch (err) {
      setToast({
        type: 'err',
        text: err instanceof Error ? err.message : 'Payment confirmation failed.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const buildCustomerWhatsAppLink = (o: OrderRecord, stageLabel: string) => {
    const digits = String(o.customerPhone ?? '').replace(/\D/g, '');
    const intl = digits.length === 10 ? `91${digits}` : digits;
    const msg = encodeURIComponent(
      `JOY'S CAFE – Order Update (${o.orderNumber})\n\nHi ${o.customerName}, your order status is currently: ${stageLabel}.\nPayment: ${o.paymentMethod} (${o.paymentStatus})\n\nThank you for choosing JOY'S CAFE! ❤️`,
    );
    return `https://wa.me/${intl}?text=${msg}`;
  };

  const buildOwnerWhatsAppLink = (o: OrderRecord, stageLabel: string) => {
    const digits = String(ownerWhatsappNumber ?? '').replace(/\D/g, '');
    const intl = digits.length === 10 ? `91${digits}` : digits;
    const itemsText = o.items
      .map((i) => `${i.foodName}${i.optionLabel ? ` (${i.optionLabel})` : ''} × ${i.quantity}`)
      .join(', ');
    const msg = encodeURIComponent(
      `JOY'S CAFE – ORDER (${o.orderNumber})\n\nCustomer: ${o.customerName}\nMobile: ${o.customerPhone}\nType: ${formatOrderType(o)}\nItems: ${itemsText}\nTotal: ₹${o.totalAmount}\nStatus: ${stageLabel}`,
    );
    return intl ? `https://wa.me/${intl}?text=${msg}` : `https://wa.me/?text=${msg}`;
  };

  const escapeHtml = (value: string) =>
    String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const handlePrintReceipt = (o: OrderRecord, stageLabel: string) => {
    const lines = o.items
      .map(
        (i) =>
          `<tr><td>${escapeHtml(i.foodName)}${
            i.optionLabel ? ` (${escapeHtml(i.optionLabel)})` : ''
          }</td><td style="text-align:center">${i.quantity}</td><td style="text-align:right">₹${i.lineTotal}</td></tr>`,
      )
      .join('');
    const html = `
      <!doctype html>
      <html><head><title>Receipt ${escapeHtml(o.orderNumber)}</title>
      <style>body{font-family:monospace;padding:20px;color:#222}h2{margin:0 0 4px}table{width:100%;border-collapse:collapse;margin:12px 0}th,td{padding:4px 0;border-bottom:1px dashed #ccc;font-size:12px}</style>
      </head><body>
      <h2>JOY'S CAFE</h2>
      <p style="font-size:12px;margin:0">Order ID: <strong>${escapeHtml(o.orderNumber)}</strong><br/>
      Date: ${escapeHtml(new Date(o.createdAt).toLocaleString('en-IN'))}<br/>
      Customer: ${escapeHtml(o.customerName)} (${escapeHtml(o.customerPhone)})<br/>
      Type: ${escapeHtml(formatOrderType(o))}<br/>
      Status: ${escapeHtml(stageLabel)}</p>
      <table><thead><tr><th align="left">Item</th><th>Qty</th><th align="right">Amt</th></tr></thead><tbody>${lines}</tbody></table>
      <p style="font-size:13px"><strong>Total: ₹${o.totalAmount}</strong><br/>
      Payment: ${escapeHtml(o.paymentMethod)} (${escapeHtml(o.paymentStatus)})</p>
      <p style="font-size:11px;text-align:center;margin-top:20px">Thank you for dining with JOY'S CAFE!</p>
      </body></html>
    `;
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc) {
      iframe.remove();
      return;
    }
    doc.open();
    doc.write(html);
    doc.close();
    window.setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } finally {
        window.setTimeout(() => iframe.remove(), 1500);
      }
    }, 150);
  };

  const csvCell = (raw: unknown): string => {
    let val = String(raw ?? '');
    if (/^[=+\-@\t\r]/.test(val)) {
      val = `'${val}`;
    }
    if (/[",\n\r]/.test(val)) {
      return `"${String(val ?? '').replace(/"/g, '""')}"`;
    }
    return val;
  };

  const handleExportDailyOrdersCsv = () => {
    const targetDay = dateFilter || new Date().toISOString().slice(0, 10);
    const dailyRows = enrichedOrders.filter(({ order: o }) => {
      const orderDay = new Date(o.createdAt).toISOString().slice(0, 10);
      return orderDay === targetDay;
    });
    const rowsToExport = dailyRows.length > 0 ? dailyRows : enrichedOrders;
    const headers = [
      'Order ID',
      'Date & Time',
      'Customer Name',
      'Mobile',
      'Order Type',
      'Table',
      'Items',
      'Total (INR)',
      'Stage / Status',
      'Payment Status',
    ];
    const lines = [
      headers.map(csvCell).join(','),
      ...rowsToExport.map(({ order: o, tracking }) => {
        const itemsSummary = o.items
          .map((i) => `${i.foodName}${i.optionLabel ? ` (${i.optionLabel})` : ''} x${i.quantity}`)
          .join(' | ');
        return [
          o.orderNumber,
          new Date(o.createdAt).toLocaleString('en-IN'),
          o.customerName,
          o.customerPhone,
          o.orderType,
          formatTableLabel(o.tableNumber) || o.table || '-',
          itemsSummary,
          o.totalAmount,
          tracking.stageLabel,
          o.paymentStatus,
        ]
          .map(csvCell)
          .join(',');
      }),
    ];

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `joys-cafe-daily-orders-${targetDay}.csv`;
    a.click();
    URL.revokeObjectURL(url);

    setToast({
      type: 'ok',
      text:
        dailyRows.length > 0
          ? `Exported ${dailyRows.length} order(s) for ${targetDay} to CSV.`
          : `No orders matched ${targetDay}; exported all ${rowsToExport.length} order(s) to CSV.`,
    });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-[#292323]">
            {viewMode === 'new' ? 'Live Automatic Orders Queue' : 'All Orders & History'}
          </h2>
          <p className="text-xs text-[#292323]/65">
            Orders progress automatically from Order Received &rarr; Preparing &rarr; Plating &rarr;
            Served. Use only <strong>+5 Mins Delay</strong> or <strong>Cancel Order</strong>{' '}
            when an override is needed.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-mono-num text-xs font-semibold text-[#711B2B]">
            {viewMode === 'new'
              ? `${activeLiveOrders.length} active · ${recentlyReadyOrders.length} served`
              : `Showing ${filtered.length} of ${orders.length} orders`}
          </span>
          <button
            type="button"
            onClick={handleExportDailyOrdersCsv}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#711B2B]/25 bg-white text-xs font-semibold text-[#711B2B] hover:bg-[#711B2B] hover:text-white transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export Daily Orders (.csv)
          </button>
          {onRequestClearAllOrders && (
            <button
              type="button"
              onClick={onRequestClearAllOrders}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-red-300 bg-red-50 text-xs font-semibold text-red-800 hover:bg-red-700 hover:text-white transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear All Orders
            </button>
          )}
        </div>
      </div>

      {/* Toast Notice */}
      {toast && (
        <div
          className={`rounded-lg px-4 py-3 text-sm border ${
            toast.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* LIVE ORDERS VIEW */}
      {viewMode === 'new' ? (
        <div className="space-y-8">
          {/* Active Preparing Orders */}
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-[#711B2B] flex items-center gap-2">
                <ChefHat className="w-5 h-5" />
                In-Progress Automatic Queue ({activeLiveOrders.length})
              </h3>
              <span className="text-xs text-[#292323]/60">
                Stages advance automatically based on elapsed time
              </span>
            </div>

            {activeLiveOrders.length === 0 ? (
              <div className="bg-white rounded-xl border border-[#711B2B]/12 p-10 text-center space-y-2">
                <CheckCircle2 className="w-9 h-9 text-emerald-600 mx-auto" />
                <p className="font-semibold text-sm text-[#292323]">
                  No active orders currently preparing.
                </p>
                <p className="text-xs text-[#292323]/65">
                  New orders will appear here live with automatic countdown tracking.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {activeLiveOrders.map(({ order: o, tracking }) => {
                  const isBusy = busyId === o.id;
                  return (
                    <div
                      key={o.id}
                      className="bg-white rounded-xl border-2 border-[#711B2B]/20 shadow-xs p-5 space-y-4 flex flex-col justify-between"
                    >
                      <div className="space-y-3">
                        <div className="flex items-start justify-between gap-3 border-b border-[#292323]/10 pb-3">
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <button
                                type="button"
                                onClick={() => setSelectedOrder(o)}
                                className="font-mono-num text-lg font-bold text-[#711B2B] hover:underline cursor-pointer"
                              >
                                {o.orderNumber}
                              </button>
                              <span
                                className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${getStageBadgeClass(
                                  tracking.stageLabel,
                                )}`}
                              >
                                {tracking.stageLabel}
                              </span>
                            </div>
                            <p className="text-xs text-[#711B2B] font-semibold mt-1 flex items-center gap-1.5">
                              <Timer className="w-3.5 h-3.5" />
                              {tracking.estimatedReadyLabel} ({tracking.remainingFormatted})
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="font-mono-num text-xl font-bold text-[#292323]">
                              ₹{o.totalAmount}
                            </p>
                            <p className="text-xs font-semibold text-[#292323]/70">
                              {formatOrderType(o)}
                            </p>
                          </div>
                        </div>

                        {/* Mini Progress Bar */}
                        <div className="h-1.5 w-full rounded-full bg-[#711B2B]/12 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#711B2B] transition-all duration-700"
                            style={{ width: `${tracking.progressPercent}%` }}
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-xs">
                          <div>
                            <span className="text-[#292323]/60 block">Customer</span>
                            <span className="font-semibold text-[#292323]">{o.customerName}</span>
                            <span className="font-mono-num text-[#292323]/75 block">
                              {o.customerPhone}
                            </span>
                          </div>
                          <div>
                            <span className="text-[#292323]/60 block">Payment</span>
                            <span className="font-semibold text-[#292323]">
                              {o.paymentMethod} ({o.paymentStatus})
                            </span>
                            {o.delayMinutes && o.delayMinutes > 0 ? (
                              <span className="text-[11px] font-semibold text-amber-800 block">
                                +{o.delayMinutes}m delay added
                              </span>
                            ) : null}
                          </div>
                        </div>

                        <div className="rounded-lg bg-[#FFF5E9]/60 border border-[#711B2B]/10 p-3 space-y-1">
                          <p className="text-[11px] font-bold uppercase tracking-wider text-[#711B2B]">
                            Ordered Items
                          </p>
                          {o.items.map((it) => (
                            <div
                              key={it.id}
                              className="flex items-center justify-between text-xs text-[#292323]"
                            >
                              <span>
                                {it.foodName}
                                {it.optionLabel ? ` (${it.optionLabel})` : ''} &times;{' '}
                                <strong className="font-mono-num">{it.quantity}</strong>
                              </span>
                              <span className="font-mono-num font-semibold">₹{it.lineTotal}</span>
                            </div>
                          ))}
                        </div>

                        {o.specialInstructions && (
                          <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-950">
                            <strong>Special Instructions:</strong> {o.specialInstructions}
                          </div>
                        )}
                      </div>

                      {/* ONLY TWO OVERRIDE BUTTONS PER ORDER */}
                      <div className="grid grid-cols-2 gap-3 pt-2 border-t border-[#292323]/10">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleAddDelay(o)}
                          className="inline-flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-lg bg-amber-600 text-white text-sm font-bold hover:bg-amber-700 disabled:opacity-60 transition-colors cursor-pointer"
                        >
                          <Plus className="w-4 h-4" />
                          +5 Mins Delay
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setCancelTarget(o)}
                          className="inline-flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-lg bg-red-700 text-white text-sm font-bold hover:bg-red-800 disabled:opacity-60 transition-colors cursor-pointer"
                        >
                          <XCircle className="w-4 h-4" />
                          Cancel Order
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Served Orders */}
          {recentlyReadyOrders.length > 0 && (
            <section className="space-y-4">
              <h3 className="font-display text-lg font-bold text-[#292323] flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-700" />
                Served ({recentlyReadyOrders.length})
              </h3>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {recentlyReadyOrders.slice(0, 10).map(({ order: o, tracking }) => {
                  const isBusy = busyId === o.id;
                  return (
                    <div
                      key={o.id}
                      className="bg-white rounded-xl border border-emerald-200 p-5 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setSelectedOrder(o)}
                              className="font-mono-num font-bold text-base text-[#711B2B] hover:underline cursor-pointer"
                            >
                              {o.orderNumber}
                            </button>
                            <span
                              className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${getStageBadgeClass(
                                tracking.stageLabel,
                              )}`}
                            >
                              {tracking.stageLabel}
                            </span>
                          </div>
                          <p className="text-xs text-[#292323]/75 mt-0.5">
                            {o.customerName} · {o.customerPhone} · {formatOrderType(o)}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-mono-num font-bold text-base text-[#292323]">
                            ₹{o.totalAmount}
                          </p>
                          <p
                            className={`text-xs font-semibold ${
                              o.paymentStatus === 'Paid' ? 'text-emerald-700' : 'text-amber-700'
                            }`}
                          >
                            {o.paymentMethod}: {o.paymentStatus}
                          </p>
                        </div>
                      </div>

                      <div className="text-xs text-[#292323]/85 space-y-0.5 border-y border-[#292323]/8 py-2">
                        {o.items.map((it) => (
                          <div key={it.id}>
                            {it.foodName}
                            {it.optionLabel ? ` (${it.optionLabel})` : ''} &times;{' '}
                            <strong className="font-mono-num">{it.quantity}</strong>
                          </div>
                        ))}
                      </div>

                      {/* ONLY TWO OVERRIDE BUTTONS PER ORDER */}
                      <div className="grid grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleAddDelay(o)}
                          className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-amber-600 text-white text-xs font-bold hover:bg-amber-700 disabled:opacity-60 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          +5 Mins Delay
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setCancelTarget(o)}
                          className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-red-700 text-white text-xs font-bold hover:bg-red-800 disabled:opacity-60 cursor-pointer"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          Cancel Order
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      ) : (
        /* ALL ORDERS & HISTORY TABLE VIEW */
        <>
          <div className="bg-white rounded-xl border border-[#711B2B]/12 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="relative">
              <Search className="w-4 h-4 text-[#292323]/45 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Order ID, name, phone, table..."
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-[#711B2B]/20 text-sm focus:outline-none focus:border-[#711B2B]"
              />
            </div>

            <select
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value as 'All' | AutoTrackingStageLabel)}
              className="px-3 py-2 rounded-lg border border-[#711B2B]/20 text-sm bg-white"
            >
              {STAGE_FILTERS.map((s) => (
                <option key={s} value={s}>
                  {s === 'All' ? 'All Auto Stages' : s}
                </option>
              ))}
            </select>

            <select
              value={paymentFilter}
              onChange={(e) => setPaymentFilter(e.target.value)}
              className="px-3 py-2 rounded-lg border border-[#711B2B]/20 text-sm bg-white"
            >
              <option value="All">All Payment Statuses</option>
              <option value="Unpaid">Unpaid</option>
              <option value="Paid">Paid</option>
              <option value="Refunded">Refunded</option>
            </select>

            <input
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="px-3 py-2 rounded-lg border border-[#711B2B]/20 text-sm font-mono-num"
            />
          </div>

          <div className="bg-white rounded-xl border border-[#711B2B]/12 overflow-x-auto">
            {filtered.length === 0 ? (
              <div className="p-10 text-center text-sm text-[#292323]/70">
                No orders match your current filters.
              </div>
            ) : (
              <table className="w-full text-left text-xs sm:text-sm min-w-[1040px]">
                <thead className="border-b border-[#292323]/10 text-xs text-[#292323]/65 bg-[#FFF5E9]/45">
                  <tr>
                    <th className="py-3 px-3">Order ID</th>
                    <th className="py-3 px-3">Customer</th>
                    <th className="py-3 px-3">Food Items &amp; Qty</th>
                    <th className="py-3 px-3">Total</th>
                    <th className="py-3 px-3">Table / Type</th>
                    <th className="py-3 px-3">Auto Stage &amp; Timer</th>
                    <th className="py-3 px-3">Payment</th>
                    <th className="py-3 px-3 text-right">Overrides</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292323]/8">
                  {filtered.map(({ order: o, tracking }) => {
                    const isBusy = busyId === o.id;
                    return (
                      <tr key={o.id} className="hover:bg-[#FFF5E9]/30 align-top">
                        <td className="py-3 px-3 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setSelectedOrder(o)}
                            className="font-mono-num font-semibold text-[#711B2B] hover:underline cursor-pointer"
                          >
                            {o.orderNumber}
                          </button>
                          <p className="text-[11px] text-[#292323]/55 font-mono-num">
                            {new Date(o.createdAt).toLocaleTimeString('en-IN', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </p>
                        </td>
                        <td className="py-3 px-3">
                          <p className="font-semibold text-[#292323]">{o.customerName}</p>
                          <p className="text-xs text-[#292323]/65 font-mono-num">
                            {o.customerPhone}
                          </p>
                        </td>
                        <td className="py-3 px-3 max-w-[240px]">
                          {o.items.map((it) => (
                            <div key={it.id} className="text-xs leading-snug">
                              {it.foodName}
                              {it.optionLabel ? ` (${it.optionLabel})` : ''} &times;{' '}
                              <span className="font-mono-num font-semibold">{it.quantity}</span>
                            </div>
                          ))}
                        </td>
                        <td className="py-3 px-3 font-mono-num font-bold whitespace-nowrap">
                          ₹{o.totalAmount}
                        </td>
                        <td className="py-3 px-3 text-xs whitespace-nowrap font-medium">
                          {formatOrderType(o)}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap space-y-1">
                          <span
                            className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded border ${getStageBadgeClass(
                              tracking.stageLabel,
                            )}`}
                          >
                            {tracking.stageLabel}
                          </span>
                          {!tracking.isTerminal && (
                            <p className="text-[11px] font-mono-num text-[#292323]/65">
                              {tracking.isReady
                                ? 'Ready / Served'
                                : `${tracking.estimatedReadyLabel} (${tracking.remainingFormatted})`}
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-3 text-xs whitespace-nowrap">
                          <div className="font-medium text-[#292323]">{o.paymentMethod}</div>
                          <div
                            className={`font-semibold ${
                              o.paymentStatus === 'Paid' ? 'text-emerald-700' : 'text-amber-700'
                            }`}
                          >
                            {o.paymentStatus}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap space-x-1.5">
                          {!tracking.isTerminal ? (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleAddDelay(o)}
                                className="px-2.5 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 disabled:opacity-60 cursor-pointer"
                              >
                                +5 Mins Delay
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setCancelTarget(o)}
                                className="px-2.5 py-1.5 rounded-lg bg-red-700 text-white text-xs font-semibold hover:bg-red-800 disabled:opacity-60 cursor-pointer"
                              >
                                Cancel Order
                              </button>
                            </>
                          ) : (
                            <span className="text-xs font-semibold text-red-700">Cancelled</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}

      {/* Cancel Order Confirmation Modal */}
      {cancelTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 border border-[#711B2B]/15 shadow-xl">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="font-display text-xl font-bold text-red-800">
                  Cancel Order {cancelTarget.orderNumber}?
                </h3>
                <p className="text-xs text-[#292323]/70 mt-0.5">
                  {cancelTarget.customerName} · {formatOrderType(cancelTarget)} · ₹
                  {cancelTarget.totalAmount}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                className="p-1 rounded hover:bg-[#FFF5E9] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#292323]/80">
              Cancelling this order will immediately stop the customer&apos;s live countdown tracker
              and mark the order as <strong>Cancelled</strong> in Firebase Realtime Database.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                className="px-4 py-2 rounded-lg border border-[#292323]/20 text-xs font-semibold cursor-pointer"
              >
                Keep Order
              </button>
              <button
                type="button"
                onClick={() => void handleCancelOrder(cancelTarget)}
                className="px-4 py-2 rounded-lg bg-red-700 text-white text-xs font-semibold hover:bg-red-800 cursor-pointer"
              >
                Confirm Cancel Order
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Order Detail, Payment Confirmation & Receipt Modal (click Order ID to open) */}
      {selectedOrder && (() => {
        const selTracking = computeOrderTrackingState(selectedOrder, trackingStages, nowMs);
        return (
          <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
            <div className="bg-white rounded-2xl max-w-lg w-full p-6 space-y-4 border border-[#711B2B]/15 my-auto max-h-[90vh] overflow-y-auto">
              <div className="flex items-start justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <p className="font-mono-num text-xl font-bold text-[#711B2B]">
                      {selectedOrder.orderNumber}
                    </p>
                    <span
                      className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${getStageBadgeClass(
                        selTracking.stageLabel,
                      )}`}
                    >
                      {selTracking.stageLabel}
                    </span>
                  </div>
                  <p className="text-xs text-[#292323]/65 mt-0.5">
                    {selectedOrder.customerName} · {selectedOrder.customerPhone} ·{' '}
                    {formatOrderType(selectedOrder)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedOrder(null)}
                  className="p-1.5 rounded-lg hover:bg-[#FFF5E9] cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {selectedOrder.specialInstructions && (
                <div className="rounded-lg bg-[#FFF5E9] p-3 text-xs text-[#4B101C]">
                  <span className="font-semibold">Special Instructions:</span>{' '}
                  {selectedOrder.specialInstructions}
                </div>
              )}

              <div className="divide-y divide-[#292323]/8 text-sm">
                {selectedOrder.items.map((i) => (
                  <div key={i.id} className="py-2 flex justify-between">
                    <span>
                      {i.foodName}
                      {i.optionLabel ? ` (${i.optionLabel})` : ''} &times; {i.quantity}
                    </span>
                    <span className="font-mono-num font-semibold">₹{i.lineTotal}</span>
                  </div>
                ))}
              </div>

              <div className="flex justify-between items-center pt-2 border-t border-[#292323]/10">
                <div>
                  <span className="font-semibold block">Total</span>
                  <span className="text-xs text-[#292323]/65">
                    {selectedOrder.paymentMethod} ({selectedOrder.paymentStatus})
                  </span>
                </div>
                <span className="font-mono-num text-xl font-bold text-[#711B2B]">
                  ₹{selectedOrder.totalAmount}
                </span>
              </div>

              <div className="flex flex-wrap gap-2 pt-2 border-t border-[#292323]/10">
                {selectedOrder.paymentStatus === 'Unpaid' && !selTracking.isTerminal && (
                  <button
                    type="button"
                    disabled={busyId === selectedOrder.id}
                    onClick={() => void handleConfirmPayment(selectedOrder)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    Confirm Counter Paid
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handlePrintReceipt(selectedOrder, selTracking.stageLabel)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#711B2B]/25 text-xs font-semibold text-[#292323] hover:bg-[#FFF5E9] cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print Receipt
                </button>
                <a
                  href={buildCustomerWhatsAppLink(selectedOrder, selTracking.stageLabel)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-700 text-emerald-800 text-xs font-semibold hover:bg-emerald-50"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  WhatsApp Customer
                </a>
                {ownerWhatsappNumber && (
                  <a
                    href={buildOwnerWhatsAppLink(selectedOrder, selTracking.stageLabel)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#711B2B]/20 text-xs font-semibold text-[#711B2B] hover:bg-[#FFF5E9]"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    Forward to Admin
                  </a>
                )}
              </div>

              {selectedOrder.statusHistory && selectedOrder.statusHistory.length > 0 && (
                <div className="pt-3 border-t border-[#292323]/10 space-y-2">
                  <p className="text-xs font-bold uppercase tracking-wider text-[#292323]/65 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    Order Log
                  </p>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {selectedOrder.statusHistory.map((h, idx) => (
                      <div
                        key={`${h.timestamp}-${idx}`}
                        className="text-xs rounded-lg bg-[#FFF5E9]/50 border border-[#711B2B]/10 px-3 py-2 flex items-start justify-between gap-2"
                      >
                        <div>
                          <span className="font-semibold text-[#711B2B]">{h.status}</span>
                          <span className="text-[#292323]/60"> · {h.changedBy}</span>
                          {h.note && <p className="text-[#292323]/80 mt-0.5">{h.note}</p>}
                        </div>
                        <span className="font-mono-num text-[11px] text-[#292323]/55 shrink-0">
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
          </div>
        );
      })()}
    </div>
  );
}
