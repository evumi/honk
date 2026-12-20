import { expect, open, test } from "nsh/test";

// The native host as NshBridge answers it, with one bot and one card message.
function host(overrides: Record<string, unknown> = {}) {
  const bot = { id: "aZ3kQ9xT", name: "Berth 部署", avatar: "preset:box:#1c1c1e", defaultLevel: "active", createdAt: 1 };
  const card = {
    id: 7, botId: "aZ3kQ9xT", title: "部署成功", body: "sub2api / sluice 已上线。",
    html: `<div><span>{{status}}</span><h3>{{service}}</h3><p>部署 ID <code>{{id}}</code></p><a href="https://example.com">在 Berth 中查看</a></div>`,
    data: JSON.stringify({ status: "已上线", service: "sub2api / sluice", id: "dep_w3tn" }),
    level: "active", group: "", url: "", copy: "", icon: "", collapseId: "dep", date: Date.now(), read: false,
  };
  return {
    handlers: {
      "honk.status": { registered: true, gatewayURL: "https://gw.test/", notifications: "authorized" },
      "honk.incoming.listen": true,
      "honk.chats": [{ bot, muted: false, pinned: false, unread: 1, last: card }],
      "honk.messages": [card],
      "honk.markRead": true,
      "honk.focus": true,
      "honk.refresh": true,
      "honk.bot.create": (d: unknown) => ({ bot: { ...bot, id: "bQ7mN2pR", name: (d as { name: string }).name }, token: "bQ7mN2pR:secret-token" }),
      "honk.bot.token": "aZ3kQ9xT:abcdefghijklmnop",
      "honk.bot.encryption.key": null,
      "honk.bot.delete": true,
      "honk.message.delete": true,
      "honk.avatar.save": (d: unknown) => ((d as { type: string }).type === "image/png" ? "local:a1b2.png" : "local:a1b2.jpg"),
      "honk.avatar.image": null,
      "honk.devices.list": [{ id: "dev-this", name: "iPhone 15", platform: "ios", seenAt: Date.now(), current: true }],
      "honk.gateway.get": { url: "https://gw.test/", defaultURL: "https://gw.test/", custom: false },
      "honk.gateway.test": (d: unknown) => {
        const url = (d as { url: string }).url;
        return url.includes("bad") ? { ok: false, error: "无法连接到这个地址" } : { ok: true, url, version: "0.2.0" };
      },
      "honk.gateway.set": (d: unknown) => ({ url: (d as { url: string | null }).url ?? "https://gw.test/", registered: true }),
      ...overrides,
    },
  };
}

test("lists bots with their last message and unread count", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN",  host: host() });
  await app.waitFor("text:Berth 部署");
  expect(app.texts()).toContain("部署成功：sub2api / sluice 已上线。");
  expect(app.texts()).toContain("1");
});

test("opens a chat and renders the card with its data", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN",  host: host() });
  await app.press("id:chat-aZ3kQ9xT");
  await app.waitFor("text:已上线");
  const texts = app.texts();
  expect(texts).toContain("sub2api / sluice");
  expect(texts).toContain("在 Berth 中查看");
  expect(texts.some((t) => t.includes("dep_w3tn"))).toBe(true);
  expect(texts).toContain("sub2api / sluice 已上线。");
  const calls = app.host.calls().map((c) => c.name);
  expect(calls).toContain("honk.markRead");
  expect(calls).toContain("honk.focus");
});

test("a host event opens the chat", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN",  host: host() });
  await app.waitFor("text:Berth 部署");
  await app.host.send("honk.open", { botId: "aZ3kQ9xT" });
  await app.waitFor("text:在 Berth 中查看");
});

test("creates a bot and shows its token", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN",  host: host() });
  await app.press("id:new-bot");
  await app.press("id:icon-box");
  await app.press("id:color-#1c1c1e");
  await app.type("id:bot-name", "CI 构建");
  await app.press("id:create-bot");
  await app.waitFor("text:bQ7mN2pR:secret-token");
  expect(app.texts()).toContain("CI 构建 已创建");
  // Confetti over the page, gone by itself after a few seconds.
  expect(app.count("id:confetti")).toBe(1);
  await app.wait(4000);
  expect(app.count("id:confetti")).toBe(0);
  const create = app.host.calls().find((c) => c.name === "honk.bot.create");
  expect(create?.data).toMatchObject({ name: "CI 构建", avatar: "preset:box:#1c1c1e", defaultLevel: "active" });
});

test("the ship is gone and + picks an image kept on the phone", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host() });
  await app.press("id:new-bot");
  expect(app.count("id:icon-ship")).toBe(0);
  // A 1×1 PNG.
  const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
  app.onPick((pick) => {
    expect(pick.kind).toBe("images");
    return [{ name: "me.png", type: "image/png", data: png }];
  });
  await app.press("id:icon-upload");
  await app.waitFor("id:custom-avatar");
  const save = app.host.calls().find((c) => c.name === "honk.avatar.save");
  expect((save?.data as { type: string }).type).toBe("image/png");
  expect((save?.data as { data: string }).data.startsWith("iVBORw0KGgo")).toBe(true);
  await app.type("id:bot-name", "我的 Bot");
  await app.press("id:create-bot");
  await app.waitFor("text:bQ7mN2pR:secret-token");
  const create = app.host.calls().find((c) => c.name === "honk.bot.create");
  expect(create?.data).toMatchObject({ name: "我的 Bot", avatar: "local:a1b2.png" });
});

