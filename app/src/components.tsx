import type { AnimatedNode, CompositeAnimation, JSX } from "nsh";
import { Animated, Canvas, cleanup, createAnimatedValue, effect, Image, keyboardFrame, lifecycle, Path2D, reduceMotion, safeArea, Scroll, ShaderEffect, shadersAvailable, signal, Text, View } from "nsh";
import {
  BLOUB_SCALE_RATIO,
  bloubColors,
  BloubEngine,
  DEFAULT_BLOUB_EXPRESSION,
  DEFAULT_BLOUB_SHAPE,
  drawBloubFrame,
  drawPlushOverlay,
  isBloubExpression,
  isBloubPlushShape,
  isBloubShape,
  PLUSH_TINT_WGSL,
  sampleStaticBloub,
  type BloubExpressionId,
  type BloubNativeIdle,
  type BloubReaction,
  type BloubShapeId,
  type BloubStyle,
} from "./bloub";
import { PLUSH_ASSETS } from "./plushAssets";
import { api } from "./host";
import { badgeText } from "./format";
import { tr } from "./i18n";
import { palette, type Palette } from "./theme";

/** Preset icons, drawn on a 24-unit grid. The names match HonkKit's Avatar.symbols. */
export const ICONS: Record<string, string> = {
  bell: "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9 M10.3 21a1.9 1.9 0 0 0 3.4 0",
  alert: "M12 3l9.5 17h-19z M12 10v4 M12 17.5v.01",
  check: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17z M8 12.5l2.7 2.7L16 9.8",
  wallet: "M5.5 6h13a2.5 2.5 0 0 1 2.5 2.5v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5v-8A2.5 2.5 0 0 1 5.5 6z M3 10h18 M16 14.5h2",
  server: "M5.5 4h13a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M5.5 13h13a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2z M7 7.5h.01 M7 16.5h.01",
  chart: "M4 18l5-6 4 3 7-8 M15 7h5v5",
  box: "M3.5 7.5L12 3l8.5 4.5v9L12 21l-8.5-4.5z M3.5 7.5L12 12l8.5-4.5 M12 12v9",
  cloud: "M7 18h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6 9.5 4.25 4.25 0 0 0 7 18z",
  code: "M9 7l-5 5 5 5 M15 7l5 5-5 5",
};

/** Interface icons on the same 24-unit grid, stroked with no disc. */
export const UI_ICONS: Record<string, string> = {
  back: "M15 18l-6-6 6-6",
  chevron: "M9 18l6-6-6-6",
  down: "M6 9l6 6 6-6",
  bell: "M10.27 21a2 2 0 0 0 3.46 0 M3.26 15.33A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.67C19.41 13.96 18 12.5 18 8A6 6 0 0 0 6 8c0 4.5-1.41 5.96-2.74 7.33",
  bellOff: "M10.27 21a2 2 0 0 0 3.46 0 M17 17H4a1 1 0 0 1-.74-1.67C4.59 13.96 6 12.5 6 8a6 6 0 0 1 .26-1.74 M8.67 3.01A6 6 0 0 1 18 8c0 2.69.77 4.65 1.71 6.05 M2 2l20 20",
  check: "M20 6L9 17l-5-5",
  copy: "M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z M4 16a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2",
  trash: "M3 6h18 M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2 M10 11v6 M14 11v6",
  plus: "M12 5v14 M5 12h14",
  key: "M2.59 17.41A2 2 0 0 0 2 18.83V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.17a2 2 0 0 0 1.41-.59l.82-.81a6.5 6.5 0 1 0-4-4z M16.5 7a.5.5 0 1 0 0 1a.5.5 0 1 0 0-1z",
  bubble: "M12 3.5c-5 0-9 3.4-9 7.6 0 2.3 1.2 4.4 3.1 5.8L5.5 20.5l4.1-2.1c.8.2 1.6.3 2.4.3 5 0 9-3.4 9-7.6S17 3.5 12 3.5z",
  gear: "M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6z M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  search: "M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14z M20 20l-4-4",
  star: "M12 3l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.8 6.2 20.9l1.1-6.5-4.7-4.6 6.5-.9z",
  moon: "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z",
};

