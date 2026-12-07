package hooks

import (
	"errors"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/evumi/honk/gateway/internal/widget"
)

// Sample payloads follow the upstream documentation. Fetched while writing:
// Alertmanager (prometheus.io webhook_config, version 4 field list), Grafana
// (webhook contact point), Bark (URL forms and JSON fields). Written from
// knowledge of the upstream formats, not fetched: Slack incoming webhooks
// (the docs page redirected), GitHub workflow_run/release/push payloads
// (only the issues section of the page was readable), Bark's level values.

const amFiring = `{
  "version": "4",
  "groupKey": "{}:{alertname=\"HighCPU\"}",
  "truncatedAlerts": 0,
  "status": "firing",
  "receiver": "honk",
  "groupLabels": {"alertname": "HighCPU"},
  "commonLabels": {"alertname": "HighCPU", "severity": "critical"},
  "commonAnnotations": {"summary": "CPU above 90%"},
  "externalURL": "https://alertmanager.example.com",
  "alerts": [
    {"status": "firing", "labels": {"alertname": "HighCPU", "instance": "web-1:9100", "severity": "critical"},
     "annotations": {"summary": "CPU above 90%"}, "startsAt": "2026-01-02T03:04:05Z", "endsAt": "0001-01-01T00:00:00Z",
     "generatorURL": "https://prometheus.example.com/graph?g0.expr=up", "fingerprint": "a1b2c3"},
    {"status": "firing", "labels": {"alertname": "HighCPU", "instance": "web-2:9100"},
     "annotations": {}, "startsAt": "2026-01-02T03:04:05Z", "endsAt": "0001-01-01T00:00:00Z",
     "generatorURL": "https://prometheus.example.com/graph", "fingerprint": "d4e5f6"}
  ]
}`

const grafanaOne = `{
  "receiver": "honk",
  "status": "firing",
  "orgId": 1,
  "alerts": [{
    "status": "firing",
    "labels": {"alertname": "DiskFull", "grafana_folder": "Infra"},
    "annotations": {"summary": "Disk almost full"},
    "startsAt": "2026-01-02T03:04:05Z", "endsAt": "0001-01-01T00:00:00Z",
    "generatorURL": "https://grafana.example.com/alerting/grafana/x/view",
    "fingerprint": "9f8e7d6c5b4a",
    "silenceURL": "https://grafana.example.com/alerting/silence/new",
    "dashboardURL": "https://grafana.example.com/d/abc", "panelURL": "https://grafana.example.com/d/abc?viewPanel=2",
    "values": {"B": 93.5, "C": 1}
  }],
  "groupLabels": {}, "commonLabels": {"alertname": "DiskFull"}, "commonAnnotations": {},
  "externalURL": "https://grafana.example.com/", "version": "1", "groupKey": "{}:{}",
  "truncatedAlerts": 0, "title": "[FIRING:1]  (DiskFull Infra)", "state": "alerting", "message": "**Firing**\n\nDisk almost full"
}`

