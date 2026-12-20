// Procedural flat & original plush Bloub avatar engine and Canvas 2D renderer for Honk.
// Pure, clock-free geometry and morphing adapted from jeremy-prt/bloub (MIT).
import type { AnimatedNode, CanvasNumber, CanvasRenderingContext2D } from "nsh";
import {
  BLOUB_EXPRESSIONS,
  BLOUB_EYE_FIT,
  BLOUB_FACES,
  BLOUB_PLUSH_SHAPES,
  BLOUB_RADII,
  BLOUB_REACTIONS,
  BLOUB_SHAPES,
  type BloubExpressionId,
  type BloubEyeSpec,
  type BloubFaceSpec,
  type BloubPlushShapeId,
  type BloubShapeId,
} from "./bloubData";

export {
  BLOUB_EXPRESSIONS,
  BLOUB_PLUSH_SHAPES,
  BLOUB_SHAPES,
  type BloubExpressionId,
  type BloubFaceSpec,
  type BloubPlushShapeId,
  type BloubShapeId,
};

export type BloubStyle = "flat" | "plush";

/** Curated 2×5 shapes shown in the bot appearance picker (all 14 remain supported). */
export const BLOUB_PICKER_SHAPES: readonly BloubShapeId[] = BLOUB_SHAPES.slice(0, 10);

/** Curated 2×5 expressions shown in the bot appearance picker (all 16 remain supported). */
export const BLOUB_PICKER_EXPRESSIONS: readonly BloubExpressionId[] = BLOUB_EXPRESSIONS.slice(0, 10);

/** Curated high-contrast Bloub body colours; the first is the default. */
export const BLOUB_COLORS: readonly string[] = [
  "#6741d9",
  "#0a6ed1",
  "#1a9e6e",
  "#2fbfa0",
  "#f08a24",
  "#e5484d",
  "#c2255c",
  "#1c1c1e",
];

export const DEFAULT_BLOUB_SHAPE: BloubPlushShapeId = "ghost";
export const DEFAULT_BLOUB_COLOR = BLOUB_COLORS[0];
export const DEFAULT_BLOUB_EXPRESSION: BloubExpressionId = "curious";

export type BloubReaction = "idle" | "wink" | "notify" | "wide";

export interface BloubProjectedEye {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
  w: number;
  h: number;
  alpha: number;
}

export interface BloubNotifDot {
  x: number;
  y: number;
  r: number;
  notch: number;
}

export interface BloubZ {
  x: number;
  y: number;
  size: number;
  opacity: number;
}

/** Optional native-driven idle animations (zero JS per frame inside `<Canvas>`). */
export interface BloubNativeIdle {
  blinkY: CanvasNumber;
  driftX: CanvasNumber;
  driftY: CanvasNumber;
  breathY: CanvasNumber;
  /** Native-animated floating Zs for sleepy Plush bots. */
  zs?: readonly { x: CanvasNumber; y: CanvasNumber; scale: CanvasNumber; opacity: CanvasNumber }[];
}

export interface BloubFrame {
  radii: readonly number[];
  scale: number;
  color: string;
  discColor: string;
  eyeColor: string;
  cx: number;
  cy: number;
  sx: number;
  sy: number;
  sleepy: boolean;
  eyes: BloubProjectedEye[];
  notif: BloubNotifDot | null;
  zs: BloubZ[];
}

const TAU = Math.PI * 2;
const SAMPLES = 64;
const ANGLES = Array.from({ length: SAMPLES }, (_, i) => (i / SAMPLES) * TAU);
const COS_A = ANGLES.map(Math.cos);
const SIN_A = ANGLES.map(Math.sin);
const SHAPE_SET = new Set<string>(BLOUB_SHAPES);
const PLUSH_SHAPE_SET = new Set<string>(BLOUB_PLUSH_SHAPES);
const EXPR_SET = new Set<string>(BLOUB_EXPRESSIONS);

/** Unit blob radius as a fraction of avatar diameter (keeps all shapes & notify dot inside the circular mask). */
export const BLOUB_SCALE_RATIO = 0.36;

export function isBloubShape(s: string): s is BloubShapeId {
  return SHAPE_SET.has(s);
}

export function isBloubPlushShape(s: string): s is BloubPlushShapeId {
  return PLUSH_SHAPE_SET.has(s);
}

export function isBloubExpression(s: string): s is BloubExpressionId {
  return EXPR_SET.has(s);
}

/**
 * Resolves the effective expression for a notification or bot status:
 * time-sensitive (unsilenced) → `surprised`, silenced or passive → `sleepy`,
 * otherwise the bot's configured expression. Mirrors HonkKit and Android :core.
 */
export function bloubNotificationExpression(
  base: BloubExpressionId,
  level: string,
  silenced: boolean,
): BloubExpressionId {
  if (level === "timeSensitive" && !silenced) return "surprised";
  if (silenced || level === "passive") return "sleepy";
  return base;
}