test("choosing an icon after a picked image goes back to the preset", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host() });
  await app.press("id:new-bot");
  app.onPick(() => [{ name: "me.jpg", type: "image/jpeg", data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) }]);
  await app.press("id:icon-upload");
  await app.waitFor("id:custom-avatar");
  await app.press("id:icon-cloud");
  expect(app.count("id:custom-avatar")).toBe(0);
  await app.type("id:bot-name", "云");
  await app.press("id:create-bot");
  await app.waitFor("text:bQ7mN2pR:secret-token");
  expect(app.host.calls().find((c) => c.name === "honk.bot.create")?.data).toMatchObject({ avatar: "preset:cloud:#0a6ed1" });
});

test("bot settings masks the stored token", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN",  host: host() });
  await app.press("id:chat-aZ3kQ9xT");
  await app.press("id:open-settings");
  await app.waitFor("text:aZ3kQ9xT:abcd••••••••nop");
});

test("bot settings turns end-to-end encryption on, shows the key, resets and turns it off", async () => {
  let key: string | null = null;
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({
      "honk.bot.encryption.key": () => key,
      "honk.bot.encryption.enable": () => (key = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"),
      "honk.bot.encryption.resetKey": () => (key = "Hh4dGxkYFhQSEA4MCggGBAIA_v38-vj29PLw7uzq6Obk4uA"),
      "honk.bot.encryption.disable": () => ((key = null), true),
    }),
  });
  await app.press("id:chat-aZ3kQ9xT");
  await app.press("id:open-settings");
  await app.press("label:端到端加密");
  await app.waitFor("id:e2e-key");
  expect(app.texts()).toContain("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8");
  await app.press("id:copy-key");
  await app.waitFor("text:已复制");

  app.onDialog(() => "重置");
  await app.press("id:reset-key");
  await app.waitFor("text:Hh4dGxkYFhQSEA4MCggGBAIA_v38-vj29PLw7uzq6Obk4uA");

  app.onDialog(() => "关闭加密");
  await app.press("label:端到端加密");
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.bot.encryption.disable"));
  expect(app.host.calls().find((c) => c.name === "honk.bot.encryption.disable")?.data).toEqual({ botId: "aZ3kQ9xT" });
});

test("a message turns to dust before it is deleted", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host() });
  await app.press("id:chat-aZ3kQ9xT");
  app.onDialog(() => "删除");
  await app.longPress("id:message-7");
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.message.delete"));
  expect(app.host.calls().find((c) => c.name === "honk.message.delete")?.data).toEqual({ messageId: 7 });
});

test("a message whose delete fails comes back", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host({ "honk.message.delete": () => { throw new Error("offline"); } }) });
  await app.press("id:chat-aZ3kQ9xT");
  app.onDialog(() => "删除");
  await app.longPress("id:message-7");
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.message.delete"));
  await app.wait(1200);
  expect(app.count("id:message-7")).toBe(1);
});

test("search filters the chat list", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN",  host: host() });
  await app.waitFor("text:Berth 部署");
  await app.type("id:search", "告警");
  await app.waitFor("text:没有匹配的结果");
  await app.clear("id:search");
  await app.type("id:search", "berth");
  await app.waitFor("text:Berth 部署");
});

test("edit mode deletes a bot after confirming", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN",  host: host() });
  await app.press("id:edit");
  app.onDialog(() => "删除");
  await app.press("id:delete-aZ3kQ9xT");
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.bot.delete"));
  expect(app.host.calls().find((c) => c.name === "honk.bot.delete")?.data).toEqual({ botId: "aZ3kQ9xT" });
});

test("the gateway page tests an address before switching", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN",  host: host() });
  await app.press("id:tab-settings");
  await app.press("id:gateway-row");
  await app.clear("id:gateway-url");
  await app.type("id:gateway-url", "https://bad.example/");
  await app.press("id:test-gateway");
  await app.waitFor("text:无法连接到这个地址");
  // A failed check never switches.
  await app.press("id:save-gateway");
  expect(app.host.calls().some((c) => c.name === "honk.gateway.set")).toBe(false);

  await app.clear("id:gateway-url");
  await app.type("id:gateway-url", "https://mine.example/");
  app.onDialog(() => "切换");
  await app.press("id:save-gateway");
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.gateway.set"));
  expect(app.host.calls().find((c) => c.name === "honk.gateway.set")?.data).toEqual({ url: "https://mine.example/", registerKey: "" });
});

test("the gateway page sends the register key, and changing only the key asks nothing", async () => {
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({
      "honk.gateway.get": { url: "https://gw.test/", defaultURL: "https://gw.test/", custom: false, registerKey: "" },
      "honk.gateway.test": (d: unknown) => ({ ok: true, url: (d as { url: string }).url, version: "0.2.0", registerKeyRequired: true }),
    }),
  });
  await app.press("id:tab-settings");
  await app.press("id:gateway-row");
  await app.press("id:test-gateway");
  await app.waitFor("text:连接正常 · 网关版本 0.2.0 · 需要注册口令");
  await app.type("id:register-key", "s3cret");
  await app.press("id:save-gateway");
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.gateway.set"));
  expect(app.host.calls().find((c) => c.name === "honk.gateway.set")?.data).toEqual({ url: "https://gw.test/", registerKey: "s3cret" });
  expect(app.dialogs().length).toBe(0);
});

test("the gateway page refuses to switch when a required register key is missing", async () => {
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({
      "honk.gateway.get": { url: "https://gw.test/", defaultURL: "https://gw.test/", custom: false, registerKey: "" },
      "honk.gateway.test": (d: unknown) => ({ ok: true, url: (d as { url: string }).url, version: "0.2.0", registerKeyRequired: true }),
    }),
  });
  await app.press("id:tab-settings");
  await app.press("id:gateway-row");
  await app.clear("id:gateway-url");
  await app.type("id:gateway-url", "https://locked.example/");
  await app.press("id:save-gateway");
  await app.waitFor("text:连接正常 · 网关版本 0.2.0 · 需要注册口令");
  expect(app.host.calls().some((c) => c.name === "honk.gateway.set")).toBe(false);
  expect(app.dialogs().length).toBe(0);
});

