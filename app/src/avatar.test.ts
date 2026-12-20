import { expect, test } from "nsh/test";
import { bloubAvatar, parseAvatar } from "./components";

test("reads presets, bloub flat/plush, https images and local images", () => {
  expect(parseAvatar("preset:cloud:#2f6f3e")).toMatchObject({ kind: "preset", icon: "cloud", color: "#2f6f3e" });
  expect(parseAvatar("bloub:ghost:#6741d9:curious")).toMatchObject({
    kind: "bloub", shape: "ghost", color: "#6741d9", expression: "curious", style: "flat",
  });
  expect(parseAvatar("bloub:octopus:#0a6ed1:happy:plush")).toMatchObject({
    kind: "bloub", shape: "octopus", color: "#0a6ed1", expression: "happy", style: "plush",
  });
  expect(parseAvatar("bloub:cloud:#1a9e6e:wary:flat")).toMatchObject({
    kind: "bloub", shape: "cloud", color: "#1a9e6e", expression: "wary", style: "flat",
  });
  expect(parseAvatar("https://e.com/a.png")).toMatchObject({ kind: "image", url: "https://e.com/a.png" });
  expect(parseAvatar("local:ab-12.webp").kind).toBe("local");
  expect(parseAvatar("local:../x.jpg")).toMatchObject({ kind: "preset", icon: "bell", color: "#0a6ed1" });
  expect(parseAvatar("")).toMatchObject({ kind: "preset", icon: "bell", color: "#0a6ed1" });
});

test("a removed preset icon (the ship) keeps its colour with the bell", () => {
  expect(parseAvatar("preset:ship:#c2410c")).toMatchObject({ kind: "preset", icon: "bell", color: "#c2410c" });
});

test("unknown bloub shape or expression falls back while keeping valid fields", () => {
  expect(parseAvatar("bloub:unknown:#e5484d:happy:plush")).toMatchObject({
    kind: "bloub", shape: "ghost", color: "#e5484d", expression: "happy", style: "plush",
  });
  expect(parseAvatar("bloub:triangle:#f08a24:nope")).toMatchObject({
    kind: "bloub", shape: "triangle", color: "#f08a24", expression: "curious", style: "flat",
  });
  expect(parseAvatar("bloub:ghost:nothex:curious").kind).toBe("preset");
  expect(parseAvatar("bloub:ghost:#6741d9:curious:glossy").kind).toBe("preset");
  expect(bloubAvatar("ghost", "#6741d9", "curious")).toBe("bloub:ghost:#6741d9:curious");
  expect(bloubAvatar("ghost", "#6741d9", "curious", "plush")).toBe("bloub:ghost:#6741d9:curious:plush");
});
