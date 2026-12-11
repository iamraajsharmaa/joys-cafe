import QRCode from 'qrcode';

export function getUniversalCafeUrl(customUrl?: string): string {
  const trimmed = customUrl?.trim();
  if (trimmed) return trimmed;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return '';
}

export async function generateUniversalCafeQrDataUrl(customUrl?: string): Promise<string> {
  const targetUrl = getUniversalCafeUrl(customUrl);
  if (!targetUrl) {
    throw new Error('Website URL is unavailable.');
  }
  return QRCode.toDataURL(targetUrl, {
    width: 640,
    margin: 2,
    errorCorrectionLevel: 'H',
    color: {
      dark: '#2A1815',
      light: '#FFFFFF',
    },
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export async function downloadUniversalCafeQrPng(
  cafeName = "JOY'S CAFE",
  customUrl?: string
): Promise<string> {
  const targetUrl = getUniversalCafeUrl(customUrl);
  if (!targetUrl) {
    throw new Error('Website URL is unavailable.');
  }

  const width = 1200;
  const height = 1520;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize canvas for QR export.');
  }

  // Warm cafe cream background
  ctx.fillStyle = '#FAF5ED';
  ctx.fillRect(0, 0, width, height);

  // Outer decorative frame
  ctx.strokeStyle = '#5C1D24';
  ctx.lineWidth = 6;
  drawRoundedRect(ctx, 36, 36, width - 72, height - 72, 28);
  ctx.stroke();

  ctx.strokeStyle = '#D5C3AA';
  ctx.lineWidth = 2;
  drawRoundedRect(ctx, 52, 52, width - 104, height - 104, 22);
  ctx.stroke();

  // Top burgundy banner
  ctx.save();
  drawRoundedRect(ctx, 72, 72, width - 144, 236, 20);
  ctx.fillStyle = '#5C1D24';
  ctx.fill();
  ctx.restore();

  // Gold accent bar inside banner
  ctx.fillStyle = '#D4AF37';
  ctx.fillRect(width / 2 - 90, 118, 180, 4);

  // Cafe Name
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 66px Georgia, "Times New Roman", serif';
  ctx.fillText(cafeName.toUpperCase(), width / 2, 184);

  // Banner subtitle
  ctx.fillStyle = '#F3DFC1';
  ctx.font = '600 24px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('SCAN TO ORDER FROM ANY TABLE', width / 2, 250);

  // White QR card surface
  const cardSize = 840;
  const cardX = (width - cardSize) / 2;
  const cardY = 352;
  ctx.save();
  drawRoundedRect(ctx, cardX, cardY, cardSize, cardSize, 28);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#E6D8C5';
  ctx.stroke();
  ctx.restore();

  // Render crisp high-res QR code onto offscreen canvas
  const qrSize = 760;
  const qrCanvas = document.createElement('canvas');
  await QRCode.toCanvas(qrCanvas, targetUrl, {
    width: qrSize,
    margin: 2,
    errorCorrectionLevel: 'H',
    color: {
      dark: '#2A1815',
      light: '#FFFFFF',
    },
  });

  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(qrCanvas, (width - qrSize) / 2, cardY + (cardSize - qrSize) / 2, qrSize, qrSize);
  ctx.imageSmoothingEnabled = true;

  // Instructions below QR
  ctx.fillStyle = '#2A1815';
  ctx.font = '700 38px Georgia, "Times New Roman", serif';
  ctx.fillText('1. Scan QR   •   2. Pick Your Table (1–15)   •   3. Order', width / 2, 1266);

  ctx.fillStyle = '#6B5246';
  ctx.font = '500 26px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('Freshly prepared at your table • No app download required', width / 2, 1326);

  // Display clean URL badge at bottom
  const displayUrl = String(targetUrl ?? '').replace(/^https?:\/\//i, '');
  ctx.fillStyle = '#EFE4D4';
  drawRoundedRect(ctx, 180, 1368, width - 360, 62, 14);
  ctx.fill();

  ctx.fillStyle = '#5C1D24';
  ctx.font = '600 24px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
  ctx.fillText(displayUrl, width / 2, 1400);

  const dataUrl = canvas.toDataURL('image/png');
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = 'joys-cafe-universal-qr.png';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  return dataUrl;
}
