// prismBead — a drop of glass on the prism point you're holding.
//
// PROTOTYPE (branch only). Press a point on the logging prism and it swells from
// the flat marker into a bead of clear glass that bends the copper detent ticks
// and the outline beneath it as you drag; let go and it settles back into the
// marker. It draws with Liquid Glass UI's engine (engine.ts, copied verbatim, MIT,
// github.com/bilalgursen/liquid-glass): one shared WebGL2 context that stops when
// nothing moves. What the bead bends is the prism's own SVG, rasterised as it is
// drawn, so it works for either skin without a second renderer.
//
// It never changes the prism's values or math: it only reads where the held
// point is. Without WebGL2, with reduced motion, or if the GPU context is lost,
// `createPrismBead` returns null / goes quiet and the flat marker stays.

import { getGlassEngine, SPRINGS, stepSpring, clamp, lerp, type GlassView, type Spring, type Rgb } from './engine.ts';

const VIEW_W = 340;
const VIEW_H = 310;
/** Bead radius in viewBox units: resting (about the marker) and held. */
const R_REST = 6;
const R_HELD = 17;
/** Below this much open, the flat marker shows instead of the glass. */
const SHOW_AT = 0.12;

const hexRgb = (hex: string): Rgb => {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

export interface PrismBead {
  /** Called on every prism render: which point is held (-1 none), where it is (viewBox units), and the SVG drawn. */
  sync: (index: number, held: boolean, x: number, y: number, markup: string) => void;
  /** The point whose flat marker the glass is standing in for (-1 none). */
  covering: () => number;
  destroy: () => void;
}

export function createPrismBead(
  wrap: HTMLElement,
  canvas: HTMLCanvasElement,
  opts: { tint: string; surface: string; rim: string; onCoverChange: () => void },
): PrismBead | null {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  const engine = getGlassEngine();
  const ctx = canvas.getContext('2d');
  if (!engine || !ctx) return null;

  const open: Spring = { x: 0, v: 0 };
  let index = -1;
  let held = false;
  let px = 0, py = 0;
  let dead = false;
  let shownIdx = -1;

  // The backdrop: the prism SVG as an image, refreshed when the markup changes.
  let img: HTMLImageElement | null = null;
  let lastMarkup = '';
  let tainted = false;
  const raster = (markup: string) => {
    if (markup === lastMarkup || tainted) return;
    lastMarkup = markup;
    const w = wrap.clientWidth, h = wrap.clientHeight;
    const doc = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + VIEW_W + ' ' + VIEW_H + '" width="' + w + '" height="' + h + '">' + markup + '</svg>';
    const next = new Image();
    next.onload = () => {
      if (dead) return;
      // Some browsers taint a canvas an SVG image touches; WebGL can't read it then.
      try {
        const probe = document.createElement('canvas');
        probe.width = probe.height = 1;
        const p = probe.getContext('2d', { willReadFrequently: true });
        p?.drawImage(next, 0, 0, 1, 1);
        p?.getImageData(0, 0, 1, 1);
      } catch {
        tainted = true;
        return;
      }
      img = next;
      view.dirty = true;
      engine.wake();
    };
    next.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(doc);
  };

  const setCover = () => {
    const next = !tainted && img && open.x > SHOW_AT ? index : -1;
    if (next !== shownIdx) { shownIdx = next; opts.onCoverChange(); }
  };

  const tint = hexRgb(opts.tint);
  const surface = hexRgb(opts.surface);
  const rim = hexRgb(opts.rim);

  const view: GlassView = {
    canvas,
    ctx,
    dirty: false,
    visible: true,
    step: (dt) => {
      const moving = stepSpring(open, held ? 1 : 0, SPRINGS.press, dt);
      setCover();
      if (!held && open.x < 0.02 && !moving) { index = -1; setCover(); }
      return moving || held;
    },
    lens: () => {
      if (index < 0 || tainted || !img || open.x < SHOW_AT) return null;
      const w = wrap.clientWidth, h = wrap.clientHeight;
      const k = w / VIEW_W;
      const o = clamp(open.x, 0, 1.15);
      const r = lerp(R_REST, R_HELD, o) * k;
      const cx = px * k, cy = py * k;
      const box = wrap.getBoundingClientRect();
      const pc = clamp(open.x);
      return {
        left: 0,
        top: 0,
        width: w,
        height: h,
        unit: (2 * r) / 80,
        cx,
        cy,
        hx: r,
        hy: r,
        radius: 999,
        bodyX: 0,
        bevel: 62 * 0.9,
        shadow: 0.14 * pc,
        shadowSoftness: 30,
        shadowOffset: 14,
        strength: pc,
        color: tint,
        surface,
        edgeClear: 0,
        border: rim,
        borderAlpha: 0.55 * pc,
        refraction: {
          paint: (back) => {
            if (img) back.drawImage(img, 0, 0, w, h);
          },
          refract: 0,
          magnify: 0,
          dispersion: 0,
          blurCenter: 0.35,
          blurEdge: 1.6,
          frost: 0,
          // A dome: the bevel is half the bead, so it reads as a lens over the ticks.
          bezel: { depth: r, bend: r * 0.65, zoom: 1.5, split: 0.05, shine: 0.5 },
        },
        cursorLight: false,
        pointerLight: false,
        screenX: box.left + cx,
        screenY: box.top + cy,
      };
    },
    lost: () => { dead = true; index = -1; shownIdx = -1; opts.onCoverChange(); },
  };

  const io = new IntersectionObserver(([e]) => { view.visible = !!e?.isIntersecting; });
  io.observe(wrap);
  engine.add(view);

  return {
    sync: (i, h, x, y, markup) => {
      if (dead) return;
      if (h && i >= 0) index = i;
      held = h && i >= 0;
      if (index >= 0 && i === index) { px = x; py = y; }
      if (index >= 0) raster(markup);
      view.dirty = true;
      engine.wake();
    },
    covering: () => shownIdx,
    destroy: () => {
      dead = true;
      io.disconnect();
      engine.remove(view);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
  };
}
