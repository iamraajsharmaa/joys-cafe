import type { OrderRecord, TrackingStageConfig } from '../types';

export const DEFAULT_TRACKING_STAGES: TrackingStageConfig = {
  receivedMins: 2,
  preparingMins: 8,
  platingMins: 4,
  totalEstimatedMins: 15,
};

export const DEFAULT_CAFE_COORDS = {
  lat: 28.5406295,
  lng: 77.1851131,
  radiusMeters: 80,
};

export const ORDER_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes
export const ORDER_COOLDOWN_STORAGE_KEY = 'joys_cafe_last_order_at_v1';
export const SCANNED_TABLE_STORAGE_KEY = 'joys_cafe_scanned_table_v1';
export const LAST_ORDER_ID_STORAGE_KEY = 'joys_cafe_last_order_id_v1';
export const LAST_ORDER_SNAPSHOT_STORAGE_KEY = 'joys_cafe_last_order_v1';

export type AutoTrackingStageLabel =
  | 'Order Received'
  | 'Preparing your food'
  | 'Plating your food'
  | 'Served'
  | 'Cancelled'
  | 'Rejected';

export interface AutoTrackingStageStep {
  index: number;
  label: 'Order Received' | 'Preparing your food' | 'Plating your food' | 'Served';
  shortLabel: string;
  startMin: number;
  endMin: number | null;
}

export interface ComputedOrderTracking {
  isCancelled: boolean;
  isRejected: boolean;
  isTerminal: boolean;
  isReady: boolean;
  stageIndex: number; // 0..3, or -1 if cancelled/rejected
  stageLabel: AutoTrackingStageLabel;
  elapsedMinutes: number;
  remainingMs: number;
  remainingMinutes: number;
  remainingFormatted: string;
  estimatedReadyLabel: string;
  progressPercent: number;
  totalEstimatedMins: number;
  steps: AutoTrackingStageStep[];
}

export function normalizeTrackingStages(
  raw?: Partial<TrackingStageConfig> | null,
): TrackingStageConfig {
  const receivedMins = Math.min(
    60,
    Math.max(1, Math.round(Number(raw?.receivedMins ?? DEFAULT_TRACKING_STAGES.receivedMins) || 2)),
  );
  const preparingMins = Math.min(
    120,
    Math.max(1, Math.round(Number(raw?.preparingMins ?? DEFAULT_TRACKING_STAGES.preparingMins) || 8)),
  );
  const platingMins = Math.min(
    60,
    Math.max(1, Math.round(Number(raw?.platingMins ?? DEFAULT_TRACKING_STAGES.platingMins) || 4)),
  );
  const stageSum = receivedMins + preparingMins + platingMins;
  const rawTotal = Math.round(
    Number(raw?.totalEstimatedMins ?? DEFAULT_TRACKING_STAGES.totalEstimatedMins) || stageSum + 1,
  );
  const totalEstimatedMins = Math.min(240, Math.max(stageSum, rawTotal));

  return {
    receivedMins,
    preparingMins,
    platingMins,
    totalEstimatedMins,
  };
}

export function getTrackingStageSteps(configRaw?: Partial<TrackingStageConfig> | null): AutoTrackingStageStep[] {
  const cfg = normalizeTrackingStages(configRaw);
  const t1 = cfg.receivedMins;
  const t2 = t1 + cfg.preparingMins;
  const t3 = t2 + cfg.platingMins;

  return [
    {
      index: 0,
      label: 'Order Received',
      shortLabel: 'Order Received',
      startMin: 0,
      endMin: t1,
    },
    {
      index: 1,
      label: 'Preparing your food',
      shortLabel: 'Preparing',
      startMin: t1,
      endMin: t2,
    },
    {
      index: 2,
      label: 'Plating your food',
      shortLabel: 'Plating',
      startMin: t2,
      endMin: t3,
    },
    {
      index: 3,
      label: 'Served',
      shortLabel: 'Served',
      startMin: t3,
      endMin: null,
    },
  ];
}