/** A bare icon from `UI_ICONS` (or `ICONS`), stroked or filled on a 24-unit grid. */
export function Icon(props: { name: string; color: string; size: number; weight?: number; fill?: boolean }) {
  return (
    <Canvas
      style={{ width: props.size, height: props.size }}
      draw={(cx, size) => {
        const scale = size.width / 24;
        cx.save();
        cx.scale(scale, scale);
        const path = new Path2D(UI_ICONS[props.name] ?? ICONS[props.name] ?? "");
        if (props.fill) {
          cx.fillStyle = props.color;
          cx.fill(path);
        } else {
          cx.strokeStyle = props.color;
          cx.lineWidth = props.weight ?? 2;
          cx.lineCap = "round";
          cx.lineJoin = "round";
          cx.stroke(path);
        }
        cx.restore();
      }}
    />
  );
}

/** The shadow under floating glass controls. */
export const FLOAT_SHADOW = "0 4px 16px rgba(0,0,0,0.08), 0 1px 2px rgba(0,0,0,0.05)";
const ELEVATED_SHADOW = "0 8px 28px rgba(0,0,0,0.12), 0 2px 6px rgba(0,0,0,0.06)";

/** The size of the floating bar's controls (back button, title pill, avatar). */
export const BAR_H = 44;

/**
 * A floating glass control's surface: Liquid Glass on iOS 26 and later, a
 * translucent blur before that. `elevated` adds deeper lift for bottom bars
 * while preserving the specular top rim.
 */
export function glass(p: Palette, elevated = false) {
  return {
    backgroundColor: p.glass, backdropFilter: "blur(16px) saturate(1.6)", glassEffect: "regular" as const,
    // A bright rim on top, as light catches the edge of glass.
    boxShadow: `inset 0 1px 0 ${p.glassRim}, ${elevated ? ELEVATED_SHADOW : FLOAT_SHADOW}`, borderWidth: 0.5, borderColor: p.hairline,
  };
}

/** Progressive blur: each layer blurs more and covers a band nearer the edge. */
// Three layers: each is a backdrop blur redone every frame while content
// scrolls under it, so more of them cost smoothness for little gain.
const BLUR_STEPS = [1, 4, 12];

/**
 * A progressive blur along the top or bottom edge, as iOS draws under its
 * bars: stacked layers, each blurring more and masked to a band nearer the
 * edge, so the blur grows smoothly instead of a blurred copy fading in over a
 * sharp one. `tint` (the page's background) washes in lightly towards the
 * edge so the floating controls stay readable over busy content.
 */
export function EdgeBlur(props: { edge: "top" | "bottom"; height: number; tint?: string }) {
  // Gradients run from the inner side (0%) to the edge (100%).
  const dir = props.edge === "top" ? "to top" : "to bottom";
  const n = BLUR_STEPS.length;
  const band = (i: number) => {
    const at = (k: number) => `${Math.max(0, Math.min(100, (k * 100) / (n + 1))).toFixed(1)}%`;
    return `linear-gradient(${dir}, transparent ${at(i)}, #000 ${at(i + 1)}, #000 ${at(i + 2)}, transparent ${at(i + 3)})`;
  };
  return (
    <View
      style={{
        position: "absolute", left: 0, right: 0, height: props.height, pointerEvents: "none",
        ...(props.edge === "top" ? { top: 0 } : { bottom: 0 }),
      }}
    >
      {BLUR_STEPS.map((r, i) => (
        <View
          style={{
            position: "absolute", left: 0, right: 0, top: 0, bottom: 0,
            backdropFilter: `blur(${r}px)`,
            // The last layer runs all the way to the edge.
            maskImage: i === n - 1 ? `linear-gradient(${dir}, transparent ${((i * 100) / (n + 1)).toFixed(1)}%, #000 ${(((i + 1) * 100) / (n + 1)).toFixed(1)}%)` : band(i),
          }}
        />
      ))}
      <If when={props.tint}>
        <View
          style={{
            position: "absolute", left: 0, right: 0, top: 0, bottom: 0,
            backgroundImage: `linear-gradient(${dir}, transparent, ${props.tint})`,
            opacity: 0.55,
          }}
        />
      </If>
    </View>
  );
}

/**
 * The floating navigation of a page: a round glass back button (or custom left
 * control), a compact centered glass title pill hugging its text, and an
 * optional right avatar or text action, over a progressive blurred top edge.
 */
export interface BarAction { label: string; onPress: () => void; testID?: string }