test("settings deletes this device's data after a confirmation", async () => {
  let deleted = 0;
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({ "honk.device.delete": () => { deleted++; return true; } }),
  });
  await app.press("id:tab-settings");
  app.onDialog(() => "取消");
  await app.press("id:delete-device-data");
  expect(deleted).toBe(0);
  expect(app.dialogs()[0]).toMatchObject({ title: "删除全部数据？" });
  app.onDialog(() => "删除");
  await app.press("id:delete-device-data");
  await app.waitUntil(() => deleted === 1);
});

test("a failed deletion keeps the data and says so", async () => {
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({ "honk.device.delete": () => { throw new Error("连不上网关"); } }),
  });
  await app.press("id:tab-settings");
  app.onDialog((d) => (d.title === "删除失败" ? "好" : "删除"));
  await app.press("id:delete-device-data");
  await app.waitUntil(() => app.dialogs().some((d) => d.title === "删除失败"));
  expect(app.dialogs().find((d) => d.title === "删除失败")?.message).toContain("连不上网关");
  expect(app.host.calls().filter((c) => c.name === "honk.chats").length > 0).toBe(true);
});

test("settings shows a failed registration and retries it", async () => {
  let registered = false;
  const status = () => registered
    ? { registered: true, registration: "registered", pushMode: "apns", gatewayURL: "https://gw.test/", notifications: "authorized" }
    : { registered: false, registration: "failed", registrationError: "连不上网关", pushMode: "apns", gatewayURL: "https://gw.test/", notifications: "authorized" };
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", 
    host: host({
      "honk.status": () => status(),
      "honk.register.retry": () => {
        registered = true;
        return status();
      },
    }),
  });
  await app.press("id:tab-settings");
  await app.waitFor("text:注册失败");
  expect(app.texts().some((t) => t.includes("连不上网关"))).toBe(true);
  await app.press("id:retry-registration");
  await app.waitFor("text:已注册");
});

test("an English locale gets the English UI", async () => {
  const app = await open("./App.tsx", { locale: "en-US", host: host() });
  await app.waitFor("text:Berth 部署");
  expect(app.texts()).toContain("Notifications");
  expect(app.texts()).toContain("Edit");
  await app.press("id:tab-settings");
  await app.waitFor("text:Registered");
  expect(app.texts()).toContain("Sync now");
});

test("an open chat does not mark read again on every change", async () => {
  let unread = true;
  let marks = 0;
  const message = () => ({
    id: 7, botId: "aZ3kQ9xT", title: "t", body: "b", html: "", data: "", level: "active", group: "", url: "", copy: "",
    icon: "", collapseId: "", date: Date.now(), read: !unread,
  });
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({
      "honk.messages": () => [message()],
      "honk.markRead": () => {
        marks++;
        unread = false;
        return true;
      },
    }),
  });
  await app.press("id:chat-aZ3kQ9xT");
  await app.waitUntil(() => marks === 1);
  // The native side announces the read (and any other change); the page reloads.
  await app.host.send("honk.changed");
  await app.host.send("honk.changed");
  await app.wait(300);
  expect(marks).toBe(1);
});

test("settings shows the installed version at the bottom", async () => {
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({ "honk.status": { registered: true, registration: "registered", pushMode: "apns", gatewayURL: "https://gw.test/", notifications: "authorized", appVersion: "0.2.0", appBuild: "17" } }),
  });
  await app.press("id:tab-settings");
  await app.waitFor("text:Honk 0.2.0 (17)");
});

test("settings switches the language and remembers it", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host() });
  await app.press("id:tab-settings");
  app.onDialog(() => "English");
  await app.press("id:language-row");
  await app.waitFor("text:Language");
  expect(app.storage()["honk.language"]).toBe("en");
});

test("the created page sends a test notification with the new token", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host() });
  await app.press("id:new-bot");
  await app.type("id:bot-name", "CI 构建");
  await app.press("id:create-bot");
  await app.waitFor("id:send-test");
  await app.press("id:send-test");
  await app.waitUntil(() => app.requests().some((r) => r.url.includes("/botbQ7mN2pR:secret-token/sendMessage")));
});


test("swiping a chat left deletes the bot after confirming", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host() });
  await app.waitFor("id:chat-aZ3kQ9xT");
  await app.drag("id:chat-aZ3kQ9xT", { x: -160, y: 0 });
  app.onDialog(() => "删除");
  await app.press("id:swipe-delete-aZ3kQ9xT");
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.bot.delete"));
  expect(app.host.calls().find((c) => c.name === "honk.bot.delete")?.data).toEqual({ botId: "aZ3kQ9xT" });
});

test("cancelling the swipe delete keeps the bot", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host() });
  await app.waitFor("id:chat-aZ3kQ9xT");
  await app.drag("id:chat-aZ3kQ9xT", { x: -160, y: 0 });
  app.onDialog(() => "取消");
  await app.press("id:swipe-delete-aZ3kQ9xT");
  await app.wait(500);
  expect(app.host.calls().some((c) => c.name === "honk.bot.delete")).toBe(false);
});

test("scrolling up in a chat shows a button back to the newest message", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", height: 500 });
  await app.press("id:chat-Bx7kQ2mT");
  await app.waitFor("id:message-103");
  await app.scroll("id:message-103", -1200);
  await app.waitFor("id:jump-latest");
  await app.press("id:jump-latest");
  await app.waitUntil(() => app.count("id:jump-latest") === 0);
});

