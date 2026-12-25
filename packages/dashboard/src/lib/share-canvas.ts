/** Draws a share card (share.ts) on a canvas. Colors and marks: docs/brand. */
import { FOG, MARK_CUTS, MARK_DOT, MARK_HORIZON, NIGHT, SIGNAL, WORDMARK, WORDMARK_VIEWBOX } from './brand';
import { areaPath } from './chart';
import { smooth, type ShareCopy, type ShareMetric } from './share';

export type ShareTheme = 'dark' | 'light';
export type ShareFormat = 'wide' | 'square';

/** Layout sizes; the picture has twice as many pixels, so it stays sharp when platforms scale it. */
export const SHARE_SIZES: Record<ShareFormat, { width: number; height: number }> = {
  wide: { width: 1200, height: 675 },
  square: { width: 1080, height: 1080 },
};
const SCALE = 2;

const COLORS = {
  dark: {
    bg: NIGHT,
    ink: '#f3f4f6',
    soft: '#b4b8bf',
    faint: '#8a9099',
    prev: '#5d626c',
    rule: 'rgba(255,255,255,0.14)',
    wash: 'rgba(255,255,255,0.06)',
  },
  light: {
    bg: FOG,
    ink: NIGHT,
    soft: '#3d424a',
    faint: '#5b616b',
    prev: '#a6aab2',
    rule: 'rgba(11,12,14,0.14)',
    wash: 'rgba(11,12,14,0.055)',
  },
} as const;

const DISPLAY = "'Inter Tight', 'Inter', system-ui, sans-serif";
const TEXT = "'Inter', system-ui, sans-serif";
const MONO = "'IBM Plex Mono', ui-monospace, monospace";

/** Canvas text does not wait for web fonts, so load the ones the card uses first. */
export async function loadShareFonts(): Promise<void> {
  await Promise.allSettled([`600 100px 'Inter Tight'`, `500 24px 'Inter'`, `500 18px 'IBM Plex Mono'`].map((f) => document.fonts.load(f)));
}

/** Shortens text with an ellipsis until it fits. */
function fit(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  const chars = [...text];
  while (chars.length > 1 && ctx.measureText(`${chars.join('')}…`).width > width) chars.pop();
  return `${chars.join('')}…`;
}

type Point = [number, number];

function drawLine(ctx: CanvasRenderingContext2D, points: Array<Point | null>, color: string, width: number, dash: number[] = []): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash(dash);
  ctx.beginPath();
  let pen = false;
  for (const p of points) {
    if (p) {
      if (pen) ctx.lineTo(...p);
      else ctx.moveTo(...p);
    }
    pen = p !== null;
  }
  ctx.stroke();
  ctx.restore();
}

