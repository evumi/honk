import { cleanup, Clipboard, openUrl, signal, Text, View } from "nsh";
import { tr } from "./i18n";
import type { Palette } from "./theme";
import { markdown, plainSpans, type Block, type Span } from "./markup";

const MAX_CACHE = 256;
const MAX_CACHE_LEN = 16_384;
const plainCache = new Map<string, Span[]>();
const markdownCache = new Map<string, Block[]>();

function cached<T>(cache: Map<string, T>, key: string, build: (k: string) => T): T {
  if (key.length > MAX_CACHE_LEN) return build(key);
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const value = build(key);
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value!);
  cache.set(key, value);
  return value;
}

/** A message body: Markdown when the message says so, else plain text with https links tapable. */
export function MessageBody(props: { body: string; markdown: boolean; p: Palette }) {
  const render = () => {
    const p = props.p;
    const text = { fontSize: 16, lineHeight: 22, color: p.text };
    if (!props.markdown) {
      const spans = cached(plainCache, props.body, plainSpans);
      // No link: one plain Text, as before.
      if (!spans.some((s) => s.href)) return <Text style={text}>{props.body}</Text>;
      return <Text style={text}>{spans.map((s) => spanView(s, p))}</Text>;
    }
    const blocks = cached(markdownCache, props.body, markdown);
    return <View style={{ gap: 6 }}>{blocks.map((b) => blockView(b, p, text))}</View>;
  };
  return <View>{render()}</View>;
}

const open = (url: string) => void openUrl(url).catch(() => {});

function spanView(s: Span, p: Palette) {
  if (!s.href && !s.bold && !s.italic && !s.code) return s.text;
  const style: Record<string, unknown> = {};
  if (s.bold) style.fontWeight = "700";
  if (s.italic) style.fontStyle = "italic";
  if (s.code) {
    style.fontFamily = "Menlo";
    style.fontSize = 14;
  }
  if (s.href) {
    style.color = p.accent;
    style.textDecorationLine = "underline";
  }
  const href = s.href;
  return (
    <Text style={style as never} onPress={href ? () => open(href) : undefined}>
      {s.text}
    </Text>
  );
}

function CodeBlock(props: { text: string; p: Palette }) {
  const copied = signal(false);
  let alive = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => {
    alive = false;
    clearTimeout(timer);
  });
  const copy = async () => {
    try {
      await Clipboard.writeText(props.text);
      if (!alive) return;
      copied.set(true);
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (alive) copied.set(false);
      }, 1500);
    } catch {
      // Clipboard unavailable; leave indicator unchanged.
    }
  };
  return (
    <View style={{ backgroundColor: props.p.pill, borderRadius: 10, padding: 10, gap: 6 }}>
      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <View
          role="button"
          accessibilityLabel={tr("复制")}
          onPress={() => void copy()}
          activeStyle={{ opacity: 0.6 }}
          style={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2, borderRadius: 6 }}
        >
          <Text style={{ fontSize: 12, fontWeight: "500", color: copied() ? props.p.good : props.p.hint }}>
            {copied() ? tr("已复制") : tr("复制")}
          </Text>
        </View>
      </View>
      <Text style={{ fontFamily: "Menlo", fontSize: 13, lineHeight: 19, color: props.p.text }}>{props.text}</Text>
    </View>
  );
}

function blockView(b: Block, p: Palette, text: Record<string, unknown>) {
  switch (b.kind) {
    case "code":
      return <CodeBlock text={b.text} p={p} />;
    case "li":
      return (
        <View style={{ flexDirection: "row", gap: 6, paddingLeft: b.level * 14 }}>
          <Text style={text as never}>{b.marker}</Text>
          <Text style={{ ...text, flex: 1 } as never}>{b.spans.map((s) => spanView(s, p))}</Text>
        </View>
      );
    default:
      return <Text style={text as never}>{b.spans.map((s) => spanView(s, p))}</Text>;
  }
}