/** Deterministic animation phase offset (seconds) so bots in a list blink independently. */
export function bloubPhase(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 6000) / 100;
}

/** Picks a playful random Bloub combination from the curated sets, avoiding the previous shape when possible. */
export function randomBloub(avoidShape?: BloubShapeId): {
  shape: BloubShapeId;
  color: string;
  expression: BloubExpressionId;
} {
  const shapes = avoidShape ? BLOUB_PICKER_SHAPES.filter((s) => s !== avoidShape) : BLOUB_PICKER_SHAPES;
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];
  return {
    shape: pick(shapes),
    color: pick(BLOUB_COLORS),
    expression: pick(BLOUB_PICKER_EXPRESSIONS),
  };
}

function clamp(v: number, lo = 0, hi = 1): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeOutQuint(t: number): number {
  return 1 - (1 - t) ** 5;
}

function parseHex(hex: string): [number, number, number] {
  const v = Number.parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function toHex(r: number, g: number, b: number): string {
  const f = (n: number) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, "0");
  return `#${f(r)}${f(g)}${f(b)}`;
}

function mixHex(a: string, b: string, t: number): string {
  const [ar, ag, ab] = parseHex(a);
  const [br, bg, bb] = parseHex(b);
  return toHex(lerp(ar, br, t), lerp(ag, bg, t), lerp(ab, bb, t));
}

/** Soft tinted circular badge background & high-contrast eye colour for a body hex. */
export function bloubColors(bodyHex: string): { disc: string; eye: string } {
  const [r, g, b] = parseHex(bodyHex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (lum > 0.82) return { disc: "#2c2c2e", eye: "#1c1c1e" };
  return { disc: mixHex("#ffffff", bodyHex, 0.14), eye: "#ffffff" };
}

function srgbToLin(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linToSrgb(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.max(c, 0) ** (1 / 2.4) - 0.055;
}

/** 256-entry RGB velvet LUT matching the WGSL shader, HonkKit Swift, and Android :core. */
export function plushTintLUT(bodyHex: string): Uint8Array {
  const [r, g, b] = parseHex(bodyHex).map((v) => srgbToLin(v / 255));
  const mid = srgbToLin(0.55);
  const lut = new Uint8Array(768);
  for (let i = 0; i < 256; i++) {
    const f = i / 255;
    const shade = (srgbToLin(f) / mid) ** 0.6;
    const sheen = 0.08 * Math.max(0, (f - 0.55) / 0.45) ** 2;
    const rgb = [r, g, b];
    for (let ch = 0; ch < 3; ch++) {
      const n = Math.min(1, rgb[ch] * shade);
      lut[i * 3 + ch] = Math.max(0, Math.min(255, Math.round(linToSrgb(n + (1 - n) * sheen) * 255)));
    }
  }
  return lut;
}

/** GPU WGSL shader that tints a neutral-gray studio plush texture into any rich velvet colour. */
export const PLUSH_TINT_WGSL = /* wgsl */ `
struct Uniforms {
  tint: vec4f,
};

fn srgb_to_lin(c: f32) -> f32 {
  if (c <= 0.04045) { return c / 12.92; }
  return pow((c + 0.055) / 1.055, 2.4);
}

fn lin_to_srgb(c: f32) -> f32 {
  if (c <= 0.0031308) { return c * 12.92; }
  return 1.055 * pow(max(c, 0.0), 1.0 / 2.4) - 0.055;
}

fn shade(uv: vec2f) -> vec4f {
  let src = sample_content(uv);
  if (src.a <= 0.004) { return vec4f(0.0); }
  let g = clamp(src.r, 0.0, 1.0);
  let mid = srgb_to_lin(0.55);
  let lg = srgb_to_lin(g);
  let shade_k = select(0.0, pow(lg / mid, 0.6), lg > 1e-6);
  let h = max(0.0, (g - 0.55) / 0.45);
  let sheen = 0.08 * h * h;
  let tr = min(1.0, srgb_to_lin(uniforms.tint.r) * shade_k);
  let tg = min(1.0, srgb_to_lin(uniforms.tint.g) * shade_k);
  let tb = min(1.0, srgb_to_lin(uniforms.tint.b) * shade_k);
  let r = lin_to_srgb(tr + (1.0 - tr) * sheen);
  let gg = lin_to_srgb(tg + (1.0 - tg) * sheen);
  let b = lin_to_srgb(tb + (1.0 - tb) * sheen);
  return vec4f(r, gg, b, src.a);
}
`;

function radiusAtAngle(radii: readonly number[], angle: number): number {
  const n = radii.length;
  const pos = (((angle / TAU) % 1) + 1) % 1 * n;
  const i = Math.floor(pos);
  return lerp(radii[i % n] ?? 1, radii[(i + 1) % n] ?? 1, pos - i);
}

function rotatePair(u: [number, number, number], v: [number, number, number], rad: number): [[number, number, number], [number, number, number]] {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s],
    [v[0] * c - u[0] * s, v[1] * c - u[1] * s, v[2] * c - u[2] * s],
  ];
}