export function TopBar(props: {
  /** The page's background, washed in lightly behind the bar. */
  tint?: string;
  p: Palette; title?: string; subtitle?: string; onBack?: () => void; left?: JSX.Element; right?: JSX.Element; action?: BarAction; testID?: string;
}) {
  const barHeight = () => safeArea().top + BAR_H + 28;
  // Keep left and right slot widths symmetric when a wide pill sits on one side, so the title pill stays centered.
  const sideWidth = () => ((props.action || props.left) && props.title ? 74 : BAR_H);
  return (
    <View style={{ position: "absolute", left: 0, right: 0, top: 0, height: barHeight(), pointerEvents: "box-none" }}>
      <EdgeBlur edge="top" height={barHeight()} tint={props.tint} />
      <View
        testID={props.testID}
        style={{ position: "absolute", left: 16, right: 16, top: safeArea().top + 4, height: BAR_H, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}
      >
        <View style={{ minWidth: sideWidth(), alignItems: "flex-start" }}>
          <If when={props.onBack} else={props.left}>
            <View
              testID="back"
              role="button"
              accessibilityLabel={tr("返回")}
              onPress={() => props.onBack?.()}
              activeStyle={{ opacity: 0.75, scale: 0.93 }}
              style={{ width: BAR_H, height: BAR_H, borderRadius: BAR_H / 2, alignItems: "center", justifyContent: "center", ...glass(props.p) }}
            >
              <Icon name="back" color={props.p.text} size={22} weight={2.1} />
            </View>
          </If>
        </View>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <If when={props.title}>
            <View
              style={{
                maxWidth: "100%", height: BAR_H, borderRadius: BAR_H / 2,
                paddingLeft: 18, paddingRight: 18, alignItems: "center", justifyContent: "center",
                ...glass(props.p),
              }}
            >
              <Text
                style={{
                  fontSize: props.subtitle ? 15 : 16, lineHeight: props.subtitle ? 19 : 20,
                  fontWeight: "600", color: props.p.text, numberOfLines: 1,
                }}
              >
                {props.title}
              </Text>
              <If when={props.subtitle}>
                <Text style={{ fontSize: 11.5, lineHeight: 14, color: props.p.hint, numberOfLines: 1 }}>{props.subtitle}</Text>
              </If>
            </View>
          </If>
        </View>
        <View style={{ minWidth: sideWidth(), alignItems: "flex-end" }}>
          <If
            when={props.action}
            else={
              <If when={props.right}>
                <View style={{ width: BAR_H, height: BAR_H, borderRadius: BAR_H / 2, alignItems: "center", justifyContent: "center", boxShadow: FLOAT_SHADOW }}>
                  {props.right}
                </View>
              </If>
            }
          >
            {(a) => (
              <View
                testID={a().testID}
                role="button"
                onPress={() => a().onPress()}
                activeStyle={{ opacity: 0.75, scale: 0.95 }}
                style={{ height: BAR_H, minWidth: BAR_H, paddingLeft: 16, paddingRight: 16, borderRadius: BAR_H / 2, alignItems: "center", justifyContent: "center", ...glass(props.p) }}
              >
                <Text style={{ fontSize: 15, fontWeight: "600", color: props.p.text }}>{a().label}</Text>
              </View>
            )}
          </If>
        </View>
      </View>
    </View>
  );
}

/** Avatar colours; the first is the default for a new bot. */
export const COLORS = ["#0a6ed1", "#2f6f3e", "#c2410c", "#6741d9", "#c2255c", "#5c6770", "#1c1c1e"];

export interface ParsedAvatar {
  /** `local`: an image the user picked, kept on this phone only (`local:<file>`). */
  kind: "preset" | "bloub" | "image" | "local";
  icon: string;
  color: string;
  url: string;
  shape: BloubShapeId;
  expression: BloubExpressionId;
  style: BloubStyle;
}

/**
 * Reads `preset:<icon>:<#rrggbb>`, `bloub:<shape>:<#rrggbb>:<expression>[:flat|plush]`,
 * an https URL or `local:<file>`; anything else is the default bell.
 * A preset whose icon the app no longer offers (the ship) keeps its colour with the bell.
 */
export function parseAvatar(s: string): ParsedAvatar {
  const base = {
    icon: "bell",
    color: "#0a6ed1",
    url: "",
    shape: DEFAULT_BLOUB_SHAPE,
    expression: DEFAULT_BLOUB_EXPRESSION,
    style: "flat" as BloubStyle,
  };
  if (s.startsWith("https://")) return { ...base, kind: "image", url: s };
  if (/^local:[A-Za-z0-9_-]+\.(jpg|png|webp|gif)$/.test(s)) return { ...base, kind: "local" };
  const parts = s.split(":");
  if (parts.length === 3 && parts[0] === "preset" && /^#[0-9a-fA-F]{6}$/.test(parts[2] ?? "")) {
    return { ...base, kind: "preset", icon: ICONS[parts[1]] ? parts[1] : "bell", color: parts[2] };
  }
  if ((parts.length === 4 || parts.length === 5) && parts[0] === "bloub" && /^#[0-9a-fA-F]{6}$/.test(parts[2] ?? "")) {
    const rawStyle = parts[4];
    if (rawStyle !== undefined && rawStyle !== "flat" && rawStyle !== "plush") return { ...base, kind: "preset" };
    return {
      ...base,
      kind: "bloub",
      shape: isBloubShape(parts[1]) ? parts[1] : DEFAULT_BLOUB_SHAPE,
      color: parts[2],
      expression: isBloubExpression(parts[3]) ? parts[3] : DEFAULT_BLOUB_EXPRESSION,
      style: rawStyle === "plush" ? "plush" : "flat",
    };
  }
  return { ...base, kind: "preset" };
}

export function presetAvatar(icon: string, color: string): string {
  return `preset:${icon}:${color}`;
}

export function bloubAvatar(
  shape: BloubShapeId,
  color: string,
  expression: BloubExpressionId,
  style: BloubStyle = "flat",
): string {
  return style === "plush" ? `bloub:${shape}:${color}:${expression}:plush` : `bloub:${shape}:${color}:${expression}`;
}

/** Local avatars' images as `data:` URLs, read from the host once each; `null`: the file is gone. */
const localImages = signal<Record<string, string | null>>({});
const loading = new Set<string>();

/** The image of a `local:` avatar, loading it the first time; `null` until then or when it is gone. */
export function localImage(avatar: string): string | null {
  const v = localImages()[avatar];
  if (v === undefined && !loading.has(avatar)) {
    loading.add(avatar);
    api.avatarImage(avatar).then(
      (url) => localImages.update((m) => ({ ...m, [avatar]: url })),
      // Not answered (the host not ready yet): ask again on the next render.
      () => loading.delete(avatar),
    );
  }
  return v ?? null;
}

/** Remembers the image of an avatar just saved, so it shows without asking the host. */
export function rememberLocalImage(avatar: string, url: string) {
  loading.add(avatar);
  localImages.update((m) => ({ ...m, [avatar]: url }));
}

/** Image sources that failed to load; their avatars fall back to the glyph. */
const broken = signal<Record<string, true>>({});

/** Clears failed remote avatar entries (e.g. on pull-to-refresh) so transient network errors can recover. */
export function clearBrokenAvatars() {
  if (Object.keys(broken()).length > 0) broken.set({});
}

/** An avatar image that falls back to `fallback` when it cannot be shown. */
export function AvatarImage(props: { src: string | null; size: number; fallback: JSX.Element; testID?: string }) {
  const ok = () => props.src && !broken()[props.src];
  return (
    <If when={ok()} else={props.fallback}>
      <Image
        testID={props.testID}
        src={props.src ?? ""}
        onError={() => props.src && broken.update((m) => ({ ...m, [props.src!]: true }))}
        style={{ width: props.size, height: props.size, borderRadius: props.size / 2 }}
      />
    </If>
  );
}

const IDLE_LOOP_MS = 5600;
const IDLE_T9 = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1];
const BLINK_IN = [0, 0.42, 0.436, 0.454, 0.85, 0.864, 0.88, 0.9, 0.914, 0.93, 1];
const BLINK_OUT = [1, 1, 0.08, 1, 1, 0.08, 1, 1, 0.08, 1, 1];
const BREATH_OUT = IDLE_T9.map((u) => 1 + Math.sin(u * Math.PI * 4) * 0.01);
const DRIFT_X_UNIT = IDLE_T9.map((u) => Math.sin(u * Math.PI * 2) * 0.7 + Math.sin(u * Math.PI * 4 + 1.1) * 0.3);
const DRIFT_Y_UNIT = IDLE_T9.map((u) => Math.cos(u * Math.PI * 2 + 0.5) * 0.65 + Math.sin(u * Math.PI * 4 + 2.0) * 0.35);

