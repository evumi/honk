package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/evumi/honk/gateway/internal/widget"
)

func TestInspectWidget(t *testing.T) {
	e := setup(t)
	h := e.s.Handler()

	post := func(body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/v1/widget/inspect", bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = "203.0.113.10:12345"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	// Clean HTML passes with removed=[]
	rec := post(`{"html":"<div><b>Hello</b></div>"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var env struct {
		OK     bool        `json:"ok"`
		Result inspectResp `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatal(err)
	}
	if !env.OK || !env.Result.Valid || len(env.Result.Removed) != 0 {
		t.Fatalf("unexpected clean result: %+v", env.Result)
	}
	if env.Result.MaxRaw != widget.MaxRaw || env.Result.MaxCompressed != widget.MaxCompressed {
		t.Fatalf("limits = %d/%d", env.Result.MaxRaw, env.Result.MaxCompressed)
	}

	// Dangerous tags/attributes are reported in removed
	rec = post(`{"html":"<div onclick=\"alert(1)\"><iframe src=\"https://x\"></iframe>ok</div>"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatal(err)
	}
	if !env.Result.Valid || len(env.Result.Removed) < 2 || strings.Contains(env.Result.HTML, "iframe") {
		t.Fatalf("expected removals, got %+v", env.Result)
	}

	// Oversized input returns valid=false with WIDGET_TOO_LARGE
	big := strings.Repeat("a", widget.MaxRaw+10)
	b, _ := json.Marshal(map[string]string{"html": big})
	rec = post(string(b))
	if rec.Code != http.StatusOK {
		t.Fatalf("oversize status = %d", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatal(err)
	}
	if env.Result.Valid || env.Result.Error != widget.ErrTooLarge.Error() {
		t.Fatalf("expected WIDGET_TOO_LARGE, got %+v", env.Result)
	}

	// Malformed JSON -> 400
	rec = post(`{bad`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("malformed status = %d, want 400", rec.Code)
	}

	// Body exceeding 128 KB MaxBytesReader limit -> 413
	huge := `{"html":"` + strings.Repeat("x", 128*1024+100) + `"}`
	rec = post(huge)
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("huge body status = %d, want 413", rec.Code)
	}

	// Inspect rate limiting is isolated from device registration rate limiting.
	e.s.mu.Lock()
	regCount := len(e.s.registrars)
	e.s.mu.Unlock()
	if regCount != 0 {
		t.Fatalf("inspect polluted registrars map: len=%d", regCount)
	}
}