function drawLogo(ctx: CanvasRenderingContext2D, x: number, centerY: number, size: number, ink: string): void {
  const cut = MARK_CUTS.full;
  ctx.save();
  ctx.translate(x, centerY - size / 2);
  ctx.scale(size / 48, size / 48);
  ctx.save();
  ctx.globalAlpha = 0.4;
  drawLine(
    ctx,
    [
      [MARK_HORIZON.x, MARK_HORIZON.y1],
      [MARK_HORIZON.x, MARK_HORIZON.y2],
    ],
    ink,
    2,
    [2.5, 3],
  );
  ctx.restore();
  drawLine(
    ctx,
    cut.line.split(' ').map((p) => p.split(',').map(Number) as Point),
    ink,
    cut.stroke,
  );
  ctx.fillStyle = SIGNAL;
  ctx.beginPath();
  ctx.arc(MARK_DOT.cx, MARK_DOT.cy, cut.dot, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const [vx, vy, , vh] = WORDMARK_VIEWBOX.split(' ').map(Number) as [number, number, number, number];
  const k = (size * 0.84) / vh;
  ctx.save();
  ctx.translate(x + size * 1.3, centerY - (size * 0.84) / 2);
  ctx.scale(k, k);
  ctx.translate(-vx, -vy);
  ctx.fillStyle = ink;
  ctx.fill(new Path2D(WORDMARK));
  ctx.restore();
}

export function drawShareCard(
  canvas: HTMLCanvasElement,
  card: { copy: ShareCopy; metric: ShareMetric; theme: ShareTheme; format: ShareFormat },
): void {
  const { copy, metric, theme, format } = card;
  const { width: w, height: h } = SHARE_SIZES[format];
  const c = COLORS[theme];
  const square = format === 'square';
  canvas.width = w * SCALE;
  canvas.height = h * SCALE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = c.bg;
  ctx.fillRect(0, 0, w, h);

  const pad = square ? 72 : 64;
  const inner = w - 2 * pad;
  const text = (s: string, x: number, y: number, font: string, color: string, o: { align?: CanvasTextAlign; spacing?: number } = {}) => {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = o.align ?? 'left';
    ctx.letterSpacing = `${o.spacing ?? 0}px`;
    ctx.fillText(s, x, y);
  };

  // Header: whose data, and when.
  let y = pad + 24;
  const range = copy.range.toUpperCase();
  text(range, w - pad, y, `500 18px ${MONO}`, c.faint, { align: 'right', spacing: 1.2 });
  const rangeWidth = ctx.measureText(range).width;
  ctx.font = `600 30px ${DISPLAY}`;
  ctx.letterSpacing = '-0.3px';
  text(fit(ctx, copy.name, inner - rangeWidth - 32), pad, y, `600 30px ${DISPLAY}`, c.ink, { spacing: -0.3 });

  // Headline.
  const big = square ? 176 : 136;
  y += big + (square ? 40 : 10);
  text(copy.headline, pad - big * 0.04, y, `600 ${big}px ${DISPLAY}`, c.ink, { spacing: -big * 0.035 });
  y += square ? 78 : 60;
  text(copy.phrase, pad, y, `500 ${square ? 36 : 30}px ${TEXT}`, c.ink);
  if (copy.detail) {
    y += square ? 46 : 38;
    text(copy.detail, pad, y, `500 ${square ? 26 : 22}px ${TEXT}`, c.faint);
  }

  // Footer: the watermark, always there.
  const rule = h - pad - (square ? 72 : 56);
  ctx.fillStyle = c.rule;
  ctx.fillRect(pad, rule, inner, 1);
  const footY = rule + (h - rule) / 2 + 2;
  drawLogo(ctx, pad, footY, square ? 44 : 38, c.ink);
  text('searchkeep.dev', w - pad, footY + 7, `500 ${square ? 22 : 20}px ${MONO}`, c.soft, { align: 'right' });

  // Chart: from zero, so the slope is honest; ink for now, grey for before, the Signal dot for today.
  const values = smooth(metric.values);
  const previous = copy.compares ? smooth(metric.previousValues ?? []) : [];
  const top = y + (square ? 64 : 40);
  const bottom = rule - (square ? 48 : 32);
  const max = Math.max(1, ...values.map((v) => v ?? 0), ...previous.map((v) => v ?? 0));
  const n = Math.max(values.length, previous.length);
  if (n < 2) return;
  const at = (v: number | null, i: number): Point | null =>
    v === null ? null : [pad + (i / (n - 1)) * (inner - 8), bottom - (v / max) * (bottom - top)];
  if (previous.some((v) => v !== null)) {
    drawLine(ctx, previous.map(at), c.prev, 2.5, [2, 7]);
    const label = 'PREVIOUS PERIOD';
    text(label, w - pad, y, `500 16px ${MONO}`, c.faint, { align: 'right', spacing: 1 });
    const x = w - pad - ctx.measureText(label).width - 14;
    drawLine(
      ctx,
      [
        [x - 34, y - 6],
        [x, y - 6],
      ],
      c.prev,
      2.5,
      [2, 7],
    );
  }
  const line = values.map(at);
  ctx.fillStyle = c.wash;
  ctx.fill(new Path2D(areaPath(line, bottom)));
  drawLine(ctx, line, c.ink, 4);
  const last = [...line].reverse().find((p) => p !== null);
  if (last) {
    ctx.fillStyle = SIGNAL;
    ctx.beginPath();
    ctx.arc(last[0], last[1], 9, 0, Math.PI * 2);
    ctx.fill();
  }
}

export function canvasPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be made'))), 'image/png'),
  );
}