function buildNativeIdle(clock: AnimatedNode, size: number, phase: number, sleepy: boolean, scaleRatio: number): BloubNativeIdle {
  const shift = (((phase / (IDLE_LOOP_MS / 1000)) % 1) + 1) % 1;
  const t = shift > 1e-4 ? Animated.modulo(Animated.add(clock, shift), 1) : clock;
  const amp = size * (sleepy ? 0.006 : 0.018);
  const scale = size * scaleRatio;
  const half = size / 2;
  const zs = sleepy
    ? [0, 1, 2].map((i) => {
        const zu = Animated.modulo(Animated.add(t, i / 3), 1);
        return {
          x: zu.interpolate({
            inputRange: [0, 0.25, 0.5, 0.75, 1],
            outputRange: [half + 0.46 * scale, half + 0.58 * scale, half + 0.64 * scale, half + 0.74 * scale, half + 0.82 * scale],
          }),
          y: zu.interpolate({ inputRange: [0, 1], outputRange: [half - 0.52 * scale, half - 0.92 * scale] }),
          scale: zu.interpolate({ inputRange: [0, 1], outputRange: [0.65, 1.1] }),
          opacity: zu.interpolate({ inputRange: [0, 0.15, 0.55, 1], outputRange: [0, 0.9, 0.85, 0] }),
        };
      })
    : undefined;
  return {
    blinkY: t.interpolate({ inputRange: BLINK_IN, outputRange: BLINK_OUT }),
    driftX: t.interpolate({ inputRange: IDLE_T9, outputRange: DRIFT_X_UNIT.map((v) => v * amp) }),
    driftY: t.interpolate({ inputRange: IDLE_T9, outputRange: DRIFT_Y_UNIT.map((v) => v * amp * 0.8) }),
    breathY: t.interpolate({ inputRange: IDLE_T9, outputRange: BREATH_OUT }),
    zs,
  };
}

