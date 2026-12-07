package client

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/evumi/honk/gateway/internal/api"
	"github.com/evumi/honk/gateway/internal/push"
	"github.com/evumi/honk/gateway/internal/store"
	"github.com/evumi/honk/gateway/internal/widget"
)

func setupMCPGateway(t *testing.T) (url, token, devSecret string, st *store.Store, hc *http.Client) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "honk.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	srv := api.New(st, push.Router{}, slog.New(slog.NewTextHandler(io.Discard, nil)), api.Options{
		MessageTTL:   time.Hour,
		SendRate:     100,
		SendBurst:    20,
		QueryTimeout: 5 * time.Second,
	})
	t.Cleanup(srv.Close)
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)

	d, secret, err := st.CreateDevice(context.Background(), "ios", "tok", "")
	if err != nil {
		t.Fatal(err)
	}
	_, botToken, err := st.CreateBot(context.Background(), d, "Agent", "", "active")
	if err != nil {
		t.Fatal(err)
	}
	return ts.URL, botToken, secret, st, ts.Client()
}

func TestApprovalCardPassesWhitelist(t *testing.T) {
	html := ApprovalCard([]string{"Approve", "Reject"}, "https://ci.example.com/run/42")
	rep, err := widget.Inspect(html)
	if err != nil {
		t.Fatalf("Inspect failed: %v", err)
	}
	if len(rep.Removed) > 0 {
		t.Errorf("whitelist removed items: %v", rep.Removed)
	}
	if rep.Compressed > widget.MaxCompressed {
		t.Errorf("compressed size %d > %d", rep.Compressed, widget.MaxCompressed)
	}
}