function eyeAlpha(depth: number): number {
  return clamp((depth - 0.02) / 0.1);
}

function eyeOpenScale(open: number): number {
  return 0.06 + 0.94 * clamp(open);
}

function blendEye(a: BloubEyeSpec, b: BloubEyeSpec, t: number): BloubEyeSpec {
  return {
    w: lerp(a.w, b.w, t),
    h: lerp(a.h, b.h, t),
    tilt: lerp(a.tilt, b.tilt, t),
    open: lerp(a.open, b.open, t),
  };
}

function blendFace(a: BloubFaceSpec, b: BloubFaceSpec, t: number): BloubFaceSpec {
  return {
    yaw: lerp(a.yaw, b.yaw, t),
    pitch: lerp(a.pitch, b.pitch, t),
    roll: lerp(a.roll, b.roll, t),
    split: lerp(a.split, b.split, t),
    eyes: [blendEye(a.eyes[0], b.eyes[0], t), blendEye(a.eyes[1], b.eyes[1], t)],
  };
}

function eyeFitOffset(shape: BloubShapeId, faceKey: string): readonly [number, number] {
  return BLOUB_EYE_FIT[shape]?.[faceKey] ?? [0, 0];
}

// Deterministic pseudo-random blink schedule (identical philosophy to jeremy-prt/bloub).
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BLINK_DUR = 0.18;
const BLINK_TIMES: number[] = (() => {
  const rng = mulberry32(24301);
  const out: number[] = [];
  let t = 1.4;
  while (t < 900) {
    out.push(t);
    t += 1.9 + rng() * 2.7;
    if (rng() < 0.18) {
      out.push(t);
      t += 0.24;
    }
  }
  return out;
})();
const BLINK_LOOP = BLINK_TIMES[BLINK_TIMES.length - 1] + 1.9 - BLINK_TIMES[0];

function blinkLid(t: number): number {
  const m = ((t % BLINK_LOOP) + BLINK_LOOP) % BLINK_LOOP;
  let lo = 0;
  let hi = BLINK_TIMES.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (BLINK_TIMES[mid] <= m) lo = mid + 1;
    else hi = mid;
  }
  const start = BLINK_TIMES[lo - 1];
  if (start === undefined || m - start >= BLINK_DUR) return 1;
  const u = (m - start) / BLINK_DUR;
  return u < 0.45 ? 1 - u / 0.45 : (u - 0.45) / 0.55;
}

function loopNoise(t: number, period: number, phase = 0): number {
  const r = (t / period) * TAU;
  return 0.55 * Math.sin(r + phase) + 0.3 * Math.sin(2 * r + phase * 1.7 + 1.1) + 0.15 * Math.sin(3 * r + phase * 2.3 + 2.4);
}

function projectEyes(
  face: BloubFaceSpec,
  radii: readonly number[],
  scale: number,
  centerX: number,
  centerY: number,
  offsetX: number,
  offsetY: number,
  lid: number,
): BloubProjectedEye[] {
  let fwd: [number, number, number] = [0, 0, 1];
  let right: [number, number, number] = [1, 0, 0];
  let down: [number, number, number] = [0, 1, 0];
  [fwd, right] = rotatePair(fwd, right, (face.yaw * Math.PI) / 180);
  [down, fwd] = rotatePair(down, fwd, (face.pitch * Math.PI) / 180);
  [right, down] = rotatePair(right, down, (face.roll * Math.PI) / 180);

  const step = TAU / radii.length;
  const raw: { x: number; y: number; a: number; b: number; c: number; d: number; depth: number; spec: BloubEyeSpec }[] = [];
  let spanSum = 0;

  for (let idx = 0; idx < 2; idx++) {
    const side = idx === 0 ? -1 : 1;
    const [pos, tangentX] = rotatePair(fwd, right, (face.split * side * Math.PI) / 180);
    const spec = face.eyes[idx];
    const tilt = (spec.tilt * Math.PI) / 180;
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);
    const a = tangentX[0] * ct + down[0] * st;
    const b = tangentX[1] * ct + down[1] * st;
    const c = -tangentX[0] * st + down[0] * ct;
    const d = -tangentX[1] * st + down[1] * ct;
    let ex = pos[0] * scale;
    let ey = pos[1] * scale;
    const ang = Math.atan2(ey, ex);
    const fit =
      (radiusAtAngle(radii, ang - step) + 2 * radiusAtAngle(radii, ang) + radiusAtAngle(radii, ang + step)) / 4;
    ex *= fit;
    ey *= fit;
    const shortSide = Math.min(spec.w, spec.h);
    spanSum += Math.abs(a) * (spec.w - shortSide) + Math.abs(c) * (spec.h - shortSide) + shortSide * Math.hypot(a, c);
    raw.push({ x: ex, y: ey, a, b, c, d, depth: pos[2], spec });
  }

  const sepAlpha = eyeAlpha(Math.min(raw[0].depth, raw[1].depth));
  const push = Math.max(0, ((spanSum / 2 + 0.02) * scale - (raw[1].x - raw[0].x)) / 2) * sepAlpha;
  raw[0].x -= push;
  raw[1].x += push;

  const out: BloubProjectedEye[] = [];
  for (const r of raw) {
    const alpha = eyeAlpha(r.depth);
    if (alpha <= 0) continue;
    const open = eyeOpenScale(Math.min(lid, r.spec.open));
    out.push({
      a: r.a,
      b: r.b * open,
      c: r.c,
      d: r.d * open,
      tx: centerX + r.x + offsetX * scale,
      ty: centerY + r.y + offsetY * scale,
      w: r.spec.w * scale,
      h: r.spec.h * scale,
      alpha,
    });
  }
  return out;
}