test("pulling the chat list refreshes and the spinner stops", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host() });
  await app.waitFor("id:chat-aZ3kQ9xT");
  const before = app.host.calls().filter((c) => c.name === "honk.refresh").length;
  await app.drag("id:chat-aZ3kQ9xT", { y: 200 });
  await app.waitUntil(() => app.host.calls().filter((c) => c.name === "honk.refresh").length > before);
  await app.waitUntil(() => app.host.calls().filter((c) => c.name === "honk.chats").length > 1);
});


test("opening a long chat lands on the newest message", async () => {
  const base = { botId: "aZ3kQ9xT", title: "", html: "", data: "", level: "active", group: "", url: "", copy: "", icon: "", collapseId: "", read: true };
  // Newest first, as the host answers.
  const many = Array.from({ length: 40 }, (_, i) => ({ ...base, id: 40 - i, body: `第 ${40 - i} 条`, date: Date.now() - i * 60000 }));
  // Answer late, as the device's host does: the list mounts empty first.
  const late = (d: unknown) => new Promise((r) => setTimeout(() => r((d as { before?: number }).before ? [] : many), 300));
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", height: 700, host: host({ "honk.messages": late }) });
  await app.press("id:chat-aZ3kQ9xT");
  await app.waitFor("text:第 40 条");
  expect(app.count("text:第 1 条")).toBe(0);
});

test("unread counts past 99 read 99+", async () => {
  const h = host();
  const chats = h.handlers["honk.chats"] as { unread: number }[];
  chats[0].unread = 250;
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: h });
  await app.waitFor("text:99+");
});

test("a message while the app is open shows the in-app banner, which opens the chat", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host() });
  await app.waitFor("id:chat-aZ3kQ9xT");
  await app.host.send("honk.incoming", { botId: "aZ3kQ9xT", messageId: 7 });
  await app.waitFor("id:in-app-banner");
  expect(app.texts()).toContain("现在");
  // The same message again (re-presented, updated in place) is not counted twice.
  await app.host.send("honk.incoming", { botId: "aZ3kQ9xT", messageId: 7 });
  await app.wait(300);
  expect(app.count("text:2 条新消息")).toBe(0);
  await app.press("id:in-app-banner");
  await app.waitFor("text:在 Berth 中查看");
});

test("no in-app banner for a muted bot or the chat on screen", async () => {
  const muted = host();
  (muted.handlers["honk.chats"] as { muted: boolean }[])[0].muted = true;
  const a = await open("./App.tsx", { locale: "zh-Hans-CN", host: muted });
  await a.waitFor("id:chat-aZ3kQ9xT");
  await a.host.send("honk.incoming", { botId: "aZ3kQ9xT", messageId: 7 });
  await a.wait(500);
  expect(a.count("id:in-app-banner")).toBe(0);

  const b = await open("./App.tsx", { locale: "zh-Hans-CN", host: host() });
  await b.press("id:chat-aZ3kQ9xT");
  await b.waitFor("text:在 Berth 中查看");
  await b.host.send("honk.incoming", { botId: "aZ3kQ9xT", messageId: 7 });
  await b.wait(500);
  expect(b.count("id:in-app-banner")).toBe(0);
});

test("the in-app banner leaves by itself", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host(), clock: {} });
  await app.waitFor("id:chat-aZ3kQ9xT");
  await app.host.send("honk.incoming", { botId: "aZ3kQ9xT", messageId: 7 });
  await app.waitFor("id:in-app-banner");
  await app.wait(4500);
  expect(app.count("id:in-app-banner")).toBe(0);
});

// Two bots, each with its newest message.
function twoBots() {
  const h = host();
  const chats = h.handlers["honk.chats"] as { bot: { id: string; name: string }; last: { id: number; botId: string; title: string } }[];
  const other = JSON.parse(JSON.stringify(chats[0]));
  other.bot.id = "cR8pL2wQ";
  other.bot.name = "服务器告警";
  other.last = { ...other.last, id: 8, botId: "cR8pL2wQ", title: "CPU 92%" };
  chats.push(other);
  return h;
}

test("tells the host it shows its own banners", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host() });
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.incoming.listen"));
});

test("another bot's message replaces the banner; swipe up dismisses it", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: twoBots() });
  await app.waitFor("id:chat-aZ3kQ9xT");
  await app.host.send("honk.incoming", { botId: "aZ3kQ9xT", messageId: 7 });
  await app.waitFor("id:in-app-banner");
  await app.host.send("honk.incoming", { botId: "cR8pL2wQ", messageId: 8 });
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("CPU 92%　")));
  await app.drag("id:in-app-banner", { y: -80 });
  await app.waitUntil(() => app.count("id:in-app-banner") === 0);
});

test("a banner right after the last one left still shows", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: twoBots(), clock: {} });
  await app.waitFor("id:chat-aZ3kQ9xT");
  await app.host.send("honk.incoming", { botId: "aZ3kQ9xT", messageId: 7 });
  await app.waitFor("id:in-app-banner");
  await app.clock!.runFor(4050); // timed out: sliding out now
  await app.host.send("honk.incoming", { botId: "cR8pL2wQ", messageId: 8 });
  await app.clock!.runFor(600);
  expect(app.count("id:in-app-banner")).toBe(1);
  expect(app.texts().some((t) => t.includes("CPU 92%"))).toBe(true);
});


// Device groups.
const group = [
  { id: "dev-this", name: "iPhone 15", platform: "ios", seenAt: Date.now(), current: true },
  { id: "dev-other", name: "Pixel 8", platform: "android", seenAt: Date.now() - 5 * 36e5, current: false },
];

test("settings lists the devices of the group and marks this one", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host({ "honk.devices.list": group }) });
  await app.press("id:tab-settings");
  await app.waitFor("text:Pixel 8");
  expect(app.texts()).toContain("iPhone 15");
  expect(app.texts()).toContain("这台设备");
  expect(app.texts()).toContain("Android · 5 小时前");
  expect(app.texts()).toContain("添加设备");
  expect(app.texts()).toContain("已有设备？输入配对码");
});