export function computeOrderTrackingState(
  order: Pick<OrderRecord, 'createdAt' | 'orderStatus'>,
  configRaw?: Partial<TrackingStageConfig> | null,
  nowMs: number = Date.now(),
): ComputedOrderTracking {
  const cfg = normalizeTrackingStages(configRaw);
  const steps = getTrackingStageSteps(cfg);
  const t1 = cfg.receivedMins;
  const t2 = t1 + cfg.preparingMins;
  const t3 = t2 + cfg.platingMins;
  const totalMins = cfg.totalEstimatedMins;

  if (order.orderStatus === 'Cancelled') {
    return {
      isCancelled: true,
      isRejected: false,
      isTerminal: true,
      isReady: false,
      stageIndex: -1,
      stageLabel: 'Cancelled',
      elapsedMinutes: 0,
      remainingMs: 0,
      remainingMinutes: 0,
      remainingFormatted: '00:00',
      estimatedReadyLabel: 'Order Cancelled',
      progressPercent: 0,
      totalEstimatedMins: totalMins,
      steps,
    };
  }

  if (order.orderStatus === 'Rejected') {
    return {
      isCancelled: false,
      isRejected: true,
      isTerminal: true,
      isReady: false,
      stageIndex: -1,
      stageLabel: 'Rejected',
      elapsedMinutes: 0,
      remainingMs: 0,
      remainingMinutes: 0,
      remainingFormatted: '00:00',
      estimatedReadyLabel: 'Order Rejected',
      progressPercent: 0,
      totalEstimatedMins: totalMins,
      steps,
    };
  }

  const createdMs =
    typeof order.createdAt === 'number'
      ? order.createdAt
      : /^\d+$/.test(String(order.createdAt || '').trim())
        ? Number(order.createdAt)
        : new Date(order.createdAt).getTime();
  const safeCreatedMs = Number.isFinite(createdMs) ? createdMs : nowMs;
  const rawElapsedMs = nowMs - safeCreatedMs;
  const clampedElapsedMs = Math.max(0, rawElapsedMs);
  const elapsedMinutes = clampedElapsedMs / 60_000;

  let stageIndex = 0;
  let stageLabel: AutoTrackingStageLabel = 'Order Received';
  if (elapsedMinutes >= t3) {
    stageIndex = 3;
    stageLabel = 'Served';
  } else if (elapsedMinutes >= t2) {
    stageIndex = 2;
    stageLabel = 'Plating your food';
  } else if (elapsedMinutes >= t1) {
    stageIndex = 1;
    stageLabel = 'Preparing your food';
  }

  const readyAtMs = safeCreatedMs + totalMins * 60_000;
  const remainingMs = Math.max(0, readyAtMs - nowMs);
  const remainingSecondsTotal = Math.ceil(remainingMs / 1000);
  const remainingMinutes = Math.ceil(remainingMs / 60_000);

  const mm = Math.floor(remainingSecondsTotal / 60);
  const ss = remainingSecondsTotal % 60;
  const remainingFormatted = `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;

  const isReady = stageIndex === 3;
  const estimatedReadyLabel =
    stageIndex === 3
      ? 'Served — Enjoy your meal!'
      : remainingMinutes === 1
        ? 'Estimated ready in 1 min'
        : `Estimated ready in ${remainingMinutes} mins`;

  const totalDurationMs = Math.max(60_000, totalMins * 60_000);
  const progressPercent =
    remainingMs <= 0
      ? 100
      : Math.min(99, Math.max(4, Math.round((clampedElapsedMs / totalDurationMs) * 100)));

  return {
    isCancelled: false,
    isRejected: false,
    isTerminal: false,
    isReady,
    stageIndex,
    stageLabel,
    elapsedMinutes,
    remainingMs,
    remainingMinutes,
    remainingFormatted,
    estimatedReadyLabel,
    progressPercent,
    totalEstimatedMins: totalMins,
    steps,
  };
}

/**
 * Sanitizes a table query param or input value (e.g., "?table=4" or "?table=Table 4" -> "4").
 */
export function sanitizeTableValue(raw: string | null | undefined): string {
  if (!raw) return '';
  let cleaned = String(raw ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[^a-zA-Z0-9\s-]/g, '')
    .trim()
    .slice(0, 20);
  cleaned = String(cleaned ?? '').replace(/^table\s+/i, '').trim();
  return cleaned;
}

/**
 * Formats a table number cleanly as "Table X" without duplicating "Table".
 */
export function formatTableLabel(raw: string | null | undefined): string {
  const clean = sanitizeTableValue(raw);
  return clean ? `Table ${clean}` : '';
}

/**
 * Reads ?table=X from the URL (falling back to sessionStorage if previously scanned in this tab).
 */
export function readTableFromUrlOrSession(): string {
  if (typeof window === 'undefined') return '';
  try {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = sanitizeTableValue(params.get('table'));
    if (fromUrl) {
      sessionStorage.setItem(SCANNED_TABLE_STORAGE_KEY, fromUrl);
      return fromUrl;
    }
    const fromSession = sanitizeTableValue(sessionStorage.getItem(SCANNED_TABLE_STORAGE_KEY));
    return fromSession;
  } catch {
    return '';
  }
}

/**
 * Haversine distance in meters between two WGS84 lat/lng coordinates.
 */
export function calculateDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const R = 6_371_000; // Earth radius in meters
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

/**
 * Reads remaining anti-spam cooldown in milliseconds from localStorage.
 */
export function getRemainingOrderCooldownMs(nowMs: number = Date.now()): number {
  if (typeof window === 'undefined') return 0;
  try {
    const raw = localStorage.getItem(ORDER_COOLDOWN_STORAGE_KEY);
    if (!raw) return 0;
    const lastOrderAt = Number(raw);
    if (!Number.isFinite(lastOrderAt) || lastOrderAt <= 0) return 0;
    const elapsed = nowMs - lastOrderAt;
    if (elapsed < 0 || elapsed >= ORDER_COOLDOWN_MS) return 0;
    return ORDER_COOLDOWN_MS - elapsed;
  } catch {
    return 0;
  }
}

export function recordOrderCooldownTimestamp(nowMs: number = Date.now()): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(ORDER_COOLDOWN_STORAGE_KEY, String(nowMs));
  } catch {
    // Ignore storage quota restrictions
  }
}

export function formatCooldownMmSs(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

/**
 * Purges any legacy order keys from localStorage so orders are strictly read from Firebase RTDB.
 */
export function purgeLegacyOrderStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(LAST_ORDER_ID_STORAGE_KEY);
    localStorage.removeItem(LAST_ORDER_SNAPSHOT_STORAGE_KEY);
  } catch {
    // Ignore storage restrictions
  }
}