function staticSleepZs(size: number, scale: number): BloubZ[] {
  const half = size / 2;
  return [
    { x: half + 0.56 * scale, y: half - 0.72 * scale, size: 0.15 * scale, opacity: 0.92 },
    { x: half + 0.76 * scale, y: half - 0.92 * scale, size: 0.21 * scale, opacity: 0.78 },
  ];
}

function animatedSleepZs(t: number, size: number, scale: number): BloubZ[] {
  const half = size / 2;
  const out: BloubZ[] = [];
  for (let i = 0; i < 3; i++) {
    const u = ((((t / 3) - i / 3) % 1) + 1) % 1;
    const opacity = clamp(u / 0.15) * clamp((1 - u) / 0.45);
    if (opacity < 0.01) continue;
    out.push({
      x: half + (lerp(0.46, 0.82, u) + Math.sin(u * TAU) * 0.03) * scale,
      y: half + lerp(-0.52, -0.92, u) * scale,
      size: lerp(0.14, 0.24, u) * scale,
      opacity,
    });
  }
  return out;
}

/** Pure static frame for icons, reduced motion, and cross-platform vector parity tests. */
export function sampleStaticBloub(
  shape: BloubShapeId,
  color: string,
  expression: BloubExpressionId,
  size: number,
  scaleRatio: number = BLOUB_SCALE_RATIO,
): BloubFrame {
  const radii = BLOUB_RADII[shape] ?? BLOUB_RADII[DEFAULT_BLOUB_SHAPE];
  const face = BLOUB_FACES[expression] ?? BLOUB_FACES[DEFAULT_BLOUB_EXPRESSION];
  const [ox, oy] = eyeFitOffset(shape, expression);
  const scale = size * scaleRatio;
  const half = size / 2;
  const { disc, eye } = bloubColors(color);
  const sleepy = expression === "sleepy";
  return {
    radii,
    scale,
    color,
    discColor: disc,
    eyeColor: eye,
    cx: 0,
    cy: 0,
    sx: 1,
    sy: 1,
    sleepy,
    eyes: projectEyes(face, radii, scale, half, half, ox, oy, 1),
    notif: null,
    zs: sleepy ? staticSleepZs(size, scale) : [],
  };
}

const SHAPE_MORPH = 0.42;
const COLOR_MORPH = 0.28;
const REACTION_MORPH = 0.34;
const BLINK_IN_DUR = 0.2;
const NOTIF_ANGLE = (-42 * Math.PI) / 180;
const NOTIF_POP_DUR = 0.45;
const NOTIF_RADIUS = 0.15;
const NOTIF_NOTCH = 0.054;
const NOTIF_ANCHOR = 1.003;

function notifPop(elapsed: number): number {
  const u = clamp(elapsed / NOTIF_POP_DUR);
  return u < 1 ? 1 + 0.14 * Math.sin(u * Math.PI) * (1 - u * 0.35) : 1;
}

/**
 * Stateful morphing Bloub engine with a clock-free `sample(t, size)` API.
 * Smoothly blends shape, expression, colour, and temporary notification/tap
 * reactions (`wink`, `notify`, `wide`) over natural idle blink & gaze drift.
 */
export class BloubEngine {
  private shapeFrom: readonly number[];
  private shapeTo: BloubShapeId;
  private shapeAt = -1e9;
  private shapeFitFrom: BloubShapeId;

  private exprFrom: BloubFaceSpec;
  private exprTo: BloubExpressionId;
  private exprAt = -1e9;
  private exprFitFrom: BloubExpressionId;

  private colorFrom: string;
  private colorTo: string;
  private colorAt = -1e9;

  private reaction: BloubReaction = "idle";
  private reactionStart = -1e9;
  private reactionHold = 0;
  private blinkAt = -1e9;