test("removing another device asks first, then removes it", async () => {
  const removed: unknown[] = [];
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({ "honk.devices.list": group, "honk.devices.remove": (d: unknown) => { removed.push(d); return true; } }),
  });
  await app.press("id:tab-settings");
  await app.waitFor("text:Pixel 8");
  app.onDialog(() => "取消");
  await app.press("id:device-dev-other");
  expect(removed.length).toBe(0);
  expect(app.dialogs()[0]).toMatchObject({ title: "移除 Pixel 8？" });
  app.onDialog(() => "移除");
  await app.press("id:device-dev-other");
  await app.waitUntil(() => removed.length === 1);
  expect(removed[0]).toEqual({ deviceId: "dev-other" });
  // This device has no remove row of its own: it leaves through the Data section.
  expect(app.count("id:device-dev-this")).toBe(1);
});

test("leaving the group is offered only with other devices, and removes this device's own id", async () => {
  const alone = await open("./App.tsx", { locale: "zh-Hans-CN", host: host() });
  await alone.press("id:tab-settings");
  await alone.waitFor("text:iPhone 15");
  expect(alone.count("id:leave-group")).toBe(0);

  const removed: unknown[] = [];
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({ "honk.devices.list": group, "honk.devices.remove": (d: unknown) => { removed.push(d); return true; } }),
  });
  await app.press("id:tab-settings");
  await app.waitFor("text:Pixel 8");
  expect(app.count("id:leave-group")).toBe(1);
  expect(app.count("id:delete-device-data")).toBe(1);
  app.onDialog(() => "移除");
  await app.press("id:leave-group");
  await app.waitUntil(() => removed.length === 1);
  expect(removed[0]).toEqual({ deviceId: "dev-this" });
  expect(app.dialogs()[0]).toMatchObject({ title: "从设备组移除这台设备？" });
});

test("delete all data names the other devices", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host({ "honk.devices.list": group }) });
  await app.press("id:tab-settings");
  await app.waitFor("text:Pixel 8");
  app.onDialog(() => "取消");
  await app.press("id:delete-device-data");
  expect(app.dialogs()[0].message).toContain("其他 1 台设备");
});

test("a gateway without device groups still shows the settings", async () => {
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({ "honk.devices.list": () => { throw new Error("404 Not Found"); } }),
  });
  await app.press("id:tab-settings");
  await app.waitFor("text:添加设备");
  expect(app.count("id:leave-group")).toBe(0);
});

test("the add device page shows a pairing code, which copies", async () => {
  const code = "000G-40R4-0M30-E209-185G-R38E-1W";
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({ "honk.devices.list": group, "honk.link.create": { code, expiresAt: Date.now() + 10 * 6e4 } }),
  });
  await app.press("id:tab-settings");
  await app.press("id:add-device");
  await app.waitFor(`text:${code}`);
  expect(app.texts().some((t) => t.startsWith("10:00 后过期") || t.startsWith("9:59 后过期"))).toBe(true);
  await app.press("id:copy-code");
  expect(app.clipboard()).toBe(code);
  await app.waitFor("text:已复制");
});

test("an expired pairing code offers a new one", async () => {
  let made = 0;
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({
      "honk.devices.list": group,
      "honk.link.create": () => ({ code: `CODE${++made}-0000-0000-0000-0000-0000-00`, expiresAt: Date.now() - 1000 }),
    }),
  });
  await app.press("id:tab-settings");
  await app.press("id:add-device");
  await app.waitFor("text:配对码已过期");
  await app.press("id:regenerate-code");
  await app.waitUntil(() => made === 2);
});

test("a failed pairing code request shows why", async () => {
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({ "honk.link.create": () => { throw new Error("连不上网关"); } }),
  });
  await app.press("id:tab-settings");
  await app.press("id:add-device");
  await app.waitFor("text:连不上网关");
  expect(app.count("id:regenerate-code")).toBe(1);
});

test("the empty state offers to enter a pairing code, which joins the group", async () => {
  const claimed: unknown[] = [];
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({
      "honk.chats": [],
      "honk.link.claim": (d: unknown) => { claimed.push(d); return true; },
    }),
  });
  await app.waitFor("text:还没有 Bot");
  await app.press("id:pair-existing");
  await app.waitFor("text:输入配对码");
  // Not a code yet: the button does nothing.
  await app.type("id:pairing-input", "000G-40R4");
  await app.press("id:join-group");
  expect(claimed.length).toBe(0);
  await app.type("id:pairing-input", " 0m30 e209 185g r38e 1w");
  app.onDialog(() => "好");
  await app.press("id:join-group");
  await app.waitUntil(() => claimed.length === 1);
  expect(claimed[0]).toEqual({ code: "000G-40R4 0m30 e209 185g r38e 1w" });
  await app.waitUntil(() => app.dialogs().some((d) => d.title === "已加入设备组"));
  await app.waitFor("text:还没有 Bot");
});

test("a wrong pairing code shows the host's reason", async () => {
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({ "honk.chats": [], "honk.link.claim": () => { throw new Error("配对码不对、已过期或已用过"); } }),
  });
  await app.press("id:pair-existing");
  await app.type("id:pairing-input", "000G40R40M30E209185GR38E1W");
  await app.press("id:join-group");
  await app.waitFor("text:配对码不对、已过期或已用过");
  expect(app.count("id:pair-error")).toBe(1);
});

test("the device section is in English too", async () => {
  const app = await open("./App.tsx", { locale: "en-US", host: host({ "honk.devices.list": group }) });
  await app.press("id:tab-settings");
  await app.waitFor("text:Pixel 8");
  expect(app.texts()).toContain("Devices");
  expect(app.texts()).toContain("This device");
  expect(app.texts()).toContain("Add device");
  expect(app.texts()).toContain("Remove this device from the group");
  expect(app.texts()).toContain("Delete all data");
});