/** A procedural Flat or original Plush Bloub avatar on a soft circular tinted disc. */
export function Bloub(props: {
  shape: BloubShapeId;
  color: string;
  expression: BloubExpressionId;
  style?: BloubStyle;
  size: number;
  hairline?: string;
  bare?: boolean;
  animated?: boolean;
  phase?: number;
  reaction?: BloubReaction;
  reactionKey?: number;
  testID?: string;
}) {
  const engine = new BloubEngine(props.shape, props.color, props.expression);
  // Native-driven looping clock for 120 fps zero-JS idle liveliness (blink, drift, breath, sleepy Zs).
  const idleClock = createAnimatedValue(0);
  let idleLoop: CompositeAnimation | undefined;
  const stopIdle = () => {
    idleLoop?.stop();
    idleLoop = undefined;
  };
  effect(() => {
    const live = props.animated !== false && !reduceMotion() && lifecycle() === "active";
    if (!live) {
      stopIdle();
      return;
    }
    if (!idleLoop) {
      idleLoop = Animated.loop(Animated.timing(idleClock, { toValue: 1, duration: IDLE_LOOP_MS, easing: "linear" }));
      void idleLoop.start();
    }
  });

  // Finite RAF burst runs ONLY while a shape/expression morph or reaction (`wink`/`notify`/`wide`) is in flight.
  const morphTick = signal(0);
  let morphClock = 0;
  let morphRaf: number | undefined;
  let morphLastMs = 0;

  const stopMorph = () => {
    if (morphRaf !== undefined) {
      cancelAnimationFrame(morphRaf);
      morphRaf = undefined;
    }
    morphLastMs = 0;
  };

  const ensureMorphLoop = () => {
    if (morphRaf !== undefined || typeof requestAnimationFrame !== "function") return;
    if (props.animated === false || reduceMotion() || lifecycle() !== "active") return;
    if (engine.isSettled(morphClock)) return;
    morphLastMs = 0;
    const step = (now: number) => {
      morphRaf = undefined;
      if (props.animated === false || reduceMotion() || lifecycle() !== "active") {
        morphLastMs = 0;
        return;
      }
      if (morphLastMs === 0) {
        morphLastMs = now;
        morphClock += 1 / 60;
      } else {
        morphClock += Math.min(Math.max(0.008, (now - morphLastMs) / 1000), 0.1);
        morphLastMs = now;
      }
      morphTick.update((n) => n + 1);
      if (!engine.isSettled(morphClock)) {
        morphRaf = requestAnimationFrame(step);
      } else {
        morphLastMs = 0;
      }
    };
    morphRaf = requestAnimationFrame(step);
  };

  cleanup(() => {
    stopIdle();
    stopMorph();
  });

  let initialized = false;
  let lastReactionKey = props.reactionKey ?? 0;
  let lastReaction: BloubReaction = "idle";
  effect(() => {
    const shape = props.shape;
    const color = props.color;
    const expr = props.expression;
    const reaction = props.reaction ?? "idle";
    const rKey = props.reactionKey ?? 0;
    const live = props.animated !== false && !reduceMotion() && lifecycle() === "active";
    if (!live) {
      // Snap instantly when static or under reduced motion.
      morphClock += 10;
      engine.setShape(shape, morphClock);
      engine.setColor(color, morphClock);
      engine.setExpression(expr, morphClock);
      engine.trigger("idle", morphClock);
      morphClock += 10;
      stopMorph();
      morphTick.update((n) => n + 1);
    } else {
      engine.setShape(shape, morphClock);
      engine.setColor(color, morphClock);
      engine.setExpression(expr, morphClock);
      if (reaction !== "idle" && (!initialized || rKey !== lastReactionKey || reaction !== lastReaction)) {
        engine.trigger(reaction, morphClock);
      } else if (reaction === "idle" && lastReaction !== "idle") {
        engine.trigger("idle", morphClock);
      }
      morphTick.update((n) => n + 1);
      ensureMorphLoop();
    }
    initialized = true;
    lastReactionKey = rKey;
    lastReaction = reaction;
  });

  // Native spring squish on Plush shape swaps (avoids nesting ShaderTransition inside ShaderEffect,
  // which clears the offscreen capture on iOS Metal).
  const plushPop = createAnimatedValue(1);
  let lastPlushShape: BloubShapeId = props.shape;
  effect(() => {
    const shape = props.shape;
    const isPlush = props.style === "plush" && isBloubPlushShape(shape);
    const live = props.animated !== false && !reduceMotion() && lifecycle() === "active";
    if (isPlush && live && shape !== lastPlushShape) {
      plushPop.set(0.86);
      void plushPop.spring(1, { damping: 14, stiffness: 320 });
    }
    lastPlushShape = shape;
  });

  const usePlushShader = () => props.style === "plush" && isBloubPlushShape(props.shape) && shadersAvailable();
  const discColor = () => bloubColors(props.color).disc;
  const plushAsset = () => PLUSH_ASSETS[isBloubPlushShape(props.shape) ? props.shape : DEFAULT_BLOUB_SHAPE];

  // Memoize native idle AnimatedNodes so morph frames allocate zero new nodes.
  let cachedIdleKey = "";
  let cachedIdle: BloubNativeIdle | undefined;
  const getNativeIdle = (w: number, phase: number, sleepy: boolean, scaleRatio: number): BloubNativeIdle => {
    const key = `${w}|${phase}|${sleepy ? 1 : 0}|${scaleRatio}`;
    if (key !== cachedIdleKey || !cachedIdle) {
      cachedIdleKey = key;
      cachedIdle = buildNativeIdle(idleClock, w, phase, sleepy, scaleRatio);
    }
    return cachedIdle;
  };

  return (
    <If
      when={usePlushShader()}
      else={
        <Canvas
          testID={props.testID}
          style={{ width: props.size, height: props.size }}
          draw={(cx, size) => {
            const shape = props.shape;
            const color = props.color;
            const expr = props.expression;
            const scaleRatio = props.bare ? 0.42 : BLOUB_SCALE_RATIO;
            const live = props.animated !== false && !reduceMotion();
            morphTick();
            const frame = live
              ? engine.sample(morphClock, size.width, false, scaleRatio)
              : sampleStaticBloub(shape, color, expr, size.width, scaleRatio);
            const idle = live ? getNativeIdle(size.width, props.phase ?? 0, frame.sleepy, scaleRatio) : undefined;
            drawBloubFrame(cx, size.width, frame, { hairline: props.hairline, bare: props.bare, idle });
          }}
        />
      }
    >
      <View
        testID={props.testID}
        style={{
          width: props.size,
          height: props.size,
          borderRadius: props.bare ? 0 : props.size / 2,
          backgroundColor: props.bare ? "transparent" : discColor(),
          overflow: "hidden",
        }}
      >
        <View style={{ position: "absolute", left: 0, top: 0, width: props.size, height: props.size, scale: plushPop }}>
          <ShaderEffect
            source={PLUSH_TINT_WGSL}
            uniforms={{ tint: props.color }}
            paused
            style={{ position: "absolute", left: 0, top: 0, width: props.size, height: props.size }}
          >
            <Image src={plushAsset()} style={{ width: props.size, height: props.size }} />
          </ShaderEffect>
          <Canvas
            style={{ position: "absolute", left: 0, top: 0, width: props.size, height: props.size }}
            draw={(cx, size) => {
              const shape = props.shape;
              const color = props.color;
              const expr = props.expression;
              const live = props.animated !== false && !reduceMotion();
              morphTick();
              const frame = live
                ? engine.sample(morphClock, size.width, false, BLOUB_SCALE_RATIO)
                : sampleStaticBloub(shape, color, expr, size.width, BLOUB_SCALE_RATIO);
              const idle = live ? getNativeIdle(size.width, props.phase ?? 0, frame.sleepy, BLOUB_SCALE_RATIO) : undefined;
              drawPlushOverlay(cx, size.width, frame, { idle });
            }}
          />
        </View>
        <If when={!props.bare && !!props.hairline}>
          <View
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              width: props.size,
              height: props.size,
              borderRadius: props.size / 2,
              borderWidth: 1,
              borderColor: props.hairline ?? "transparent",
              pointerEvents: "none",
            }}
          />
        </If>
      </View>
    </If>
  );
}