  constructor(
    shape: BloubShapeId = DEFAULT_BLOUB_SHAPE,
    color: string = DEFAULT_BLOUB_COLOR,
    expression: BloubExpressionId = DEFAULT_BLOUB_EXPRESSION,
  ) {
    this.shapeTo = shape;
    this.shapeFitFrom = shape;
    this.shapeFrom = BLOUB_RADII[shape];
    this.exprTo = expression;
    this.exprFitFrom = expression;
    this.exprFrom = BLOUB_FACES[expression];
    this.colorFrom = color;
    this.colorTo = color;
  }

  setShape(shape: BloubShapeId, t: number): void {
    if (shape === this.shapeTo) return;
    this.shapeFrom = this.radiiAt(t);
    this.shapeFitFrom = this.shapeTo;
    this.shapeTo = shape;
    this.shapeAt = t;
  }

  setExpression(expression: BloubExpressionId, t: number): void {
    if (expression === this.exprTo) return;
    this.exprFrom = this.baseFaceAt(t);
    this.exprFitFrom = this.exprTo;
    this.exprTo = expression;
    this.exprAt = t;
  }

  setColor(color: string, t: number): void {
    if (color.toLowerCase() === this.colorTo.toLowerCase()) return;
    this.colorFrom = this.colorAtTime(t);
    this.colorTo = color;
    this.colorAt = t;
  }

  /** Plays a temporary reaction (`wink`, `notify`, `wide`) then smoothly returns to the resting expression. */
  trigger(reaction: BloubReaction, t: number, holdSeconds?: number): void {
    if (reaction === "idle") {
      this.reaction = "idle";
      this.reactionHold = 0;
      return;
    }
    this.reaction = reaction;
    this.reactionStart = t;
    this.reactionHold = holdSeconds ?? (reaction === "notify" ? 1.85 : reaction === "wide" ? 1.05 : 0.9);
    if (t - this.blinkAt >= BLINK_IN_DUR) this.blinkAt = t;
  }

  /** True once all active morphs and temporary reactions have settled (no JS frames needed). */
  isSettled(t: number): boolean {
    if (t - this.shapeAt < SHAPE_MORPH) return false;
    if (t - this.exprAt < SHAPE_MORPH) return false;
    if (t - this.colorAt < COLOR_MORPH) return false;
    if (t - this.blinkAt < BLINK_IN_DUR) return false;
    if (this.reaction !== "idle" && t - this.reactionStart < this.reactionHold + REACTION_MORPH) return false;
    return true;
  }

  private radiiAt(t: number): number[] {
    const target = BLOUB_RADII[this.shapeTo];
    const u = clamp((t - this.shapeAt) / SHAPE_MORPH);
    if (u >= 1) return target.slice();
    const k = easeOutQuint(u);
    const out = new Array<number>(SAMPLES);
    for (let i = 0; i < SAMPLES; i++) out[i] = lerp(this.shapeFrom[i] ?? 1, target[i] ?? 1, k);
    return out;
  }

  private baseFaceAt(t: number): BloubFaceSpec {
    const target = BLOUB_FACES[this.exprTo];
    const u = clamp((t - this.exprAt) / SHAPE_MORPH);
    if (u >= 1) return target;
    return blendFace(this.exprFrom, target, easeOutQuint(u));
  }

  private colorAtTime(t: number): string {
    const u = clamp((t - this.colorAt) / COLOR_MORPH);
    if (u >= 1) return this.colorTo;
    return mixHex(this.colorFrom, this.colorTo, easeOutQuint(u));
  }

  private offsetForFace(faceKey: string, t: number): [number, number] {
    const to = eyeFitOffset(this.shapeTo, faceKey);
    const su = clamp((t - this.shapeAt) / SHAPE_MORPH);
    if (su >= 1) return [to[0], to[1]];
    const from = eyeFitOffset(this.shapeFitFrom, faceKey);
    const k = easeOutQuint(su);
    return [lerp(from[0], to[0], k), lerp(from[1], to[1], k)];
  }

  private baseOffsetAt(t: number): [number, number] {
    const to = this.offsetForFace(this.exprTo, t);
    const eu = clamp((t - this.exprAt) / SHAPE_MORPH);
    if (eu >= 1) return to;
    const from = this.offsetForFace(this.exprFitFrom, t);
    const k = easeOutQuint(eu);
    return [lerp(from[0], to[0], k), lerp(from[1], to[1], k)];
  }

