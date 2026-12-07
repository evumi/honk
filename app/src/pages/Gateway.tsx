import { cleanup, signal, Text, View } from "nsh";
import { AlertDialog, Input, NavPage } from "nsh/base";
import { FormBody, Row, Section } from "../components";
import { api, type Gateway, type GatewayTest, type PushRoute } from "../host";
import { loadStatus, nav, reload } from "../store";
import { palette } from "../theme";
import { tr } from "../i18n";

type Check = { state: "idle" } | { state: "checking" } | { state: "done"; result: GatewayTest };

/** Where the app sends its requests: the build's default gateway, or one the user runs. */
export function GatewayPage() {
  const p = palette;
  const current = signal<Gateway | null>(null);
  const draft = signal("");
  const keyDraft = signal("");
  const check = signal<Check>({ state: "idle" });
  const busy = signal(false);

  let alive = true;
  let dirty = false;
  let testSeq = 0;
  cleanup(() => {
    alive = false;
    testSeq++;
  });

  void api.gateway().then((g) => {
    if (!alive) return;
    current.set(g);
    if (!dirty) {
      draft.set(g.url);
      keyDraft.set(g.registerKey ?? "");
    }
  }).catch(() => {});

  const normalized = () => draft().trim();
  const key = () => keyDraft().trim();
  const urlChanged = () => current() != null && normalized() !== "" && normalized() !== current()!.url;
  const keyChanged = () => current() != null && normalized() !== "" && key() !== (current()!.registerKey ?? "");
  const changed = () => urlChanged() || keyChanged();

  const test = async () => {
    const url = normalized();
    if (!url) return;
    const seq = ++testSeq;
    check.set({ state: "checking" });
    try {
      const result = await api.testGateway(url);
      if (!alive || seq !== testSeq) return;
      check.set({ state: "done", result });
    } catch (e) {
      if (!alive || seq !== testSeq) return;
      check.set({ state: "done", result: { ok: false, error: String((e as Error)?.message ?? e) } });
    }
  };

  const confirmSwitch = async (target: string) => {
    const { action } = await AlertDialog.show({
      title: tr("切换网关？"),
      description: tr("改用 {url}。这台设备会在新网关上重新注册，当前的 Bot 和消息会从这台设备上清除；它们在原网关上仍然保留。", { url: target }),
      actions: [{ id: "cancel", label: tr("取消"), role: "cancel" }, { id: "ok", label: tr("切换"), role: "destructive" }],
    });
    return action === "ok";
  };

  const apply = async (url: string | null, registerKey?: string) => {
    busy.set(true);
    try {
      await api.setGateway(url, registerKey);
      await Promise.all([reload(), loadStatus()]);
      if (alive) nav.setRoutes([{ name: "home" }]);
    } catch (e) {
      if (alive) {
        await AlertDialog.show({ title: tr("切换失败"), description: String((e as Error)?.message ?? e), actions: [{ id: "ok", label: tr("好") }] });
      }
    } finally {
      if (alive) busy.set(false);
    }
  };

  const save = async () => {
    if (!changed() || busy() || check().state === "checking") return;
    // Check first, so a typo never wipes the device.
    await test();
    if (!alive) return;
    const c = check();
    if (c.state !== "done" || !c.result.ok) return;
    if (c.result.registerKeyRequired && !key()) return;
    // The same gateway (after host normalization) with another register key clears nothing: no question.
    const targetUrl = c.result.url ?? normalized();
    const urlActuallyChanged = current() != null && targetUrl !== current()!.url;
    if (urlActuallyChanged) {
      const ok = await confirmSwitch(targetUrl);
      if (!alive || !ok) return;
    }
    await apply(normalized(), key());
  };

  const restore = async () => {
    const g = current();
    if (!g || !g.custom || busy()) return;
    const ok = await confirmSwitch(g.defaultURL);
    if (!alive || !ok) return;
    await apply(null);
  };

  const routeLabel = (r: PushRoute) => (r === "direct" ? tr("直连") : r === "relay" ? tr("经中继") : tr("关闭"));

  /** The push mode per platform of the gateway that was just tested (none for one that does not say). */
  const pushRoutes = () => {
    const c = check();
    return c.state === "done" && c.result.ok ? c.result.push : undefined;
  };
  const anyOff = () => pushRoutes()?.ios === "off" || pushRoutes()?.android === "off";

  const status = () => {
    const c = check();
    if (c.state === "checking") return { text: tr("正在连接…"), color: p().hint };
    if (c.state === "done" && c.result.ok) {
      const text = tr("连接正常 · 网关版本 {version}", { version: c.result.version || tr("未知") });
      if (c.result.registerKeyRequired && !key()) return { text: `${text} · ${tr("需要注册口令")}`, color: p().destructive };
      return { text, color: p().good };
    }
    if (c.state === "done") return { text: c.result.error ?? tr("无法连接"), color: p().destructive };
    return null;
  };

  return (
    <NavPage headerVisible={false} testID="gateway-page">
      <FormBody
        p={p()}
        title={tr("网关")}
        onBack={() => nav.pop()}
        footer={
          <View
            testID="save-gateway"
            role="button"
            onPress={() => void save()}
            activeStyle={{ opacity: 0.85 }}
            style={{
              height: 52, borderRadius: 14, alignItems: "center", justifyContent: "center",
              backgroundColor: changed() && !busy() ? p().accent : p().pill,
            }}
          >
            <Text style={{ fontSize: 17, fontWeight: "600", color: changed() && !busy() ? "#ffffff" : p().hint }}>
              {busy() ? tr("切换中…") : tr("保存并切换")}
            </Text>
          </View>
        }
      >
        <View style={{ gap: 22, paddingTop: 16 }}>
          <Section
            title={tr("网关地址")}
            p={p()}
            footer={tr("自己部署了 Honk 网关时，填它的地址，例如 https://honk.example.com/。只填域名时默认使用 https。")}
          >
            <View style={{ height: 48, paddingLeft: 16, paddingRight: 16, justifyContent: "center" }}>
              <Input
                testID="gateway-url"
                value={draft()}
                onChange={({ value }) => {
                  dirty = true;
                  testSeq++;
                  draft.set(value);
                  check.set({ state: "idle" });
                }}
                onSubmit={() => void test()}
                placeholder="https://honk.example.com/"
                keyboardType="url"
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="go"
                style={{ fontSize: 16, color: p().text }}
              />
            </View>
            <Row p={p()} label={tr("测试连接")} color={p().accent} onPress={() => void test()} testID="test-gateway" />
            <If when={status()}>
              {(s) => (
                <View style={{ minHeight: 44, paddingLeft: 16, paddingRight: 16, flexDirection: "row", alignItems: "center", gap: 8, borderTopWidth: 0.5, borderTopColor: p().separator }}>
                  <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: s().color }} />
                  <Text testID="gateway-status" style={{ flex: 1, fontSize: 15, color: s().color }}>{s().text}</Text>
                </View>
              )}
            </If>
            <If when={pushRoutes()}>
              {(r) => (
                <View style={{ paddingTop: 10, paddingBottom: 10, paddingLeft: 16, paddingRight: 16, gap: 6, borderTopWidth: 0.5, borderTopColor: p().separator }}>
                  <Text testID="gateway-push-ios" style={{ fontSize: 15, color: r().ios === "off" ? p().destructive : p().hint }}>
                    {tr("iOS 推送：{mode}", { mode: routeLabel(r().ios) })}
                  </Text>
                  <Text testID="gateway-push-android" style={{ fontSize: 15, color: r().android === "off" ? p().destructive : p().hint }}>
                    {tr("Android 推送：{mode}", { mode: routeLabel(r().android) })}
                  </Text>
                  <If when={anyOff()}>
                    <Text testID="gateway-push-off" style={{ fontSize: 15, color: p().destructive }}>
                      {tr("推送关闭的平台，只能在打开 App 时收到通知。")}
                    </Text>
                  </If>
                </View>
              )}
            </If>
          </Section>

          <Section
            title={tr("注册口令")}
            p={p()}
            footer={tr("网关设置了注册口令（HONK_REGISTER_KEY）时，填在这里，注册这台设备时会带上；没有就留空。")}
          >
            <View style={{ height: 48, paddingLeft: 16, paddingRight: 16, justifyContent: "center" }}>
              <Input
                testID="register-key"
                value={keyDraft()}
                onChange={({ value }) => {
                  dirty = true;
                  keyDraft.set(value);
                }}
                placeholder={tr("可选")}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="done"
                style={{ fontSize: 16, color: p().text }}
              />
            </View>
          </Section>

          <Section title={tr("当前")} p={p()} footer={tr("切换后这台设备会在新网关上重新注册，本机的 Bot 和消息会被清除。")}>
            <Row p={p()} first label={current()?.url ?? "…"} value={current()?.custom ? tr("自定义") : tr("默认")} />
            <If when={current()?.custom}>
              <Row p={p()} label={tr("恢复默认网关")} color={p().destructive} onPress={() => void restore()} testID="restore-gateway" />
            </If>
          </Section>
        </View>
      </FormBody>
    </NavPage>
  );
}
