import { expect, test } from "nsh/test";
import {
  BloubEngine,
  bloubColors,
  bloubNotificationExpression,
  plushTintLUT,
  sampleStaticBloub,
  type BloubExpressionId,
  type BloubShapeId,
} from "./bloub";
import vectors from "./bloub.vector.json";

test("matches shared cross-platform Bloub geometry vectors", () => {
  for (const c of vectors.cases) {
    const f = sampleStaticBloub(c.shape as BloubShapeId, c.color, c.expression as BloubExpressionId, c.size);
    expect(f.discColor).toBe(c.discColor);
    expect(f.eyeColor).toBe(c.eyeColor);
    const half = c.size / 2;
    expect(Math.abs(half + f.radii[0] * f.scale - c.p0[0])).toBeLessThan(1e-3);
    expect(Math.abs(half + f.radii[16] * f.scale - c.p16[1])).toBeLessThan(1e-3);
    expect(f.eyes.length).toBe(c.eyes.length);
    for (let i = 0; i < c.eyes.length; i++) {
      const got = f.eyes[i];
      const want = c.eyes[i];
      expect(Math.abs(got.a - want.a)).toBeLessThan(1e-3);
      expect(Math.abs(got.b - want.b)).toBeLessThan(1e-3);
      expect(Math.abs(got.c - want.c)).toBeLessThan(1e-3);
      expect(Math.abs(got.d - want.d)).toBeLessThan(1e-3);
      expect(Math.abs(got.tx - want.tx)).toBeLessThan(2e-2);
      expect(Math.abs(got.ty - want.ty)).toBeLessThan(2e-2);
      expect(Math.abs(got.w - want.w)).toBeLessThan(1e-2);
      expect(Math.abs(got.h - want.h)).toBeLessThan(1e-2);
    }
  }
});

test("matches shared notification expression linkage rules", () => {
  for (const l of vectors.linkage) {
    expect(bloubNotificationExpression(l.base as BloubExpressionId, l.level, l.silenced)).toBe(l.expected);
  }
});

test("matches shared plush velvet tint LUT vectors", () => {
  for (const t of vectors.tint) {
    const lut = plushTintLUT(t.color);
    const i = t.gray * 3;
    expect([lut[i], lut[i + 1], lut[i + 2]]).toEqual(t.rgb);
  }
});

test("engine smoothly morphs shape, expression, and notification reactions", () => {
  const e = new BloubEngine("ghost", "#6741d9", "curious");
  const start = e.sample(0, 120, false);
  e.setShape("circle", 0);
  e.setExpression("sleepy", 0);
  const mid = e.sample(0.15, 120, false);
  const end = e.sample(0.6, 120, false);

  expect(mid.radii[0]).toBeGreaterThan(start.radii[0]);
  expect(mid.radii[0]).toBeLessThan(end.radii[0]);
  expect(Math.abs(end.radii[0] - 1)).toBeLessThan(1e-4);
  expect(end.sleepy).toBe(true);
  expect(end.zs.length).toBeGreaterThan(0);

  e.trigger("notify", 1.0);
  const reacting = e.sample(1.3, 120, true);
  expect(reacting.notif).not.toBeNull();
  expect(reacting.notif!.r).toBeGreaterThan(0);
  expect(reacting.sleepy).toBe(false);
  expect(e.isSettled(1.3)).toBe(false);
  const settled = e.sample(4.0, 120, true);
  expect(settled.notif).toBeNull();
  expect(settled.sleepy).toBe(true);
  expect(settled.zs.length).toBeGreaterThan(0);
  expect(e.isSettled(4.0)).toBe(true);
});

test("light custom body hex switches to dark disc and dark eyes for contrast", () => {
  expect(bloubColors("#f1efe9")).toEqual({ disc: "#2c2c2e", eye: "#1c1c1e" });
  expect(bloubColors("#1c1c1e")).toEqual({ disc: "#dfdfe0", eye: "#ffffff" });
});