test("search lists matching messages under the chats and opens the chat on one", async () => {
  const hit = { id: 7, botId: "aZ3kQ9xT", title: "部署成功", body: "sub2api 已上线", html: "", data: "", level: "active", group: "", url: "", copy: "", icon: "", collapseId: "", date: Date.now(), read: true };
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host({ "honk.search": [hit] }) });
  await app.waitFor("text:Berth 部署");
  await app.type("id:search", "部署");
  await app.waitFor("id:messages-group");
  expect(app.texts()).toContain("消息");
  expect(app.host.calls().filter((c) => c.name === "honk.search").at(-1)?.data).toEqual({ query: "部署" });
  await app.press("id:hit-7");
  await app.waitFor("id:chat");
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.messages"));
  expect(app.host.calls().find((c) => c.name === "honk.messages")?.data).toEqual({ botId: "aZ3kQ9xT", around: 7, limit: 50 });
  // The window holds an unread message: opening the chat marks it read, once.
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.markRead"));
  await app.wait(200);
  expect(app.host.calls().filter((c) => c.name === "honk.markRead").length).toBe(1);
  // The way back to the newest messages is there.
  await app.waitFor("id:jump-latest");
});

test("a search hit window with nothing unread does not mark read", async () => {
  const hit = { id: 7, botId: "aZ3kQ9xT", title: "部署成功", body: "sub2api 已上线", html: "", data: "", level: "active", group: "", url: "", copy: "", icon: "", collapseId: "", date: Date.now(), read: true };
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host({ "honk.search": [hit], "honk.messages": [hit] }) });
  await app.waitFor("text:Berth 部署");
  await app.type("id:search", "部署");
  await app.waitFor("id:hit-7");
  await app.press("id:hit-7");
  await app.waitFor("id:chat");
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.messages"));
  await app.wait(200);
  expect(app.host.calls().some((c) => c.name === "honk.markRead")).toBe(false);
});

test("search results refresh when the store changes", async () => {
  const hit = { id: 7, botId: "aZ3kQ9xT", title: "部署成功", body: "sub2api 已上线", html: "", data: "", level: "active", group: "", url: "", copy: "", icon: "", collapseId: "", date: Date.now(), read: true };
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host({ "honk.search": [hit] }) });
  await app.waitFor("text:Berth 部署");
  await app.type("id:search", "部署");
  await app.waitFor("id:hit-7");
  const searches = () => app.host.calls().filter((c) => c.name === "honk.search").length;
  const before = searches();
  // Leaving a chat reloads the store.
  await app.press("id:hit-7");
  await app.waitFor("id:chat");
  await app.press("id:back");
  await app.waitUntil(() => searches() > before);
});

test("a search with no message hits shows no messages group", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host({ "honk.search": [] }) });
  await app.waitFor("text:Berth 部署");
  await app.type("id:search", "berth");
  await app.waitFor("text:Berth 部署");
  await app.wait(200);
  expect(app.count("id:messages-group")).toBe(0);
});

test("settings keeps messages for a chosen period after confirming", async () => {
  let days = 0;
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({ "honk.retention.get": () => days, "honk.retention.set": (d: unknown) => (days = (d as { days: number }).days) }),
  });
  await app.press("id:tab-settings");
  await app.waitFor("text:永久");
  // The period sheet, then the confirmation that older messages go.
  app.onDialog((d) => (d.sheet ? "30 天" : "删除"));
  await app.press("id:retention-row");
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.retention.set"));
  expect(app.host.calls().find((c) => c.name === "honk.retention.set")?.data).toEqual({ days: 30 });
  await app.waitFor("text:30 天");
});

test("cancelling the retention confirmation changes nothing", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host({ "honk.retention.get": 0, "honk.retention.set": 90 }) });
  await app.press("id:tab-settings");
  app.onDialog((d) => (d.sheet ? "90 天" : "取消"));
  await app.press("id:retention-row");
  await app.wait(400);
  expect(app.host.calls().some((c) => c.name === "honk.retention.set")).toBe(false);
});

test("exports all messages from settings and one chat from its settings", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host({ "honk.export": { count: 3, shared: true } }) });
  await app.press("id:tab-settings");
  await app.press("id:export-all");
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.export"));
  expect(app.host.calls().find((c) => c.name === "honk.export")?.data ?? null).toBeNull();
  await app.press("id:tab-chats");
  await app.press("id:chat-aZ3kQ9xT");
  await app.press("id:open-settings");
  await app.press("id:export-chat");
  await app.waitUntil(() => app.host.calls().filter((c) => c.name === "honk.export").length === 2);
  expect(app.host.calls().filter((c) => c.name === "honk.export")[1].data).toEqual({ botId: "aZ3kQ9xT" });
});

test("exporting nothing says so", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host({ "honk.export": { count: 0, shared: false } }) });
  await app.press("id:tab-settings");
  const seen: string[] = [];
  app.onDialog((d) => (seen.push(d.title ?? ""), "好"));
  await app.press("id:export-all");
  await app.waitUntil(() => seen.length > 0);
  expect(seen).toEqual(["没有可导出的消息"]);
});

test("importing reports what was added and what was skipped", async () => {
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({ "honk.import": { imported: 5, existing: 2, unknownBot: 1, invalid: 0 } }),
  });
  await app.press("id:tab-settings");
  const seen: (string | null | undefined)[] = [];
  app.onDialog((d) => (seen.push(d.title, d.message), "好"));
  await app.press("id:import");
  await app.waitUntil(() => seen.length > 0);
  expect(seen[0]).toBe("导入完成");
  expect(seen[1]).toContain("新增 5 条消息。");
  expect(seen[1]).toContain("2 条已经在这台设备上。");
  expect(seen[1]).toContain("1 条属于这台设备上没有的 Bot，已跳过。");
  expect(seen[1]).not.toContain("无法读取");
});