  sample(t: number, size: number, live = true, scaleRatio: number = BLOUB_SCALE_RATIO): BloubFrame {
    const radii = this.radiiAt(t);
    const color = this.colorAtTime(t);
    const { disc, eye } = bloubColors(color);
    let face = this.baseFaceAt(t);
    let [ox, oy] = this.baseOffsetAt(t);

    // Reaction blend: ramps in, holds, then ramps cleanly back to base expression.
    let notif: BloubNotifDot | null = null;
    const scale = size * scaleRatio;
    const half = size / 2;

    let reactionActive = false;
    if (this.reaction !== "idle") {
      const elapsed = t - this.reactionStart;
      const exitStart = this.reactionHold;
      const exitEnd = exitStart + REACTION_MORPH;
      if (elapsed >= 0 && elapsed < exitEnd) {
        reactionActive = true;
        const w =
          elapsed < REACTION_MORPH
            ? easeOutQuint(clamp(elapsed / REACTION_MORPH))
            : elapsed <= exitStart
              ? 1
              : 1 - easeOutQuint(clamp((elapsed - exitStart) / REACTION_MORPH));
        const rFace = BLOUB_REACTIONS[this.reaction];
        face = blendFace(face, rFace, w);
        const rOff = this.offsetForFace(this.reaction, t);
        ox = lerp(ox, rOff[0], w);
        oy = lerp(oy, rOff[1], w);

        if (this.reaction === "notify" && w > 0.01) {
          const pop = NOTIF_RADIUS * notifPop(elapsed) * w;
          const rad = radiusAtAngle(radii, NOTIF_ANGLE);
          const nx = Math.cos(NOTIF_ANGLE) * NOTIF_ANCHOR * rad;
          const ny = Math.sin(NOTIF_ANGLE) * NOTIF_ANCHOR * rad;
          notif = {
            x: half + nx * scale,
            y: half + ny * scale,
            r: pop * scale,
            notch: (pop + NOTIF_NOTCH * w) * scale,
          };
        }
      }
    }

    // Liveliness: sleepy bots wander softly and skip jarring blinks; other moods blink & glance naturally.
    const sleepy = this.exprTo === "sleepy" && !reactionActive;
    const wander = live ? (sleepy ? 0.25 : 0.85) : 0;
    const dYaw = (loopNoise(t, 11.3, 0.4) * 5.5 + loopNoise(t, 3.7, 2.1) * 1.6) * wander;
    const dPitch = (loopNoise(t, 9.1, 1.3) * 4.2 + loopNoise(t, 4.3, 0.7) * 1.3) * wander;
    const dRoll = loopNoise(t, 13.7, 3.2) * 2.2 * wander;
    const driftX = live ? loopNoise(t, 7.9, 1.9) * 0.007 : 0;
    const driftY = live ? loopNoise(t, 5.3, 0.3) * 0.008 : 0;
    const breath = live ? 1 + Math.sin((t / 3.4) * TAU) * 0.008 : 1;

    const blinkIn = clamp((t - this.blinkAt) / BLINK_IN_DUR);
    const lidIn = blinkIn < 1 ? Math.abs(blinkIn * 2 - 1) : 1;
    const lidIdle = live && !sleepy ? blinkLid(t) : 1;
    const lid = Math.min(lidIdle, lidIn);

    const liveFace: BloubFaceSpec = {
      yaw: face.yaw + dYaw,
      pitch: face.pitch + dPitch,
      roll: face.roll + dRoll,
      split: face.split,
      eyes: face.eyes,
    };

    const cx = driftX;
    const cy = driftY;
    if (notif) {
      notif = { ...notif, x: notif.x + cx * scale, y: notif.y + cy * scale };
    }

    return {
      radii,
      scale,
      color,
      discColor: disc,
      eyeColor: eye,
      cx,
      cy,
      sx: 1,
      sy: breath,
      sleepy,
      eyes: projectEyes(liveFace, radii, scale, half, half, ox + cx, oy + cy, lid),
      notif,
      zs: sleepy ? (live ? animatedSleepZs(t, size, scale) : staticSleepZs(size, scale)) : [],
    };
  }
}

/** Traces the 64-point Catmull-Rom closed silhouette path onto `cx`. */
export function traceBloubBody(
  cx: CanvasRenderingContext2D,
  radii: readonly number[],
  centerX: number,
  centerY: number,
  scaleX: number,
  scaleY: number,
): void {
  const n = radii.length;
  const xs = new Array<number>(n);
  const ys = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const r = radii[i] ?? 1;
    xs[i] = centerX + r * COS_A[i] * scaleX;
    ys[i] = centerY + r * SIN_A[i] * scaleY;
  }
  cx.beginPath();
  cx.moveTo(xs[0], ys[0]);
  const t = 1 / 6;
  for (let i = 0; i < n; i++) {
    const p0 = (i - 1 + n) % n;
    const p1 = i;
    const p2 = (i + 1) % n;
    const p3 = (i + 2) % n;
    cx.bezierCurveTo(
      xs[p1] + (xs[p2] - xs[p0]) * t,
      ys[p1] + (ys[p2] - ys[p0]) * t,
      xs[p2] - (xs[p3] - xs[p1]) * t,
      ys[p2] - (ys[p3] - ys[p1]) * t,
      xs[p2],
      ys[p2],
    );
  }
  cx.closePath();
}

