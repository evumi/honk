import { createNavStack } from "nsh/base";
import { signal } from "nsh";
import { api, on, type BotId, type Chat, type GroupDevice, type QuietHours, type Status } from "./host";
import { reuse } from "./stable";

export type Route =
  | { name: "home" }
  /** `messageId`: open scrolled to that message (a search result). */
  | { name: "chat"; botId: BotId; messageId?: number }
  | { name: "newBot"; botId?: BotId }
  | { name: "botCreated"; botId: BotId; token: string; botName: string; avatar: string }
  | { name: "botSettings"; botId: BotId }
  | { name: "gateway" }
  | { name: "addDevice" }
  | { name: "pair" };

export const nav = createNavStack<Route>([{ name: "home" }]);

export const chats = signal<Chat[]>([]);
export const status = signal<Status | null>(null);
/** Device-local quiet hours (null until fetched). */
export const dnd = signal<QuietHours | null>(null);
/** Reactive clock bumped on chat reload and at the next snooze expiration so snooze badges clear automatically. */
export const snoozeNow = signal(Date.now());
/** Bumped whenever the host says the store changed; pages reload on it. */
export const version = signal(0);

let reloadSeq = 0;
let latestReload: Promise<void> = Promise.resolve();
let devicesSeq = 0;
let statusSeq = 0;
let dndSeq = 0;
let dndSettled = false;
let latestDnd: Promise<void> | null = null;
let snoozeTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleSnoozeTick(list: Chat[]) {
  clearTimeout(snoozeTimer);
  snoozeTimer = undefined;
  const now = Date.now();
  let next = Infinity;
  for (const c of list) {
    if ((c.mutedUntil ?? 0) > now && c.mutedUntil < next) next = c.mutedUntil;
  }
  if (next < Infinity) {
    // Cap at 32-bit signed setTimeout max; re-checks on wake if still in the future.
    const delay = Math.min(2_147_483_647, Math.max(100, next - now + 50));
    snoozeTimer = setTimeout(() => {
      snoozeNow.set(Date.now());
      scheduleSnoozeTick(chats());
    }, delay);
  }
}

export function reload(): Promise<void> {
  const seq = ++reloadSeq;
  const run = (async () => {
    try {
      const next = await api.chats();
      if (seq !== reloadSeq) return;
      const reused = reuse(chats(), next, (c) => c.bot.id);
      chats.set(reused);
      snoozeNow.set(Date.now());
      scheduleSnoozeTick(reused);
    } catch (e) {
      if (seq !== reloadSeq) return;
      console.error("chats", e);
    }
    version.update((v) => v + 1);
  })();
  latestReload = run;
  return run.then(async () => {
    while (latestReload !== run && seq !== reloadSeq) {
      const tail = latestReload;
      await tail;
      if (tail === latestReload) break;
    }
  });
}

/** The devices of this phone's group; empty until loaded, and for a gateway without device groups. */
export const devices = signal<GroupDevice[]>([]);

export async function loadDevices() {
  const seq = ++devicesSeq;
  try {
    const next = await api.devices();
    if (seq !== devicesSeq) return;
    devices.set(reuse(devices(), next, (d) => d.id));
  } catch (e) {
    if (seq !== devicesSeq) return;
    devices.set([]);
    console.error("devices", e);
  }
}

export async function loadStatus() {
  const seq = ++statusSeq;
  try {
    const next = await api.status();
    if (seq !== statusSeq) return;
    status.set(next);
  } catch (e) {
    if (seq !== statusSeq) return;
    console.error("status", e);
  }
}

export function loadDnd(): Promise<void> {
  const seq = ++dndSeq;
  const run = (async () => {
    try {
      const next = await api.dnd();
      if (seq !== dndSeq) return;
      dnd.set(next);
    } catch {
      // Hosts or mocks without honk.dnd.get leave quiet hours unset.
    } finally {
      if (seq === dndSeq) dndSettled = true;
    }
  })();
  latestDnd = run;
  return run;
}

/** Ensures the initial quiet hours read has settled before evaluating foreground DND. */
export async function ensureDnd(): Promise<void> {
  if (dnd() !== null) return;
  if (latestDnd) await latestDnd;
  else if (!dndSettled) await loadDnd();
}

export function chatOf(botId: BotId): Chat | undefined {
  return chats().find((c) => c.bot.id === botId);
}

let started = false;

/** Loads the first data and follows host events. Returns a teardown function. */
export function start(): () => void {
  if (started) return () => {};
  started = true;
  const offChanged = on("honk.changed", () => {
    void reload();
    void loadDnd();
  });
  const offOpen = on("honk.open", (payload) => {
    const raw = (payload as { botId?: unknown } | null)?.botId;
    const botId = raw == null ? "" : String(raw);
    if (!botId) return;
    const top = nav.routes()[nav.routes().length - 1];
    if (top?.name === "chat" && top.botId === botId) return;
    nav.setRoutes([{ name: "home" }, { name: "chat", botId }]);
  });
  void reload();
  void loadStatus();
  void loadDnd();
  return () => {
    started = false;
    offChanged();
    offOpen();
    clearTimeout(snoozeTimer);
    snoozeTimer = undefined;
  };
}