func TestHooks(t *testing.T) {
	gh := func(event string) http.Header { return http.Header{"X-Github-Event": {event}} }
	tests := []struct {
		name   string
		kind   string
		body   string
		query  string
		header http.Header
		rest   []string
		want   map[string]string // exact values
		has    map[string]string // substrings
		absent []string
		err    error
	}{
		{name: "slack text", kind: "slack", body: `{"text":"Deploy <https://ci.example.com/1|#1> done &amp; green"}`,
			want: map[string]string{"body": "Deploy #1 done & green"}, absent: []string{"title"}},
		{name: "slack attachment", kind: "slack",
			body: `{"text":"Build finished","attachments":[{"fallback":"fb","color":"#36a64f","pretext":"Pre","title":"Build 42","title_link":"https://ci.example.com/42","text":"All good","fields":[{"title":"Branch","value":"main","short":true}],"footer":"CI","ts":123}]}`,
			want: map[string]string{"title": "Build 42", "url": "https://ci.example.com/42", "body": "Build finished\nPre\nAll good\nBranch: main"}},
		{name: "slack blocks", kind: "slack", body: `{"blocks":[{"type":"section","text":{"type":"mrkdwn","text":"Hello *world*"}},{"type":"divider"}]}`,
			want: map[string]string{"body": "Hello *world*"}},
		{name: "slack legacy form", kind: "slack", body: "payload=" + url.QueryEscape(`{"text":"hi"}`), want: map[string]string{"body": "hi"}},
		{name: "slack empty", kind: "slack", body: `{}`, err: ErrIgnored},
		{name: "slack bad json", kind: "slack", body: `nope`, err: errAny},

		{name: "alertmanager firing", kind: "alertmanager", body: amFiring,
			want: map[string]string{"title": "[FIRING:2] HighCPU", "level": "timeSensitive", "group": "honk", "url": "https://prometheus.example.com/graph?g0.expr=up"},
			has:  map[string]string{"body": "• CPU above 90% (web-1:9100)", "id": "am-", "html": "FIRING 2"}},
		{name: "alertmanager resolved", kind: "alertmanager",
			body: strings.NewReplacer(`"status": "firing"`, `"status": "resolved"`).Replace(amFiring),
			want: map[string]string{"title": "[RESOLVED] HighCPU", "level": "passive"}, has: map[string]string{"html": "RESOLVED"}},
		{name: "alertmanager override level", kind: "alertmanager", body: amFiring, query: "level=passive",
			want: map[string]string{"level": "passive"}},
		{name: "alertmanager no alerts", kind: "alertmanager", body: `{"version":"4","status":"firing","alerts":[]}`, err: ErrIgnored},

		{name: "grafana", kind: "grafana", body: grafanaOne,
			want: map[string]string{"id": "gf-9f8e7d6c5b4a", "title": "[FIRING:1]  (DiskFull Infra)", "level": "active", "url": "https://grafana.example.com/d/abc?viewPanel=2"},
			has:  map[string]string{"body": "Disk almost full"}},

		{name: "github workflow failure", kind: "github", header: gh("workflow_run"),
			body: `{"action":"completed","workflow_run":{"id":10,"workflow_id":77,"name":"CI","display_title":"Fix build","status":"completed","conclusion":"failure","html_url":"https://github.com/o/r/actions/runs/10","head_branch":"main","run_number":42},"repository":{"full_name":"o/r","html_url":"https://github.com/o/r"},"sender":{"login":"octocat"}}`,
			want: map[string]string{"title": "CI: failure", "level": "timeSensitive", "url": "https://github.com/o/r/actions/runs/10", "group": "o/r", "body": "o/r #42 on main\nFix build"},
			has:  map[string]string{"id": "gh-wf-", "html": "FAILURE"}},
		{name: "github workflow running", kind: "github", header: gh("workflow_run"),
			body: `{"action":"in_progress","workflow_run":{"workflow_id":77,"name":"CI","status":"in_progress","conclusion":null,"html_url":"https://github.com/o/r/actions/runs/10","head_branch":"main","run_number":42},"repository":{"full_name":"o/r"}}`,
			want: map[string]string{"title": "CI: in_progress", "level": "passive"}, has: map[string]string{"html": "IN_PROGRESS"}},
		{name: "github release", kind: "github", header: gh("release"),
			body: `{"action":"published","release":{"tag_name":"v1.2.0","name":"Honk 1.2","html_url":"https://github.com/o/r/releases/tag/v1.2.0","body":"Notes","prerelease":false},"repository":{"full_name":"o/r"}}`,
			want: map[string]string{"title": "o/r Honk 1.2 published", "body": "Notes", "copy": "v1.2.0", "url": "https://github.com/o/r/releases/tag/v1.2.0"},
			has:  map[string]string{"html": "RELEASE"}},
		{name: "github issues", kind: "github", header: gh("issues"),
			body: `{"action":"opened","issue":{"number":7,"title":"It breaks","html_url":"https://github.com/o/r/issues/7","user":{"login":"alice"}},"repository":{"full_name":"o/r"},"sender":{"login":"alice"}}`,
			want: map[string]string{"title": "o/r issue #7 opened", "body": "It breaks (by alice)", "url": "https://github.com/o/r/issues/7"},
			has:  map[string]string{"html": "ISSUE OPENED"}},
		{name: "github push", kind: "github", header: gh("push"),
			body: `{"ref":"refs/heads/main","compare":"https://github.com/o/r/compare/a...b","commits":[{"message":"one"},{"message":"two"}],"pusher":{"name":"alice"},"head_commit":{"message":"two\n\nmore"},"repository":{"full_name":"o/r"}}`,
			want: map[string]string{"title": "o/r: 2 commit(s) to main", "body": "by alice\ntwo", "url": "https://github.com/o/r/compare/a...b"},
			has:  map[string]string{"html": "PUSH"}},
		{name: "github ping", kind: "github", header: gh("ping"), body: `{"zen":"x"}`, err: ErrIgnored},
		{name: "github other", kind: "github", header: gh("star"), body: `{"action":"created","repository":{"full_name":"o/r"},"sender":{"login":"bob"}}`,
			want: map[string]string{"title": "o/r star created", "body": "star event by bob"}},
		{name: "github no event", kind: "github", body: `{}`, err: errAny},

		{name: "sentry issue error", kind: "sentry",
			body: `{"action":"created","data":{"issue":{"id":"991","shortId":"API-42","title":"NullPointerException","culprit":"checkout.go:88","level":"error","count":"17","permalink":"https://sentry.io/issues/991","project":{"slug":"api","name":"API"}}}}`,
			want: map[string]string{"title": "[api] NullPointerException", "level": "timeSensitive", "group": "api", "url": "https://sentry.io/issues/991"},
			has:  map[string]string{"id": "sentry-", "body": "checkout.go:88", "html": "ERROR"}},
		{name: "sentry resolved", kind: "sentry",
			body: `{"action":"resolved","data":{"issue":{"id":"991","title":"NullPointerException","level":"error","project":{"slug":"api"}}}}`,
			want: map[string]string{"level": "passive"}, has: map[string]string{"title": "[RESOLVED]", "html": "RESOLVED"}},
		{name: "sentry empty", kind: "sentry", body: `{}`, err: ErrIgnored},

		{name: "uptimekuma down", kind: "uptimekuma",
			body: `{"heartbeat":{"monitorID":12,"status":0,"time":"2026-01-02 03:04:05","msg":"502 Bad Gateway","ping":142},"monitor":{"id":12,"name":"API","url":"https://api.example.com/health"}}`,
			want: map[string]string{"id": "uk-12", "title": "[DOWN] API", "body": "502 Bad Gateway", "level": "timeSensitive", "url": "https://api.example.com/health"},
			has:  map[string]string{"html": "142 ms"}},
		{name: "uptimekuma up", kind: "uptimekuma",
			body: `{"heartbeat":{"monitorID":12,"status":1,"msg":"200 OK","ping":28},"monitor":{"id":12,"name":"API"}}`,
			want: map[string]string{"id": "uk-12", "title": "[UP] API", "level": "passive"},
			has:  map[string]string{"html": "UP"}},
		{name: "uptimekuma empty", kind: "uptimekuma", body: `{}`, err: ErrIgnored},

		{name: "gitlab pipeline failed", kind: "gitlab",
			body: `{"object_kind":"pipeline","object_attributes":{"id":501,"ref":"main","status":"failed","duration":94},"project":{"path_with_namespace":"team/web","web_url":"https://gitlab.example/team/web"},"user":{"username":"alice"},"commit":{"message":"fix cache\n\ndetails"}}`,
			want: map[string]string{"title": "team/web pipeline: failed", "level": "timeSensitive", "group": "team/web", "url": "https://gitlab.example/team/web/-/pipelines/501"},
			has:  map[string]string{"id": "gl-pipe-", "body": "fix cache", "html": "PIPELINE FAILED"}},
		{name: "gitlab mr merged", kind: "gitlab",
			body: `{"object_kind":"merge_request","object_attributes":{"iid":19,"title":"Add dark mode","action":"merge","url":"https://gitlab.example/team/web/-/merge_requests/19","source_branch":"feat/dark","target_branch":"main"},"project":{"path_with_namespace":"team/web"},"user":{"username":"bob"}}`,
			want: map[string]string{"title": "team/web MR !19 merge", "level": "passive", "url": "https://gitlab.example/team/web/-/merge_requests/19"},
			has:  map[string]string{"id": "gl-merge_request-", "html": "MR MERGE"}},
		{name: "gitlab missing kind", kind: "gitlab", body: `{}`, err: errAny},

		{name: "stripe invoice failed", kind: "stripe",
			body: `{"id":"evt_1","type":"invoice.payment_failed","livemode":true,"data":{"object":{"id":"in_99","amount_due":4900,"currency":"usd","status":"open","customer_email":"alice@example.com","hosted_invoice_url":"https://invoice.stripe.com/i/99","last_payment_error":{"message":"Card declined"}}}}`,
			want: map[string]string{"title": "Stripe: invoice.payment_failed (USD 49.00)", "level": "timeSensitive", "group": "stripe", "copy": "in_99", "url": "https://invoice.stripe.com/i/99"},
			has:  map[string]string{"id": "stripe-", "body": "Card declined", "html": "USD 49.00"}},
		{name: "stripe jpy succeeded", kind: "stripe",
			body: `{"id":"evt_2","type":"payment_intent.succeeded","livemode":false,"data":{"object":{"id":"pi_1","amount":1500,"currency":"jpy","status":"succeeded","receipt_email":"ken@example.com"}}}`,
			want: map[string]string{"title": "Stripe: payment_intent.succeeded (JPY 1500)", "level": "active"},
			has:  map[string]string{"html": "TEST"}},
		{name: "stripe missing type", kind: "stripe", body: `{}`, err: errAny},

		{name: "bark body", kind: "bark", rest: []string{"KEY", "hello world"}, want: map[string]string{"body": "hello world"}, absent: []string{"title"}},
		{name: "bark title body", kind: "bark", rest: []string{"KEY", "Title", "Body"}, want: map[string]string{"title": "Title", "body": "Body"}},
		{name: "bark subtitle", kind: "bark", rest: []string{"KEY", "T", "S", "B"}, query: "level=critical&group=g&url=https://x.example&copy=c&icon=https://i.example/a.png",
			want: map[string]string{"title": "T · S", "body": "B", "level": "timeSensitive", "group": "g", "url": "https://x.example", "copy": "c", "icon": "https://i.example/a.png"}},
		{name: "bark push json", kind: "bark", rest: []string{"push"},
			body: `{"title":"Hi","body":"There","badge":1,"sound":"minuet","icon":"https://i.example/a.png","group":"test","url":"https://bark.day.app","device_key":"abc","level":"timeSensitive"}`,
			want: map[string]string{"title": "Hi", "body": "There", "group": "test", "level": "timeSensitive", "url": "https://bark.day.app"}},
		{name: "bark form", kind: "bark", rest: []string{"push"}, body: "title=A&body=B&group=C", want: map[string]string{"title": "A", "body": "B", "group": "C"}},
		{name: "bark empty", kind: "bark", rest: []string{"KEY"}, err: ErrIgnored},
		{name: "bark too long", kind: "bark", rest: []string{"K", "a", "b", "c", "d"}, err: errAny},

		{name: "json paths", kind: "json", body: `{"alert":{"name":"disk","n":3,"ok":false,"tags":["a","b"]},"message":"full","items":[{"t":"x"}]}`,
			query: "title=$.alert.name&body=$.message&group=ci&id=$.items[0].t&level=$.missing",
			want:  map[string]string{"title": "disk", "body": "full", "group": "ci", "id": "x"}, absent: []string{"level"}},
		{name: "json default body", kind: "json", body: "{\n \"a\": 1\n}", query: "title=Hello", want: map[string]string{"title": "Hello", "body": `{"a":1}`}},
		{name: "json number and array", kind: "json", body: `{"n":3,"tags":["a","b"],"l":[{"x":1}]}`, query: "title=$.n&body=$.tags&copy=$.l.0.x",
			want: map[string]string{"title": "3", "body": `["a","b"]`, "copy": "1"}},

		{name: "unknown", kind: "nope", body: `{}`, err: ErrUnknown},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			q, _ := url.ParseQuery(tc.query)
			h := tc.header
			if h == nil {
				h = http.Header{}
			}
			got, err := Convert(tc.kind, Request{Body: []byte(tc.body), Query: q, Header: h, Rest: tc.rest})
			if tc.err != nil {
				if err == nil || (tc.err != errAny && !errors.Is(err, tc.err)) {
					t.Fatalf("err = %v, want %v", err, tc.err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			for k, v := range tc.want {
				if got.Get(k) != v {
					t.Errorf("%s = %q, want %q", k, got.Get(k), v)
				}
			}
			for k, v := range tc.has {
				if !strings.Contains(got.Get(k), v) {
					t.Errorf("%s = %q, want it to contain %q", k, got.Get(k), v)
				}
			}
			for _, k := range tc.absent {
				if got.Get(k) != "" {
					t.Errorf("%s = %q, want empty", k, got.Get(k))
				}
			}
			if got.Get("body") == "" {
				t.Error("body is empty")
			}
			// Whatever a hook builds as a card must pass the whitelist untouched.
			if h := got.Get("html"); h != "" {
				rp, err := widget.Inspect(h)
				if err != nil || len(rp.Removed) != 0 {
					t.Errorf("card rejected: err=%v removed=%v", err, rp.Removed)
				}
			}
		})
	}
}

var errAny = errors.New("any error")

func TestAlertIDIsStable(t *testing.T) {
	firing, _ := Convert("alertmanager", Request{Body: []byte(amFiring), Query: url.Values{}})
	resolved, _ := Convert("alertmanager", Request{Body: []byte(strings.ReplaceAll(amFiring, `"firing"`, `"resolved"`)), Query: url.Values{}})
	if firing.Get("id") == "" || firing.Get("id") != resolved.Get("id") || len(firing.Get("id")) > 128 {
		t.Errorf("ids %q %q", firing.Get("id"), resolved.Get("id"))
	}
}

func TestStatusCardEscapesAndFits(t *testing.T) {
	items := []string{`<img src=x onerror=alert(1)>`, strings.Repeat("long ", 100), "a", "b", "c"}
	card := StatusCard(false, 5, `<script>x</script> title`, items, "https://e.example/?a=1&b=2")
	rp, err := widget.Inspect(card)
	if err != nil || len(rp.Removed) != 0 || strings.Contains(card, "<img") || strings.Contains(card, "<script") {
		t.Fatalf("card: err=%v removed=%v\n%s", err, rp.Removed, card)
	}
	if rp.Compressed > widget.MaxCompressed {
		t.Errorf("compressed %d", rp.Compressed)
	}
}

func TestLookup(t *testing.T) {
	doc := map[string]any{"a": map[string]any{"b": []any{"x", map[string]any{"c": "y"}}}}
	for path, want := range map[string]string{"$.a.b[0]": "x", "$.a.b[1].c": "y", "$.a.b.1.c": "y", "$.a.z": "", "$.a.b[9]": "", "$bad": "", "x": ""} {
		if got := Lookup(doc, path); got != want {
			t.Errorf("Lookup(%q) = %q, want %q", path, got, want)
		}
	}
}

func TestExtraHookEdgeCases(t *testing.T) {
	// Stripe invoice.payment_failed prefers amount_due over amount_paid=0.
	stripeFail := `{"id":"evt_1","type":"invoice.payment_failed","livemode":true,"data":{"object":{"id":"in_1","amount_paid":0,"amount_due":4900,"currency":"usd","status":"open","customer_email":"a@b.c"}}}`
	got, err := Convert("stripe", Request{Body: []byte(stripeFail), Query: url.Values{}, Header: http.Header{}})
	if err != nil {
		t.Fatalf("stripe fail: %v", err)
	}
	if !strings.Contains(got.Get("title"), "USD 49.00") || strings.Contains(got.Get("title"), "USD 0.00") {
		t.Errorf("stripe invoice.payment_failed title = %q, want USD 49.00", got.Get("title"))
	}

	// Stripe 3-decimal currency (KWD).
	stripeKWD := `{"id":"evt_2","type":"invoice.paid","livemode":true,"data":{"object":{"id":"in_2","amount_paid":12345,"currency":"kwd","status":"paid"}}}`
	got, err = Convert("stripe", Request{Body: []byte(stripeKWD), Query: url.Values{}, Header: http.Header{}})
	if err != nil {
		t.Fatalf("stripe kwd: %v", err)
	}
	if !strings.Contains(got.Get("title"), "KWD 12.345") {
		t.Errorf("stripe kwd title = %q, want KWD 12.345", got.Get("title"))
	}

	// Uptime Kuma float ping and omitted status (must not default to DOWN).
	uk := `{"heartbeat":{"monitorID":7,"ping":12.5,"msg":"Test notification"},"monitor":{"id":7,"name":"API","url":"https://api.example.com"}}`
	got, err = Convert("uptimekuma", Request{Body: []byte(uk), Query: url.Values{}, Header: http.Header{}})
	if err != nil {
		t.Fatalf("uptimekuma: %v", err)
	}
	if strings.Contains(got.Get("title"), "DOWN") || !strings.Contains(got.Get("html"), "12.5 ms") {
		t.Errorf("uptimekuma got title=%q html=%s", got.Get("title"), got.Get("html"))
	}

	// GitLab pipeline with float duration.
	gl := `{"object_kind":"pipeline","project":{"path_with_namespace":"org/app","web_url":"https://gitlab.example.com/org/app"},"object_attributes":{"id":9,"ref":"main","status":"success","duration":12.4}}`
	got, err = Convert("gitlab", Request{Body: []byte(gl), Query: url.Values{}, Header: http.Header{}})
	if err != nil {
		t.Fatalf("gitlab float duration: %v", err)
	}
	if !strings.Contains(got.Get("html"), "12s") {
		t.Errorf("gitlab float duration missing from card: %s", got.Get("html"))
	}

	// Sentry metric alert with numeric id + action warning, plus ignored action passive.
	sentryMetric := `{"action":"warning","data":{"metric_alert":{"id":98765,"title":"High latency","status":"warning","projects":["api"]}}}`
	got, err = Convert("sentry", Request{Body: []byte(sentryMetric), Query: url.Values{}, Header: http.Header{}})
	if err != nil {
		t.Fatalf("sentry metric: %v", err)
	}
	if got.Get("level") != "active" || !strings.Contains(got.Get("title"), "High latency") {
		t.Errorf("sentry metric warning = %v", got)
	}
	sentryIgnored := `{"action":"ignored","data":{"issue":{"id":"42","title":"Noise","level":"error","project":{"slug":"web"}}}}`
	got, err = Convert("sentry", Request{Body: []byte(sentryIgnored), Query: url.Values{}, Header: http.Header{}})
	if err != nil {
		t.Fatalf("sentry ignored: %v", err)
	}
	if got.Get("level") != "passive" {
		t.Errorf("sentry ignored level = %q, want passive", got.Get("level"))
	}

	// Grafana >128-byte fingerprint hashes cleanly within 128 bytes.
	longFP := strings.Repeat("f", 200)
	gf := `{"status":"firing","title":"Alert","alerts":[{"status":"firing","fingerprint":"` + longFP + `","labels":{"alertname":"Disk"}}]}`
	got, err = Convert("grafana", Request{Body: []byte(gf), Query: url.Values{}, Header: http.Header{}})
	if err != nil {
		t.Fatalf("grafana long fp: %v", err)
	}
	if id := got.Get("id"); id == "" || len(id) > 128 {
		t.Errorf("grafana id len = %d (%q), want 1..128", len(id), id)
	}

	// renderCard rejects >2048-char link and strips NUL bytes.
	card := renderCard(cardSpec{
		Badge:   "OK\x00!",
		Color:   "red;background:url(x)",
		Title:   "Hello\x00World",
		Link:    "https://example.com/" + strings.Repeat("a", 2100),
		LinkTxt: "Open",
	})
	if strings.ContainsRune(card, 0) || strings.Contains(card, "Open") || strings.Contains(card, "url(x)") {
		t.Errorf("renderCard did not sanitize NUL/color/long link: %s", card)
	}
	if rp, err := widget.Inspect(card); err != nil || len(rp.Removed) > 0 {
		t.Errorf("renderCard failed widget.Inspect: err=%v removed=%v", err, rp.Removed)
	}
}