/** Draws a complete Bloub circular badge avatar onto a Canvas 2D context. */
export function drawBloubFrame(
  cx: CanvasRenderingContext2D,
  size: number,
  frame: BloubFrame,
  options?: { hairline?: string; bare?: boolean; idle?: BloubNativeIdle },
): void {
  const r = size / 2;
  if (!options?.bare) {
    cx.fillStyle = frame.discColor;
    cx.beginPath();
    cx.arc(r, r, r, 0, TAU);
    cx.fill();
    if (options?.hairline) {
      cx.strokeStyle = options.hairline;
      cx.lineWidth = 1;
      cx.beginPath();
      cx.arc(r, r, r - 0.5, 0, TAU);
      cx.stroke();
    }
  }

  const scale = frame.scale;
  const bx = r + frame.cx * scale;
  const by = r + frame.cy * scale;
  const idle = options?.idle;

  cx.save();
  if (idle) {
    cx.translate(bx, by);
    cx.scale(1, idle.breathY);
    cx.translate(-bx, -by);
  }
  traceBloubBody(cx, frame.radii, bx, by, scale * frame.sx, scale * frame.sy);
  cx.fillStyle = frame.color;
  cx.fill();

  // Clip eyes inside the silhouette so near-edge gazes slice cleanly just like Bloub's SVG mask.
  cx.save();
  traceBloubBody(cx, frame.radii, bx, by, scale * frame.sx, scale * frame.sy);
  cx.clip();
  if (idle) cx.translate(idle.driftX, idle.driftY);
  cx.fillStyle = frame.eyeColor;
  for (const e of frame.eyes) {
    if (e.alpha <= 0.01) continue;
    cx.save();
    cx.globalAlpha = e.alpha;
    cx.transform(e.a, e.b, e.c, e.d, e.tx, e.ty);
    if (idle && !frame.sleepy) cx.scale(1, idle.blinkY);
    const hw = Math.max(e.w, 0.01) / 2;
    const hh = Math.max(e.h, 0.01) / 2;
    const rad = Math.min(hw, hh);
    cx.beginPath();
    cx.roundRect(-hw, -hh, hw * 2, hh * 2, rad);
    cx.fill();
    cx.restore();
  }
  cx.restore();
  cx.restore();

  if (!options?.bare) {
    const [r0, g0, b0] = parseHex(frame.color);
    const lum = (0.299 * r0 + 0.587 * g0 + 0.114 * b0) / 255;
    drawSleepZs(cx, frame, lum, idle);
  }

  if (frame.notif) {
    cx.fillStyle = frame.discColor;
    cx.beginPath();
    cx.arc(frame.notif.x, frame.notif.y, frame.notif.notch, 0, TAU);
    cx.fill();
    cx.fillStyle = "#2496e8";
    cx.beginPath();
    cx.arc(frame.notif.x, frame.notif.y, frame.notif.r, 0, TAU);
    cx.fill();
  }
}

function drawSleepZs(
  cx: CanvasRenderingContext2D,
  frame: BloubFrame,
  lum: number,
  idle?: BloubNativeIdle,
): void {
  if (frame.sleepy && idle?.zs && idle.zs.length > 0) {
    const zColor = lum > 0.82 ? "#ffffff" : frame.color;
    const baseSize = 0.2 * frame.scale;
    const zr = baseSize / 2;
    const lw = Math.max(1.3, baseSize * 0.24);
    cx.lineCap = "round";
    cx.lineJoin = "round";
    for (const z of idle.zs) {
      cx.save();
      cx.globalAlpha = z.opacity;
      cx.translate(z.x, z.y);
      cx.scale(z.scale, z.scale);
      cx.beginPath();
      cx.moveTo(-zr, -zr);
      cx.lineTo(zr, -zr);
      cx.lineTo(-zr, zr);
      cx.lineTo(zr, zr);
      cx.strokeStyle = frame.discColor;
      cx.lineWidth = lw * 1.85;
      cx.stroke();
      cx.strokeStyle = zColor;
      cx.lineWidth = lw;
      cx.stroke();
      cx.restore();
    }
  } else if (frame.zs.length > 0) {
    const zColor = lum > 0.82 ? "#ffffff" : frame.color;
    cx.lineCap = "round";
    cx.lineJoin = "round";
    for (const z of frame.zs) {
      const r = z.size / 2;
      const lw = Math.max(1.3, z.size * 0.24);
      cx.save();
      cx.globalAlpha = z.opacity;
      cx.beginPath();
      cx.moveTo(z.x - r, z.y - r);
      cx.lineTo(z.x + r, z.y - r);
      cx.lineTo(z.x - r, z.y + r);
      cx.lineTo(z.x + r, z.y + r);
      cx.strokeStyle = frame.discColor;
      cx.lineWidth = lw * 1.85;
      cx.stroke();
      cx.strokeStyle = zColor;
      cx.lineWidth = lw;
      cx.stroke();
      cx.restore();
    }
  }
}

/**
 * Draws the 3D stitched-felt eyes, cozy closed sleepy stitches + floating Zs,
 * and glossy notification dot over a Plush body texture.
 */