export function Avatar(props: {
  avatar: string;
  size: number;
  iconScale?: number;
  /** Expression override for Bloub avatars (state linkage: muted → sleepy, urgent → surprised). */
  expression?: BloubExpressionId;
  /** Temporary reaction animation for Bloub avatars (`wink` / `notify` / `wide`). */
  reaction?: BloubReaction;
  reactionKey?: number;
  /** Whether Bloub avatars run their live idle/morph animation (default true). */
  animated?: boolean;
  /** Phase offset in seconds so sibling avatars blink independently. */
  phase?: number;
  testID?: string;
}) {
  const a = () => parseAvatar(props.avatar);
  const src = () => (a().kind === "local" ? localImage(props.avatar) : a().kind === "image" ? a().url : null);
  return (
    <AvatarImage
      src={src()}
      size={props.size}
      testID={props.testID}
      fallback={
        <If
          when={a().kind === "bloub"}
          else={<Glyph icon={a().icon} color={a().color} size={props.size} hairline={palette().hairline} iconScale={props.iconScale} />}
        >
          <Bloub
            testID={props.testID}
            shape={a().shape}
            color={a().color}
            expression={props.expression ?? a().expression}
            style={a().style}
            size={props.size}
            hairline={palette().hairline}
            animated={props.animated}
            phase={props.phase}
            reaction={props.reaction}
            reactionKey={props.reactionKey}
          />
        </If>
      }
    />
  );
}

