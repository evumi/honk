import { AlertDialog } from "nsh/base";
import { api, type BotId, type Chat, type QuietHours } from "./host";
import { dnd, reload } from "./store";
import { tr } from "./i18n";

export const DEFAULT_DND: QuietHours = {
  enabled: false,
  start: 23 * 60,
  end: 8 * 60,
  allowTimeSensitive: true,
};

export function isSnoozed(chat: Chat | undefined, now = Date.now()): boolean {
  return !!chat && (chat.mutedUntil ?? 0) > now;
}

export function isEffectivelyMuted(chat: Chat | undefined, now = Date.now()): boolean {
  return !!chat && (chat.muted || isSnoozed(chat, now));
}

export function isQuietHoursActive(q: QuietHours | null | undefined, level: string, now = Date.now()): boolean {
  if (!q || !q.enabled) return false;
  if (q.allowTimeSensitive && level === "timeSensitive") return false;
  const start = ((q.start % 1440) + 1440) % 1440;
  const end = ((q.end % 1440) + 1440) % 1440;
  if (start === end) return false;
  const d = new Date(now);
  const minute = d.getHours() * 60 + d.getMinutes();
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

export function snoozeRowValue(chat: Chat | undefined, now = Date.now()): string {
  if (chat?.muted) return tr("已永久静音");
  return snoozeLabel(chat?.mutedUntil ?? 0, now);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatMinute(m: number): string {
  const norm = ((m % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(norm / 60))}:${pad2(norm % 60)}`;
}

export function snoozeLabel(until: number, now = Date.now()): string {
  if (!until || until <= now) return tr("已关闭");
  const d = new Date(until);
  const t = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const cur = new Date(now);
  const sameDay = d.getFullYear() === cur.getFullYear() && d.getMonth() === cur.getMonth() && d.getDate() === cur.getDate();
  return sameDay ? tr("静音至 {time}", { time: t }) : tr("静音至明日 {time}", { time: t });
}

export function nextMorningEight(now = Date.now()): number {
  const d = new Date(now);
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 8, 0, 0, 0);
  if (target.getTime() <= now) target.setDate(target.getDate() + 1);
  return target.getTime();
}

/** Shows the temporary snooze picker for one bot; resolves true when changed. */
export async function chooseSnooze(botId: BotId, chat: Chat | undefined): Promise<boolean> {
  const active = isEffectivelyMuted(chat);
  const actions: { id: string; label: string; role?: "cancel" | "destructive" }[] = [
    { id: "1h", label: tr("静音 1 小时") },
    { id: "8h", label: tr("静音 8 小时") },
    { id: "morning", label: tr("静音到明早 8:00") },
  ];
  if (!chat?.muted) actions.push({ id: "forever", label: tr("永久静音") });
  if (active) actions.push({ id: "unmute", label: tr("恢复提醒") });
  actions.push({ id: "cancel", label: tr("取消"), role: "cancel" });

  const { action } = await AlertDialog.show({
    title: tr("临时免打扰"),
    presentation: "actionSheet",
    actions,
  });
  if (!action || action === "cancel") return false;
  const now = Date.now();
  try {
    if (action === "1h") await api.setMuted(botId, false, now + 3_600_000);
    else if (action === "8h") await api.setMuted(botId, false, now + 8 * 3_600_000);
    else if (action === "morning") await api.setMuted(botId, false, nextMorningEight(now));
    else if (action === "forever") await api.setMuted(botId, true, 0);
    else if (action === "unmute") await api.setMuted(botId, false, 0);
    await reload();
    return true;
  } catch (e) {
    await AlertDialog.show({
      title: tr("无法更改"),
      description: String((e as Error)?.message ?? e),
      actions: [{ id: "ok", label: tr("好") }],
    });
    return false;
  }
}

export function dndLabel(q: QuietHours): string {
  if (!q.enabled) return tr("已关闭");
  const range = `${formatMinute(q.start)}–${formatMinute(q.end)}`;
  return q.allowTimeSensitive ? range : tr("{range} · 全静音", { range });
}

const DND_PRESETS: { id: string; label: () => string; value: QuietHours }[] = [
  { id: "off", label: () => tr("关闭勿扰"), value: { enabled: false, start: 23 * 60, end: 8 * 60, allowTimeSensitive: true } },
  { id: "23-8-ts", label: () => tr("23:00 – 08:00（放行时效性）"), value: { enabled: true, start: 23 * 60, end: 8 * 60, allowTimeSensitive: true } },
  { id: "22-7-ts", label: () => tr("22:00 – 07:00（放行时效性）"), value: { enabled: true, start: 22 * 60, end: 7 * 60, allowTimeSensitive: true } },
  { id: "23-8-all", label: () => tr("23:00 – 08:00（全部静音）"), value: { enabled: true, start: 23 * 60, end: 8 * 60, allowTimeSensitive: false } },
];

/** Lets the user pick device-local night Do Not Disturb hours. */
export async function chooseDnd(current: QuietHours): Promise<QuietHours> {
  const { action } = await AlertDialog.show({
    title: tr("夜间勿扰"),
    description: tr("在勿扰时段内，本机收到的通知会静默投递，不响铃不亮屏。"),
    presentation: "actionSheet",
    actions: [...DND_PRESETS.map((p) => ({ id: p.id, label: p.label() })), { id: "cancel", label: tr("取消"), role: "cancel" as const }],
  });
  const picked = DND_PRESETS.find((p) => p.id === action);
  if (!picked) return current;
  try {
    const saved = await api.setDnd(picked.value);
    dnd.set(saved);
    return saved;
  } catch (e) {
    await AlertDialog.show({
      title: tr("无法更改"),
      description: String((e as Error)?.message ?? e),
      actions: [{ id: "ok", label: tr("好") }],
    });
    return current;
  }
}
