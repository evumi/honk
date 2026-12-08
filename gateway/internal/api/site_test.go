package api

import (
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/evumi/honk/gateway/internal/store"
)

type fakeSite struct{}

func (fakeSite) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	io.WriteString(w, "site "+r.URL.Path)
}
func (fakeSite) Routes() []string {
	return []string{"/", "/docs", "/privacy", "/favicon.svg", "/install.sh", "/assets/*"}
}

// The landing page and docs sit next to /bot<token>/<method> without taking
// any of its paths, and are 404 when the site is off.
func TestSiteRoutes(t *testing.T) {
	e := setupWith(t, Options{MessageTTL: time.Hour, SendRate: 100, SendBurst: 3, Site: fakeSite{}})
	_, token := e.register("ios")

	for _, p := range []string{"/", "/docs", "/privacy", "/favicon.svg", "/install.sh", "/assets/site.css", "/assets/fonts/a.woff2"} {
		res, err := http.Get(e.srv.URL + p)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode != http.StatusOK || string(b) != "site "+p {
			t.Errorf("%s: %d %q", p, res.StatusCode, b)
		}
	}
	if b := must[store.Bot](t, e.do("GET", "/bot"+token+"/getMe", "", nil)); b.ID == "" {
		t.Errorf("getMe = %+v", b)
	}
	if r := e.do("GET", "/v1/info", "", nil); !r.OK {
		t.Errorf("/v1/info: %+v", r)
	}
	// Still the bot API's 404, not the site's.
	if r := e.do("GET", "/docs/sendMessage", "", nil); r.OK || r.ErrorCode != http.StatusNotFound {
		t.Errorf("/docs/sendMessage: %+v", r)
	}

	off := setup(t)
	for _, p := range []string{"/", "/docs", "/privacy"} {
		res, err := http.Get(off.srv.URL + p)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != http.StatusNotFound {
			t.Errorf("site off: %s is %d", p, res.StatusCode)
		}
	}
}

func TestLegacyHostRedirect(t *testing.T) {
	e := setupWith(t, Options{
		MessageTTL:    time.Hour,
		SendRate:      100,
		SendBurst:     3,
		Site:          fakeSite{},
		CanonicalURL:  "https://honk.evumi.dev",
		RedirectHosts: []string{"honk.bunship.site"},
	})
	_, token := e.register("ios")
	noFollow := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

	req := func(method, host, path, body string) *http.Response {
		t.Helper()
		var r io.Reader
		if body != "" {
			r = strings.NewReader(body)
		}
		req, err := http.NewRequest(method, e.srv.URL+path, r)
		if err != nil {
			t.Fatal(err)
		}
		if host != "" {
			req.Host = host
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		res, err := noFollow.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}

	// Browser page visits on legacy host redirect permanently (308) to the canonical origin.
	for _, tc := range []struct {
		method, host, path, want string
	}{
		{"GET", "honk.bunship.site", "/", "https://honk.evumi.dev/"},
		{"HEAD", "honk.bunship.site", "/", "https://honk.evumi.dev/"},
		{"GET", "HONK.BUNSHIP.SITE:443", "/docs?lang=en", "https://honk.evumi.dev/docs?lang=en"},
		{"HEAD", "honk.bunship.site", "/docs", "https://honk.evumi.dev/docs"},
		{"GET", "honk.bunship.site", "/privacy", "https://honk.evumi.dev/privacy"},
		{"HEAD", "honk.bunship.site", "/privacy", "https://honk.evumi.dev/privacy"},
	} {
		res := req(tc.method, tc.host, tc.path, "")
		res.Body.Close()
		if res.StatusCode != http.StatusPermanentRedirect {
			t.Errorf("%s %s%s: status = %d, want 308", tc.method, tc.host, tc.path, res.StatusCode)
		}
		if got := res.Header.Get("Location"); got != tc.want {
			t.Errorf("%s %s%s: Location = %q, want %q", tc.method, tc.host, tc.path, got, tc.want)
		}
		if got := res.Header.Get("Vary"); got != "Host" {
			t.Errorf("%s %s%s: Vary = %q, want Host", tc.method, tc.host, tc.path, got)
		}
	}

	// Canonical host serves the landing page, docs and privacy policy normally without redirecting.
	for _, p := range []string{"/", "/docs", "/privacy"} {
		res := req("GET", "honk.evumi.dev", p, "")
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode != http.StatusOK || string(b) != "site "+p {
			t.Errorf("canonical %s: %d %q", p, res.StatusCode, b)
		}
	}

	// API, Bot API, health check and install script stay served directly on the legacy host
	// so existing apps, webhooks, curl scripts and push relays never break on cross-host redirects.
	for _, tc := range []struct {
		method, path, body string
	}{
		{"GET", "/healthz", ""},
		{"GET", "/v1/info", ""},
		{"GET", "/install.sh", ""},
		{"GET", "/bot" + token + "/getMe", ""},
		{"POST", "/bot" + token + "/sendMessage", `{"body":"still works on legacy domain"}`},
	} {
		res := req(tc.method, "honk.bunship.site", tc.path, tc.body)
		res.Body.Close()
		if res.StatusCode != http.StatusOK {
			t.Errorf("legacy %s %s: status = %d, want 200", tc.method, tc.path, res.StatusCode)
		}
	}
}