/** A preset avatar: `icon` stroked in `stroke` (white) on a `color` disc, with an optional hairline edge. */
export function Glyph(props: { icon: string; color: string; size: number; stroke?: string; hairline?: string; iconScale?: number }) {
  return (
    <Canvas
      style={{ width: props.size, height: props.size }}
      draw={(cx, size) => {
        const r = size.width / 2;
        cx.fillStyle = props.color;
        cx.beginPath();
        cx.arc(r, r, r, 0, Math.PI * 2);
        cx.fill();
        if (props.hairline) {
          cx.strokeStyle = props.hairline;
          cx.lineWidth = 1;
          cx.beginPath();
          cx.arc(r, r, r - 0.5, 0, Math.PI * 2);
          cx.stroke();
        }
        const scale = (size.width * (props.iconScale ?? 0.5)) / 24;
        cx.save();
        cx.translate(r - 12 * scale, r - 12 * scale);
        cx.scale(scale, scale);
        cx.strokeStyle = props.stroke ?? "#ffffff";
        cx.lineWidth = 1.8;
        cx.lineCap = "round";
        cx.lineJoin = "round";
        cx.stroke(new Path2D(ICONS[props.icon] ?? ICONS.bell));
        cx.restore();
      }}
    />
  );
}

/** A count in a pill; grey when muted. `sm` fits compactly over a tab icon. */
export function Badge(props: { count: number; muted?: boolean; p: Palette; size?: "sm" | "md" }) {
  const sm = props.size === "sm";
  const h = sm ? 18 : 22;
  return (
    <View
      style={{
        minWidth: h, height: h, paddingLeft: sm ? 5 : 7, paddingRight: sm ? 5 : 7, borderRadius: h / 2,
        backgroundColor: props.muted ? "#8e8e93" : props.p.accent, alignItems: "center", justifyContent: "center",
      }}
    >
      <Text style={{ color: "#ffffff", fontSize: sm ? 11 : 13, fontWeight: "600" }}>{badgeText(props.count)}</Text>
    </View>
  );
}