test("cancelling the import picker says nothing", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host({ "honk.import": null }) });
  await app.press("id:tab-settings");
  const seen: string[] = [];
  app.onDialog((d) => (seen.push(d.title ?? ""), "好"));
  await app.press("id:import");
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.import"));
  await app.wait(200);
  expect(seen).toEqual([]);
});

test("home filter pills switch between all, unread and starred messages", async () => {
  const h = twoBots();
  const list = h.handlers["honk.chats"] as { bot: { id: string }; unread: number; last: { id: number; starred?: boolean } }[];
  list[0].unread = 1;
  list[1].unread = 0;
  const starredMsg = { ...list[1].last, starred: true };
  (h.handlers as Record<string, unknown>)["honk.messages.starred"] = [starredMsg];
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: h });
  await app.waitFor("id:filter-unread");

  // Unread filter hides read bots.
  await app.press("id:filter-unread");
  await app.waitUntil(() => app.count("id:chat-cR8pL2wQ") === 0);
  expect(app.count("id:chat-aZ3kQ9xT")).toBe(1);

  // Starred filter loads starred messages and jumps to the message on tap.
  await app.press("id:filter-starred");
  await app.waitFor("id:hit-8");
  expect(app.texts()).toContain("服务器告警");
  await app.press("id:filter-all");
  await app.waitFor("id:chat-cR8pL2wQ");
});

test("long-pressing a message stars it and chat filter shows starred only", async () => {
  const h = host();
  const msgs = [...(h.handlers["honk.messages"] as { id: number; starred?: boolean }[])];
  const extra = h.handlers as Record<string, unknown>;
  extra["honk.messages"] = () => msgs.map((m) => ({ ...m }));
  extra["honk.message.setStarred"] = (d: unknown) => {
    const a = d as { messageId: number; starred: boolean };
    const m = msgs.find((x) => x.id === a.messageId);
    if (m) m.starred = a.starred;
    return true;
  };
  extra["honk.messages.starred"] = () => msgs.filter((m) => m.starred).map((m) => ({ ...m }));

  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: h });
  await app.press("id:chat-aZ3kQ9xT");
  await app.waitFor("id:message-7");
  app.onDialog(() => "收藏消息");
  await app.longPress("id:message-7");
  await app.waitFor("id:star-7");
  expect(app.host.calls().find((c) => c.name === "honk.message.setStarred")?.data).toEqual({ messageId: 7, starred: true });

  await app.press("id:filter-chat-starred");
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.messages.starred"));
  expect(app.count("id:message-7")).toBe(1);
});

test("snoozing a bot sends mutedUntil and suppresses in-app banners", async () => {
  const h = host();
  const list = [...(h.handlers["honk.chats"] as { muted: boolean; mutedUntil?: number }[])];
  const extra = h.handlers as Record<string, unknown>;
  extra["honk.chats"] = () => list.map((c) => ({ ...c }));
  extra["honk.bot.setMuted"] = (d: unknown) => {
    const a = d as { muted: boolean; until?: number };
    list[0] = { ...list[0], muted: a.until ? false : a.muted, mutedUntil: a.until ?? 0 };
    return true;
  };
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: h });
  await app.press("id:chat-aZ3kQ9xT");
  await app.press("id:open-settings");
  await app.waitFor("id:snooze-row");
  app.onDialog(() => "静音 1 小时");
  await app.press("id:snooze-row");
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.bot.setMuted"));
  const call = app.host.calls().find((c) => c.name === "honk.bot.setMuted")?.data as { botId: string; muted: boolean; until: number };
  expect(call.botId).toBe("aZ3kQ9xT");
  expect(call.muted).toBe(false);
  expect(call.until).toBeGreaterThan(Date.now());

  // Navigate home and verify an incoming push for the snoozed bot does not pop an in-app banner.
  await app.press("id:back");
  await app.press("id:back");
  await app.waitFor("id:chat-aZ3kQ9xT");
  await app.host.send("honk.incoming", { botId: "aZ3kQ9xT", messageId: 7 });
  await app.wait(400);
  expect(app.count("id:in-app-banner")).toBe(0);
});

test("settings configures night quiet hours", async () => {
  let stored = { enabled: false, start: 23 * 60, end: 8 * 60, allowTimeSensitive: true };
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({
      "honk.dnd.get": () => stored,
      "honk.dnd.set": (d: unknown) => {
        stored = d as typeof stored;
        return stored;
      },
    }),
  });
  await app.press("id:tab-settings");
  await app.waitFor("id:dnd-row");
  app.onDialog(() => "23:00 – 08:00（放行时效性）");
  await app.press("id:dnd-row");
  await app.waitFor("text:23:00–08:00");
  expect(app.host.calls().find((c) => c.name === "honk.dnd.set")?.data).toEqual({
    enabled: true,
    start: 1380,
    end: 480,
    allowTimeSensitive: true,
  });
});