export function drawPlushOverlay(
  cx: CanvasRenderingContext2D,
  size: number,
  frame: BloubFrame,
  options?: { hairline?: string; idle?: BloubNativeIdle },
): void {
  const [r, g, b] = parseHex(frame.color);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const idle = options?.idle;

  const half = size / 2;
  cx.save();
  // Clip plush eyes cleanly inside the body silhouette (with slight inset allowance for 3D felt depth).
  traceBloubBody(cx, frame.radii, half + frame.cx * frame.scale, half + frame.cy * frame.scale, frame.scale * 1.02, frame.scale * 1.02);
  cx.clip();
  if (idle) cx.translate(idle.driftX, idle.driftY);
  if (frame.sleepy) {
    // Cozy curved stitched closed eyes (◡) on the plush fur.
    const stitchColor = lum < 0.24 ? "#f4f0e8" : "#1c1a1d";
    for (const e of frame.eyes) {
      if (e.alpha <= 0.01) continue;
      cx.save();
      cx.globalAlpha = e.alpha;
      cx.transform(e.a, e.b, e.c, e.d, e.tx, e.ty);
      const hw = Math.max(e.w, 0.01) * 0.72;
      cx.strokeStyle = stitchColor;
      cx.lineWidth = Math.max(1.3, e.w * 0.24);
      cx.lineCap = "round";
      cx.beginPath();
      cx.moveTo(-hw, 0);
      cx.quadraticCurveTo(0, hw * 1.15, hw, 0);
      cx.stroke();
      cx.restore();
    }
  } else {
    // Tactile 3D cream-felt pill eyes with soft cast shadow onto the wool.
    const shadowOffY = Math.max(0.8, size * 0.016);
    for (const e of frame.eyes) {
      if (e.alpha <= 0.01) continue;
      const hw = Math.max(e.w, 0.01) / 2;
      const hh = Math.max(e.h, 0.01) / 2;
      const rad = Math.min(hw, hh);

      // Soft cast shadow onto fur
      cx.save();
      cx.globalAlpha = e.alpha * 0.16;
      cx.transform(e.a, e.b, e.c, e.d, e.tx, e.ty + shadowOffY * 1.15);
      if (idle) cx.scale(1, idle.blinkY);
      cx.fillStyle = "#120c1c";
      cx.beginPath();
      cx.roundRect(-hw * 1.12, -hh * 1.08, hw * 2.24, hh * 2.16, rad * 1.12);
      cx.fill();
      cx.restore();

      cx.save();
      cx.globalAlpha = e.alpha * 0.2;
      cx.transform(e.a, e.b, e.c, e.d, e.tx, e.ty + shadowOffY * 0.6);
      if (idle) cx.scale(1, idle.blinkY);
      cx.fillStyle = "#120c1c";
      cx.beginPath();
      cx.roundRect(-hw * 1.03, -hh * 1.02, hw * 2.06, hh * 2.04, rad * 1.03);
      cx.fill();
      cx.restore();

      // Warm ivory 3D felt capsule
      cx.save();
      cx.globalAlpha = e.alpha;
      cx.transform(e.a, e.b, e.c, e.d, e.tx, e.ty);
      if (idle) cx.scale(1, idle.blinkY);
      const grad = cx.createLinearGradient(-hw, -hh, hw, hh);
      if (lum > 0.82) {
        grad.addColorStop(0, "#3a3840");
        grad.addColorStop(1, "#18171c");
      } else {
        grad.addColorStop(0, "#ffffff");
        grad.addColorStop(0.55, "#faf7f0");
        grad.addColorStop(1, "#e2dbd0");
      }
      cx.fillStyle = grad;
      cx.beginPath();
      cx.roundRect(-hw, -hh, hw * 2, hh * 2, rad);
      cx.fill();
      cx.restore();
    }
  }
  cx.restore();

  // Floating Zs when sleeping (muted / snoozed / passive).
  drawSleepZs(cx, frame, lum, idle);

  if (frame.notif) {
    cx.save();
    cx.fillStyle = "rgba(18, 12, 28, 0.22)";
    cx.beginPath();
    cx.arc(frame.notif.x, frame.notif.y + Math.max(0.8, size * 0.014), frame.notif.r * 1.05, 0, TAU);
    cx.fill();
    const gDot = cx.createLinearGradient(
      frame.notif.x - frame.notif.r,
      frame.notif.y - frame.notif.r,
      frame.notif.x + frame.notif.r,
      frame.notif.y + frame.notif.r,
    );
    gDot.addColorStop(0, "#5cb8ff");
    gDot.addColorStop(1, "#1b78d0");
    cx.fillStyle = gDot;
    cx.beginPath();
    cx.arc(frame.notif.x, frame.notif.y, frame.notif.r, 0, TAU);
    cx.fill();
    cx.restore();
  }

  if (options?.hairline) {
    const hr = size / 2;
    cx.strokeStyle = options.hairline;
    cx.lineWidth = 1;
    cx.beginPath();
    cx.arc(hr, hr, hr - 0.5, 0, TAU);
    cx.stroke();
  }
}