func TestMCPNotifyUpdateDeleteAndTools(t *testing.T) {
	gwURL, botToken, _, _, hc := setupMCPGateway(t)

	input := strings.Join([]string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}`,
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","id":2,"method":"ping"}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/list"}`,
		`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"honk_notify","arguments":{"title":"Build","body":"Done","id":"b1","data":{"pct":50}}}}`,
		`{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"honk_update_card","arguments":{"id":"b1","data":{"pct":100}}}}`,
		`{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"honk_delete_message","arguments":{"id":"b1"}}}`,
		"",
	}, "\n")

	var stdout, stderr bytes.Buffer
	code := Run(context.Background(), []string{"mcp", "--server", gwURL, "--token", botToken}, IO{
		Stdin:  strings.NewReader(input),
		Stdout: &stdout,
		Stderr: &stderr,
		HTTP:   hc,
	})
	if code != 0 {
		t.Fatalf("exit %d, stderr=%s", code, stderr.String())
	}
	lines := strings.Split(strings.TrimSpace(stdout.String()), "\n")
	if len(lines) != 6 {
		t.Fatalf("got %d responses, want 6:\n%s", len(lines), stdout.String())
	}
	for i, line := range lines {
		var resp map[string]any
		if err := json.Unmarshal([]byte(line), &resp); err != nil {
			t.Fatalf("line %d bad json: %v", i, err)
		}
		if resp["error"] != nil {
			t.Errorf("line %d error: %v", i, resp["error"])
		}
	}
	// Verify honk_notify returned a message_id.
	var notifyResp struct {
		Result struct {
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal([]byte(lines[3]), &notifyResp); err != nil || notifyResp.Result.IsError {
		t.Fatalf("notify response = %s", lines[3])
	}
	if !strings.Contains(notifyResp.Result.Content[0].Text, `"message_id":1`) {
		t.Errorf("unexpected notify text: %s", notifyResp.Result.Content[0].Text)
	}
}

func TestMCPAskApprovalRoundTrip(t *testing.T) {
	gwURL, botToken, devSecret, st, hc := setupMCPGateway(t)

	pr, pw := io.Pipe()
	var stdout, stderr bytes.Buffer
	done := make(chan int, 1)
	go func() {
		done <- Run(context.Background(), []string{"mcp", "--server", gwURL, "--token", botToken}, IO{
			Stdin:  pr,
			Stdout: &stdout,
			Stderr: &stderr,
			HTTP:   hc,
			Poll:   time.Second,
		})
	}()

	// Ask for approval from the agent side.
	_, _ = io.WriteString(pw, `{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"honk_ask_approval","arguments":{"title":"Deploy prod?","detail":"Push v2.0","timeout_seconds":10}}}`+"\n")
	_ = pw.Close()

	// Wait until the approval card message is stored in the gateway queue, then simulate the phone tapping "Approve".
	var msgID int64
	for i := 0; i < 100; i++ {
		d, err := st.DeviceBySecret(context.Background(), devSecret)
		if err == nil {
			msgs, _ := st.Sync(context.Background(), d.OwnerID, 0, 10)
			if len(msgs) > 0 {
				msgID = msgs[0].ID
				break
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	if msgID == 0 {
		t.Fatal("approval message was never sent")
	}

	reqBody, _ := json.Marshal(map[string]any{"message_id": msgID, "data": "Approve"})
	req, _ := http.NewRequest(http.MethodPost, gwURL+"/v1/queries", bytes.NewReader(reqBody))
	req.Header.Set("Authorization", "Bearer "+devSecret)
	req.Header.Set("Content-Type", "application/json")
	qres, err := hc.Do(req)
	if err != nil {
		t.Fatalf("POST /v1/queries: %v", err)
	}
	defer qres.Body.Close()
	if qres.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(qres.Body)
		t.Fatalf("POST /v1/queries status %d: %s", qres.StatusCode, b)
	}

	if code := <-done; code != 0 {
		t.Fatalf("mcp exit %d, stderr=%s", code, stderr.String())
	}
	var resp struct {
		Result struct {
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(bytes.TrimSpace(stdout.Bytes()), &resp); err != nil {
		t.Fatalf("bad stdout: %v (%s)", err, stdout.String())
	}
	if resp.Result.IsError || len(resp.Result.Content) == 0 {
		t.Fatalf("approval failed: %s", stdout.String())
	}
	var out struct {
		Approved  bool   `json:"approved"`
		Choice    string `json:"choice"`
		MessageID int64  `json:"message_id"`
		TimedOut  bool   `json:"timed_out"`
	}
	if err := json.Unmarshal([]byte(resp.Result.Content[0].Text), &out); err != nil {
		t.Fatalf("bad tool json: %v", err)
	}
	if !out.Approved || out.Choice != "Approve" || out.MessageID != msgID || out.TimedOut {
		t.Fatalf("unexpected approval output: %+v", out)
	}
}

func TestMCPApprovalNonBlockingAndCancel(t *testing.T) {
	gwURL, botToken, devSecret, st, hc := setupMCPGateway(t)

	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	var stderr bytes.Buffer
	done := make(chan int, 1)
	go func() {
		defer outW.Close()
		done <- Run(context.Background(), []string{"mcp", "--server", gwURL, "--token", botToken}, IO{
			Stdin:  inR,
			Stdout: outW,
			Stderr: &stderr,
			HTTP:   hc,
			Poll:   time.Second,
		})
	}()

	lines := make(chan string, 8)
	go func() {
		sc := bufio.NewScanner(outR)
		for sc.Scan() {
			lines <- sc.Text()
		}
		close(lines)
	}()

	// Start a blocking approval prompt.
	_, _ = io.WriteString(inW, `{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"honk_ask_approval","arguments":{"title":"Long approval","timeout_seconds":30}}}`+"\n")

	// Wait for the approval card to be created.
	var msgID int64
	for i := 0; i < 100; i++ {
		d, err := st.DeviceBySecret(context.Background(), devSecret)
		if err == nil {
			msgs, _ := st.Sync(context.Background(), d.OwnerID, 0, 10)
			if len(msgs) > 0 {
				msgID = msgs[0].ID
				break
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	if msgID == 0 {
		t.Fatal("approval card was not created")
	}

	// Send ping while approval is still waiting: ping must respond immediately.
	_, _ = io.WriteString(inW, `{"jsonrpc":"2.0","id":11,"method":"ping"}`+"\n")
	select {
	case line := <-lines:
		var r struct {
			ID float64 `json:"id"`
		}
		if err := json.Unmarshal([]byte(line), &r); err != nil || r.ID != 11 {
			t.Fatalf("expected ping response id=11 first, got %s", line)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("ping blocked on pending honk_ask_approval")
	}

	// Cancel request 10 via MCP notifications/cancelled.
	_, _ = io.WriteString(inW, `{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":10}}`+"\n")
	_ = inW.Close()

	select {
	case line := <-lines:
		if !strings.Contains(line, `"id":10`) || !strings.Contains(line, `"isError":true`) || !strings.Contains(strings.ToLower(line), "canceled") {
			t.Fatalf("unexpected cancelled response: %s", line)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("approval did not exit after notifications/cancelled")
	}

	if code := <-done; code != 0 {
		t.Fatalf("mcp exit %d, stderr=%s", code, stderr.String())
	}

	// Verify the approval card was updated on the gateway with CANCELLED state.
	d, _ := st.DeviceBySecret(context.Background(), devSecret)
	msgs, _ := st.Sync(context.Background(), d.OwnerID, 0, 10)
	var sawCancelled bool
	for _, m := range msgs {
		if strings.Contains(m.Data, "CANCELLED") {
			sawCancelled = true
		}
	}
	if !sawCancelled {
		t.Fatalf("expected card updated to CANCELLED, got msgs=%+v", msgs)
	}
}

func TestMCPApprovalWebhookPrecheck(t *testing.T) {
	gwURL, botToken, devSecret, st, hc := setupMCPGateway(t)
	bot, err := st.BotByToken(context.Background(), botToken)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetWebhook(context.Background(), bot.Key, "https://example.com/hook", ""); err != nil {
		t.Fatal(err)
	}

	input := `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"honk_ask_approval","arguments":{"title":"Should fail fast"}}}` + "\n"
	var stdout, stderr bytes.Buffer
	code := Run(context.Background(), []string{"mcp", "--server", gwURL, "--token", botToken}, IO{
		Stdin:  strings.NewReader(input),
		Stdout: &stdout,
		Stderr: &stderr,
		HTTP:   hc,
	})
	if code != 0 {
		t.Fatalf("exit %d, stderr=%s", code, stderr.String())
	}
	if !strings.Contains(stdout.String(), `"isError":true`) || !strings.Contains(stdout.String(), "webhook") {
		t.Fatalf("expected webhook pre-check error, got %s", stdout.String())
	}
	d, _ := st.DeviceBySecret(context.Background(), devSecret)
	msgs, _ := st.Sync(context.Background(), d.OwnerID, 0, 10)
	if len(msgs) != 0 {
		t.Fatalf("expected no card sent when webhook is active, got %d messages", len(msgs))
	}
}

func TestApprovalDataJSONAndOptions(t *testing.T) {
	heavy := strings.Repeat(`"<>&\"`+"\n", 120)
	got := approvalDataJSON("pending", "APPROVAL", "", heavy, heavy, heavy)
	if len(got) > widget.MaxData {
		t.Fatalf("approvalDataJSON len = %d, want <= %d", len(got), widget.MaxData)
	}
	var parsed map[string]string
	if err := json.Unmarshal([]byte(got), &parsed); err != nil {
		t.Fatalf("approvalDataJSON invalid JSON: %v", err)
	}

	three := []string{"Deploy canary", "Deploy full", "Reject"}
	if !isChoiceApproved("Deploy canary", three) || !isChoiceApproved("Deploy full", three) || isChoiceApproved("Reject", three) {
		t.Fatalf("3-option approval semantics broken")
	}
	two := []string{"Continue", "Stop"}
	if !isChoiceApproved("Continue", two) || isChoiceApproved("Stop", two) || isChoiceApproved("Canceled", two) {
		t.Fatalf("2-option approval semantics broken")
	}
}