test("night quiet hours suppress active in-app banners but let timeSensitive through", async () => {
  const h = twoBots();
  const list = h.handlers["honk.chats"] as { bot: { defaultLevel: string }; last: { id: number; level: string } }[];
  list[0].bot.defaultLevel = "active";
  list[0].last.level = "active";
  list[1].bot.defaultLevel = "timeSensitive";
  list[1].last.level = "";
  const now = new Date();
  const curMin = now.getHours() * 60 + now.getMinutes();
  (h.handlers as Record<string, unknown>)["honk.dnd.get"] = () => ({
    enabled: true,
    start: (curMin - 60 + 1440) % 1440,
    end: (curMin + 60) % 1440,
    allowTimeSensitive: true,
  });

  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: h });
  await app.waitFor("id:chat-aZ3kQ9xT");

  // Active message is suppressed during quiet hours.
  await app.host.send("honk.incoming", { botId: "aZ3kQ9xT", messageId: 7 });
  await app.wait(400);
  expect(app.count("id:in-app-banner")).toBe(0);

  // Bot with defaultLevel=timeSensitive breaks through quiet hours even when message.level is empty.
  await app.host.send("honk.incoming", { botId: "cR8pL2wQ", messageId: 8 });
  await app.waitFor("id:in-app-banner");
  expect(app.texts().some((t) => t.includes("CPU 92%"))).toBe(true);
});

test("deleting the last bot while searching returns to the empty state", async () => {
  let list = [...(host().handlers["honk.chats"] as unknown[])];
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({
      "honk.chats": () => list,
      "honk.search": () => [],
      "honk.bot.delete": () => {
        list = [];
        return true;
      },
    }),
  });
  await app.waitFor("id:chat-aZ3kQ9xT");
  await app.type("id:search", "Berth");
  await app.press("id:edit");
  app.onDialog(() => "删除");
  await app.press("id:delete-aZ3kQ9xT");
  await app.waitFor("id:create-first-bot");
  expect(app.count("text:没有匹配的结果")).toBe(0);
});

test("snoozed bots are excluded from the Chats tab unread badge", async () => {
  const h = twoBots();
  const list = h.handlers["honk.chats"] as { muted: boolean; mutedUntil?: number; unread: number }[];
  list[0].muted = false;
  list[0].mutedUntil = Date.now() + 3_600_000;
  list[0].unread = 2;
  list[1].muted = false;
  list[1].mutedUntil = 0;
  list[1].unread = 3;
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: h });
  await app.waitFor("id:chat-cR8pL2wQ");
  expect(app.texts()).not.toContain("5");
  expect(app.texts()).toContain("3");
});

test("switching between Chats and Settings tabs keeps only the active tab mounted", async () => {
  const app = await open("./App.tsx", { locale: "zh-Hans-CN", host: host() });
  await app.waitFor("id:chat-aZ3kQ9xT");
  expect(app.count("id:search")).toBe(1);
  expect(app.count("id:dnd-row")).toBe(0);

  await app.press("id:tab-settings");
  await app.waitFor("id:dnd-row");
  expect(app.count("id:search")).toBe(0);

  await app.press("id:tab-chats");
  await app.waitFor("id:search");
  expect(app.count("id:dnd-row")).toBe(0);

  // Rapid tap switching settles cleanly on the final selected tab.
  await app.press("id:tab-settings");
  await app.press("id:tab-chats");
  await app.waitFor("id:search");
  expect(app.count("id:dnd-row")).toBe(0);

  // Scrubbing the floating tab bar switches tabs cleanly both ways.
  await app.drag("id:tab-chats", { x: 110, y: 0 });
  await app.waitFor("id:dnd-row");
  expect(app.count("id:search")).toBe(0);

  await app.drag("id:tab-settings", { x: -110, y: 0 });
  await app.waitFor("id:search");
  expect(app.count("id:dnd-row")).toBe(0);
});

test("creates a flat and plush Bloub bot and re-opens the editor on its style", async () => {
  const chats = [
    {
      bot: { id: "aZ3kQ9xT", name: "毛绒助手", avatar: "bloub:octopus:#0a6ed1:happy:plush", defaultLevel: "active", createdAt: 1 },
      muted: false,
      pinned: false,
      unread: 0,
      last: null,
    },
  ];
  const app = await open("./App.tsx", {
    locale: "zh-Hans-CN",
    host: host({
      "honk.chats": () => chats,
      "honk.bot.update": (d: unknown) => {
        const u = d as { botId: string; name?: string; avatar?: string; defaultLevel?: string };
        chats[0].bot = {
          ...chats[0].bot,
          name: u.name ?? chats[0].bot.name,
          avatar: u.avatar ?? chats[0].bot.avatar,
          defaultLevel: u.defaultLevel ?? chats[0].bot.defaultLevel,
        };
        return chats[0].bot;
      },
    }),
  });
  await app.waitFor("text:毛绒助手");

  // Create a Plush Bloub bot with chosen shape, colour, and expression.
  await app.press("id:new-bot");
  await app.press("id:avatar-mode-plush");
  await app.press("id:bloub-shape-cloud");
  await app.press("id:bloub-color-#f08a24");
  await app.press("id:bloub-expr-happy");
  await app.press("id:bloub-preview");
  await app.type("id:bot-name", "云端毛绒");
  await app.press("id:create-bot");
  await app.waitFor("text:bQ7mN2pR:secret-token");
  expect(app.host.calls().find((c) => c.name === "honk.bot.create")?.data).toMatchObject({
    name: "云端毛绒",
    avatar: "bloub:cloud:#f08a24:happy:plush",
    defaultLevel: "active",
  });

  // Back to Home, open the existing plush bot's settings and edit it into a flat Bloub.
  await app.press("id:done");
  await app.press("id:chat-aZ3kQ9xT");
  await app.press("id:open-settings");
  await app.press("id:edit-bot");
  await app.waitFor("id:bloub-preview");
  await app.press("id:avatar-mode-flat");
  await app.press("id:bloub-shape-triangle");
  await app.press("id:bloub-expr-surprised");
  await app.press("id:create-bot");
  await app.waitUntil(() => app.host.calls().some((c) => c.name === "honk.bot.update"));
  expect(app.host.calls().find((c) => c.name === "honk.bot.update")?.data).toMatchObject({
    botId: "aZ3kQ9xT",
    avatar: "bloub:triangle:#0a6ed1:surprised",
  });
});