/** A grouped-list section in the iOS settings style. */
export function Section(props: { title?: string; footer?: string; p: Palette; children: JSX.Element }) {
  return (
    <View style={{ gap: 6 }}>
      <If when={props.title}>
        <Text style={{ marginLeft: 32, fontSize: 13, color: props.p.hint }}>{props.title}</Text>
      </If>
      <View style={{ marginLeft: 16, marginRight: 16, backgroundColor: props.p.card, borderRadius: 12, overflow: "hidden" }}>
        {props.children}
      </View>
      <If when={props.footer}>
        <Text style={{ marginLeft: 32, marginRight: 32, fontSize: 13, lineHeight: 18, color: props.p.hint }}>{props.footer}</Text>
      </If>
    </View>
  );
}

/** One row of a Section. */
export function Row(props: {
  p: Palette; label: string; value?: string; color?: string; first?: boolean; center?: boolean;
  onPress?: () => void; right?: JSX.Element; testID?: string; chevron?: boolean; mono?: boolean;
}) {
  return (
    <View
      testID={props.testID}
      role={props.onPress ? "button" : undefined}
      onPress={props.onPress}
      activeStyle={props.onPress ? { backgroundColor: props.p.pill } : undefined}
      style={{
        minHeight: 46, paddingLeft: 16, paddingRight: 16, flexDirection: "row", alignItems: "center", gap: 12,
        borderTopWidth: props.first ? 0 : 0.5, borderTopColor: props.p.separator,
        justifyContent: props.center ? "center" : "flex-start",
      }}
    >
      <Text style={{ flex: props.center ? undefined : 1, textAlign: props.center ? "center" : undefined, fontSize: props.mono ? 15 : 16, fontFamily: props.mono ? "Menlo" : undefined, color: props.color ?? props.p.text }}>{props.label}</Text>
      <If when={props.value}>
        <Text style={{ fontSize: 16, color: props.p.hint }}>{props.value}</Text>
      </If>
      {props.right}
      <If when={props.chevron}>
        <Icon name="chevron" color={props.p.separator} size={18} weight={2.2} />
      </If>
    </View>
  );
}

/**
 * A grouped-style page: the floating `TopBar` (when it has a `title`), content
 * that scrolls under it (so nothing is pushed off a small screen or under
 * large text), and `footer` (the page's main button) pinned above the home
 * indicator, or above the keyboard while it is up.
 */
export function FormBody(props: {
  p: Palette;
  children: JSX.Element;
  title?: string;
  onBack?: () => void;
  action?: BarAction;
  footer?: JSX.Element;
}) {
  const bar = () => props.title !== undefined || props.onBack !== undefined || props.action !== undefined;
  const bottom = () => Math.max(safeArea().bottom, keyboardFrame().height);
  return (
    <View style={{ flex: 1, backgroundColor: props.p.groupedBg }}>
      <Scroll
        style={{ flex: 1 }}
        contentStyle={{
          paddingTop: safeArea().top + (bar() ? BAR_H + 18 : 16),
          paddingBottom: props.footer ? 16 : bottom() + 24,
        }}
        keyboardDismissMode="interactive"
      >
        {props.children}
      </Scroll>
      <If when={props.footer}>
        <View style={{ paddingLeft: 16, paddingRight: 16, paddingTop: 8, paddingBottom: bottom() + (bottom() > 0 ? 8 : 16), backgroundColor: props.p.groupedBg }}>
          {props.footer}
        </View>
      </If>
      <If when={bar()}>
        <TopBar p={props.p} tint={props.p.groupedBg} title={props.title} onBack={props.onBack} action={props.action} />
      </If>
    </View>
  );
}
