package client

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"html"
	"io"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/evumi/honk/gateway/internal/widget"
)

const (
	mcpProtocolVersion = "2024-11-05"
	mcpMaxScanBytes    = 4 << 20
	defaultApproveWait = 120 * time.Second
	maxApproveWait     = 10 * time.Minute
	minApproveWait     = 5 * time.Second
	maxQueryChoiceLen  = 60
	maxSendTitleRunes  = 256
	maxSendBodyRunes   = 4096
)

var supportedMCPVersions = map[string]bool{
	"2024-11-05": true,
	"2025-03-26": true,
	"2025-06-18": true,
}

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type approvalEvent struct {
	queryID string
	choice  string
	err     error
}

type mcpServer struct {
	client *Client
	key    string
	out    io.Writer
	outMu  sync.Mutex
	poll   time.Duration // optional override for tests (seconds per getUpdates poll, min 1s)

	reqMu    sync.Mutex
	inflight map[string]context.CancelFunc
	wg       sync.WaitGroup

	pollMu     sync.Mutex
	waiters    map[int64]chan approvalEvent
	pollOffset int64
	polling    bool
	pollStop   context.CancelFunc
}

func cmdMCP(ctx context.Context, args []string, io IO) error {
	var o opts
	fs := flag.NewFlagSet("mcp", flag.ContinueOnError)
	o.bind(fs, true)
	pos, err := parse(fs, args, io)
	if err != nil {
		return err
	}
	if len(pos) > 0 {
		return usageError{"unexpected argument " + pos[0]}
	}
	c, cfg, err := o.client(io)
	if err != nil {
		return err
	}
	key := o.key
	if key == "" {
		key = cfg.Key
	}
	s := newMCPServer(c, key, io.Stdout, io.Poll)
	return s.serve(ctx, io.Stdin)
}

func newMCPServer(c *Client, key string, out io.Writer, poll time.Duration) *mcpServer {
	return &mcpServer{
		client:   c,
		key:      key,
		out:      out,
		poll:     poll,
		inflight: map[string]context.CancelFunc{},
		waiters:  map[int64]chan approvalEvent{},
	}
}

func (s *mcpServer) serve(ctx context.Context, r io.Reader) error {
	if r == nil {
		return nil
	}
	defer func() {
		s.wg.Wait()
		s.stopPoller()
	}()
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64<<10), mcpMaxScanBytes)
	for sc.Scan() {
		if ctx.Err() != nil {
			return nil
		}
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var req rpcRequest
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			s.send(rpcResponse{
				JSONRPC: "2.0",
				ID:      json.RawMessage("null"),
				Error:   &rpcError{Code: -32700, Message: "parse error"},
			})
			continue
		}
		idTrimmed := strings.TrimSpace(string(req.ID))
		if req.JSONRPC != "2.0" || strings.TrimSpace(req.Method) == "" {
			if idTrimmed != "" && idTrimmed != "null" {
				s.send(rpcResponse{
					JSONRPC: "2.0",
					ID:      req.ID,
					Error:   &rpcError{Code: -32600, Message: "invalid request"},
				})
			}
			continue
		}
		// Notifications have no id and expect no reply.
		if idTrimmed == "" || idTrimmed == "null" {
			if req.Method == "notifications/cancelled" {
				s.cancelRequest(req.Params)
			}
			continue
		}
		if req.Method == "tools/call" && isAsyncMCPTool(req.Params) {
			reqCtx, cancel := context.WithCancel(ctx)
			s.reqMu.Lock()
			if s.inflight == nil {
				s.inflight = map[string]context.CancelFunc{}
			}
			s.inflight[idTrimmed] = cancel
			s.reqMu.Unlock()
			s.wg.Add(1)
			go func(r rpcRequest, idKey string) {
				defer s.wg.Done()
				defer func() {
					cancel()
					s.reqMu.Lock()
					delete(s.inflight, idKey)
					s.reqMu.Unlock()
				}()
				s.handle(reqCtx, r)
			}(req, idTrimmed)
			continue
		}
		s.handle(ctx, req)
	}
	return sc.Err()
}

func isAsyncMCPTool(params json.RawMessage) bool {
	var in struct {
		Name string `json:"name"`
	}
	return json.Unmarshal(params, &in) == nil && in.Name == "honk_ask_approval"
}

func (s *mcpServer) cancelRequest(raw json.RawMessage) {
	var in struct {
		RequestID json.RawMessage `json:"requestId"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return
	}
	key := strings.TrimSpace(string(in.RequestID))
	if key == "" {
		return
	}
	s.reqMu.Lock()
	cancel := s.inflight[key]
	s.reqMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (s *mcpServer) send(resp rpcResponse) {
	b, err := json.Marshal(resp)
	if err != nil {
		return
	}
	s.outMu.Lock()
	defer s.outMu.Unlock()
	_, _ = s.out.Write(append(b, '\n'))
}

func (s *mcpServer) handle(ctx context.Context, req rpcRequest) {
	switch req.Method {
	case "initialize":
		var in struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &in)
		ver := mcpProtocolVersion
		if supportedMCPVersions[in.ProtocolVersion] {
			ver = in.ProtocolVersion
		}
		s.send(rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"protocolVersion": ver,
				"capabilities":    map[string]any{"tools": map[string]any{}},
				"serverInfo":      map[string]any{"name": "honk", "version": "1"},
			},
		})
	case "ping":
		s.send(rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{}})
	case "tools/list":
		s.send(rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{"tools": mcpTools()}})
	case "tools/call":
		var in struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &in); err != nil || in.Name == "" {
			s.send(rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: -32602, Message: "invalid tools/call params"},
			})
			return
		}
		args := in.Arguments
		if len(bytes.TrimSpace(args)) == 0 || bytes.Equal(bytes.TrimSpace(args), []byte("null")) {
			args = json.RawMessage("{}")
		}
		out, err := s.callTool(ctx, in.Name, args)
		if errors.Is(err, errUnknownTool) {
			s.send(rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: -32602, Message: err.Error()},
			})
			return
		}
		if err != nil {
			s.send(rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result: map[string]any{
					"content": []map[string]string{{"type": "text", "text": err.Error()}},
					"isError": true,
				},
			})
			return
		}
		b, _ := json.Marshal(out)
		s.send(rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"content": []map[string]string{{"type": "text", "text": string(b)}},
			},
		})
	default:
		s.send(rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Error:   &rpcError{Code: -32601, Message: "method not found: " + req.Method},
		})
	}
}

var errUnknownTool = errors.New("unknown tool")

func mcpTools() []map[string]any {
	return []map[string]any{
		{
			"name":        "honk_notify",
			"description": "Send a push notification to the user's phone via Honk (plain text, Markdown, or an HTML card).",
			"inputSchema": map[string]any{
				"type":     "object",
				"required": []string{"body"},
				"properties": map[string]any{
					"title":      map[string]any{"type": "string", "description": "Short notification title"},
					"body":       map[string]any{"type": "string", "description": "Notification body text"},
					"html":       map[string]any{"type": "string", "description": "Optional Honk HTML card markup"},
					"data":       map[string]any{"type": "object", "description": "Optional JSON data object for {{key}} card placeholders"},
					"level":      map[string]any{"type": "string", "enum": []string{"passive", "active", "timeSensitive"}},
					"group":      map[string]any{"type": "string", "description": "Thread group name"},
					"id":         map[string]any{"type": "string", "description": "Collapse id to replace an earlier notification"},
					"url":        map[string]any{"type": "string", "description": "Optional https URL to open from the message"},
					"copy":       map[string]any{"type": "string", "description": "Optional text for the notification Copy button"},
					"parse_mode": map[string]any{"type": "string", "enum": []string{"Markdown"}},
					"silent":     map[string]any{"type": "boolean"},
				},
			},
		},
		{
			"name":        "honk_ask_approval",
			"description": "Send an interactive approval card with buttons to the user's phone and wait until the user taps a choice or the timeout expires.",
			"inputSchema": map[string]any{
				"type":     "object",
				"required": []string{"title"},
				"properties": map[string]any{
					"title":           map[string]any{"type": "string", "description": "What needs approval (e.g. 'Deploy v1.4 to production?')"},
					"detail":          map[string]any{"type": "string", "description": "Context, command summary, or impact details"},
					"options":         map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Up to 4 button labels (default: ['Approve', 'Reject'])"},
					"timeout_seconds": map[string]any{"type": "integer", "description": "Seconds to wait for the user's tap (5-600, default 120)"},
					"level":           map[string]any{"type": "string", "enum": []string{"passive", "active", "timeSensitive"}, "description": "Notification urgency (default timeSensitive)"},
					"group":           map[string]any{"type": "string"},
					"url":             map[string]any{"type": "string", "description": "Optional https link for more context"},
				},
			},
		},
		{
			"name":        "honk_update_card",
			"description": "Update an existing Honk card's JSON data in place (by message_id or collapse id).",
			"inputSchema": map[string]any{
				"type":     "object",
				"required": []string{"data"},
				"properties": map[string]any{
					"message_id": map[string]any{"type": "integer", "description": "Message id returned by honk_notify"},
					"id":         map[string]any{"type": "string", "description": "Collapse id given when sending"},
					"data":       map[string]any{"description": "New JSON data object or JSON string"},
				},
			},
		},
		{
			"name":        "honk_delete_message",
			"description": "Recall / delete a previously sent Honk notification (by message_id or collapse id).",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"message_id": map[string]any{"type": "integer"},
					"id":         map[string]any{"type": "string"},
				},
			},
		},
	}
}

func (s *mcpServer) callTool(ctx context.Context, name string, raw json.RawMessage) (any, error) {
	switch name {
	case "honk_notify":
		return s.toolNotify(ctx, raw)
	case "honk_ask_approval":
		return s.toolAskApproval(ctx, raw)
	case "honk_update_card":
		return s.toolUpdateCard(ctx, raw)
	case "honk_delete_message":
		return s.toolDeleteMessage(ctx, raw)
	default:
		return nil, fmt.Errorf("%w: %s", errUnknownTool, name)
	}
}

func (s *mcpServer) toolNotify(ctx context.Context, raw json.RawMessage) (any, error) {
	var in struct {
		Title     string          `json:"title"`
		Body      string          `json:"body"`
		HTML      string          `json:"html"`
		Data      json.RawMessage `json:"data"`
		Level     string          `json:"level"`
		Group     string          `json:"group"`
		ID        string          `json:"id"`
		URL       string          `json:"url"`
		Copy      string          `json:"copy"`
		ParseMode string          `json:"parse_mode"`
		Silent    bool            `json:"silent"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return nil, fmt.Errorf("invalid arguments: %w", err)
	}
	in.Body = strings.TrimSpace(in.Body)
	if in.Body == "" {
		in.Body = strings.TrimSpace(in.Title)
	}
	if in.Body == "" {
		return nil, errors.New("body is required")
	}
	dataStr := compactRawJSON(in.Data)
	fields := map[string]string{
		"title": in.Title, "body": in.Body, "html": in.HTML,
		"data": dataStr, "url": in.URL, "copy": in.Copy,
	}
	params := map[string]any{}
	if in.Level != "" {
		params["level"] = in.Level
	}
	if in.Group != "" {
		params["group"] = in.Group
	}
	if in.ID != "" {
		params["id"] = in.ID
	}
	if in.ParseMode != "" {
		params["parse_mode"] = in.ParseMode
	}
	if in.Silent {
		params["silent"] = true
	}
	if s.key != "" {
		sealed, err := seal(s.key, s.client.Token, fields)
		if err != nil {
			return nil, err
		}
		params["ciphertext"] = sealed
	} else {
		for k, v := range fields {
			if v != "" {
				params[k] = v
			}
		}
	}
	res, err := s.client.CallAny(ctx, "sendMessage", params, 0)
	if err != nil {
		return nil, err
	}
	var m struct {
		ID int64 `json:"message_id"`
	}
	_ = json.Unmarshal(res, &m)
	return map[string]any{"ok": true, "message_id": m.ID}, nil
}

func (s *mcpServer) registerWaiter(msgID int64) chan approvalEvent {
	ch := make(chan approvalEvent, 1)
	s.pollMu.Lock()
	if s.waiters == nil {
		s.waiters = map[int64]chan approvalEvent{}
	}
	s.waiters[msgID] = ch
	if !s.polling {
		s.polling = true
		pctx, cancel := context.WithCancel(context.Background())
		s.pollStop = cancel
		go s.pollLoop(pctx)
	}
	s.pollMu.Unlock()
	return ch
}

func (s *mcpServer) unregisterWaiter(msgID int64) {
	s.pollMu.Lock()
	delete(s.waiters, msgID)
	empty := len(s.waiters) == 0
	cancel := s.pollStop
	s.pollMu.Unlock()
	if empty && cancel != nil {
		cancel()
	}
}

func (s *mcpServer) stopPoller() {
	s.pollMu.Lock()
	cancel := s.pollStop
	s.pollMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (s *mcpServer) pollLoop(ctx context.Context) {
	defer func() {
		s.pollMu.Lock()
		s.polling = false
		s.pollStop = nil
		offset := s.pollOffset
		s.pollMu.Unlock()
		if offset > 0 {
			ackCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			_, _ = s.client.CallAny(ackCtx, "getUpdates", map[string]any{"offset": offset, "timeout": 0, "limit": 1}, 2*time.Second)
			cancel()
		}
	}()
	for {
		s.pollMu.Lock()
		if len(s.waiters) == 0 {
			s.pollMu.Unlock()
			return
		}
		offset := s.pollOffset
		s.pollMu.Unlock()

		pollSec := 30
		if s.poll > 0 {
			if ps := int(s.poll / time.Second); ps > 0 && ps < pollSec {
				pollSec = ps
			}
		}
		pollParams := map[string]any{"timeout": pollSec, "limit": 20}
		if offset > 0 {
			pollParams["offset"] = offset
		}
		ures, err := s.client.CallAny(ctx, "getUpdates", pollParams, time.Duration(pollSec+10)*time.Second)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			var ae *APIError
			if errors.As(err, &ae) && (ae.Code == 401 || ae.Code == 404 || ae.Code == 409) {
				s.broadcastPollErr(err)
				return
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Second):
			}
			continue
		}
		var updates []struct {
			UpdateID    int64 `json:"update_id"`
			WidgetQuery *struct {
				ID        string `json:"id"`
				MessageID int64  `json:"message_id"`
				Data      string `json:"data"`
			} `json:"widget_query"`
		}
		if err := json.Unmarshal(ures, &updates); err != nil {
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Second):
			}
			continue
		}
		s.pollMu.Lock()
		for _, u := range updates {
			if u.UpdateID >= s.pollOffset {
				s.pollOffset = u.UpdateID + 1
			}
			q := u.WidgetQuery
			if q == nil {
				continue
			}
			if ch, ok := s.waiters[q.MessageID]; ok {
				delete(s.waiters, q.MessageID)
				ch <- approvalEvent{queryID: q.ID, choice: strings.TrimSpace(q.Data)}
			}
		}
		empty := len(s.waiters) == 0
		s.pollMu.Unlock()
		if empty {
			return
		}
	}
}

func (s *mcpServer) broadcastPollErr(err error) {
	s.pollMu.Lock()
	for id, ch := range s.waiters {
		delete(s.waiters, id)
		ch <- approvalEvent{err: err}
	}
	s.pollMu.Unlock()
}

func (s *mcpServer) toolAskApproval(ctx context.Context, raw json.RawMessage) (any, error) {
	var in struct {
		Title          string   `json:"title"`
		Detail         string   `json:"detail"`
		Options        []string `json:"options"`
		TimeoutSeconds int      `json:"timeout_seconds"`
		Level          string   `json:"level"`
		Group          string   `json:"group"`
		URL            string   `json:"url"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return nil, fmt.Errorf("invalid arguments: %w", err)
	}
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" {
		return nil, errors.New("title is required")
	}
	// Fail fast before sending a card if the bot uses a webhook (getUpdates would 409).
	if whRes, err := s.client.CallAny(ctx, "getWebhookInfo", map[string]any{}, 0); err == nil {
		var wh struct {
			URL string `json:"url"`
		}
		if json.Unmarshal(whRes, &wh) == nil && wh.URL != "" {
			return nil, errors.New("cannot use honk_ask_approval while a bot webhook is active; call deleteWebhook first")
		}
	}

	opts := normalizeApprovalOptions(in.Options)
	wait := defaultApproveWait
	if in.TimeoutSeconds > 0 {
		wait = time.Duration(in.TimeoutSeconds) * time.Second
		if wait < minApproveWait {
			wait = minApproveWait
		}
		if wait > maxApproveWait {
			wait = maxApproveWait
		}
	}
	level := in.Level
	if level == "" {
		level = "timeSensitive"
	}

	detail := strings.TrimSpace(in.Detail)
	body := detail
	if body == "" {
		body = in.Title
	}
	cardHTML := ApprovalCard(opts, in.URL)
	initData := approvalDataJSON("pending", "PENDING", "", in.Title, detail, "Tap a button on your phone to respond")

	fields := map[string]string{
		"title": trimRunes(in.Title, maxSendTitleRunes),
		"body":  trimRunes(body, maxSendBodyRunes),
		"html":  cardHTML,
		"data":  initData,
		"url":   in.URL,
	}
	params := map[string]any{
		"level":         level,
		"allow_queries": true,
	}
	if in.Group != "" {
		params["group"] = in.Group
	}
	if s.key != "" {
		sealed, err := seal(s.key, s.client.Token, fields)
		if err != nil {
			return nil, err
		}
		params["ciphertext"] = sealed
	} else {
		for k, v := range fields {
			if v != "" {
				params[k] = v
			}
		}
	}

	res, err := s.client.CallAny(ctx, "sendMessage", params, 0)
	if err != nil {
		return nil, err
	}
	var sent struct {
		ID int64 `json:"message_id"`
	}
	if err := json.Unmarshal(res, &sent); err != nil || sent.ID == 0 {
		return nil, errors.New("gateway did not return a message_id")
	}

	waiter := s.registerWaiter(sent.ID)
	defer s.unregisterWaiter(sent.ID)

	timer := time.NewTimer(wait)
	defer timer.Stop()

	select {
	case ev := <-waiter:
		if ev.err != nil {
			s.finishApprovalCard(ctx, sent.ID, "expired", "ERROR", "no", in.Title, detail, "Approval listener stopped")
			return nil, ev.err
		}
		choice := ev.choice
		approved := isChoiceApproved(choice, opts)
		cls, badge := "ok", strings.ToUpper(choice)
		if !approved {
			cls = "no"
		}
		if utf8.RuneCountInString(badge) > 16 {
			badge = "DECIDED"
		}
		ansCtx, ansCancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		_, _ = s.client.CallAny(ansCtx, "answerWidgetQuery", map[string]any{
			"widget_query_id": ev.queryID,
			"data":            badge,
		}, 0)
		ansCancel()
		s.finishApprovalCard(ctx, sent.ID, "decided", badge, cls, in.Title, detail, "Selected: "+choice)
		return map[string]any{
			"approved":   approved,
			"choice":     choice,
			"message_id": sent.ID,
			"timed_out":  false,
		}, nil
	case <-timer.C:
		s.finishApprovalCard(ctx, sent.ID, "expired", "EXPIRED", "exp", in.Title, detail, "Approval request timed out")
		return map[string]any{
			"approved":   false,
			"choice":     "",
			"message_id": sent.ID,
			"timed_out":  true,
		}, nil
	case <-ctx.Done():
		s.finishApprovalCard(ctx, sent.ID, "cancelled", "CANCELLED", "exp", in.Title, detail, "Approval request cancelled")
		return nil, ctx.Err()
	}
}

func (s *mcpServer) finishApprovalCard(ctx context.Context, msgID int64, status, badge, cls, title, detail, statusText string) {
	data := approvalDataJSON(status, badge, cls, title, detail, statusText)
	editParams := map[string]any{"message_id": msgID}
	if s.key != "" {
		if sealed, err := seal(s.key, s.client.Token, map[string]string{"data": data}); err == nil {
			editParams["ciphertext"] = sealed
		} else {
			return
		}
	} else {
		editParams["data"] = data
	}
	ectx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	_, _ = s.client.CallAny(ectx, "editMessageData", editParams, 0)
}

func (s *mcpServer) toolUpdateCard(ctx context.Context, raw json.RawMessage) (any, error) {
	var in struct {
		MessageID int64           `json:"message_id"`
		ID        string          `json:"id"`
		Data      json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return nil, fmt.Errorf("invalid arguments: %w", err)
	}
	if in.MessageID <= 0 && strings.TrimSpace(in.ID) == "" {
		return nil, errors.New("message_id or id is required")
	}
	data := compactRawJSON(in.Data)
	if data == "" {
		return nil, errors.New("data is required")
	}
	params := map[string]any{}
	if in.MessageID > 0 {
		params["message_id"] = in.MessageID
	}
	if strings.TrimSpace(in.ID) != "" {
		params["id"] = strings.TrimSpace(in.ID)
	}
	if s.key != "" {
		sealed, err := seal(s.key, s.client.Token, map[string]string{"data": data})
		if err != nil {
			return nil, err
		}
		params["ciphertext"] = sealed
	} else {
		params["data"] = data
	}
	if _, err := s.client.CallAny(ctx, "editMessageData", params, 0); err != nil {
		return nil, err
	}
	return map[string]any{"ok": true}, nil
}

func (s *mcpServer) toolDeleteMessage(ctx context.Context, raw json.RawMessage) (any, error) {
	var in struct {
		MessageID int64  `json:"message_id"`
		ID        string `json:"id"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return nil, fmt.Errorf("invalid arguments: %w", err)
	}
	if in.MessageID <= 0 && strings.TrimSpace(in.ID) == "" {
		return nil, errors.New("message_id or id is required")
	}
	params := map[string]any{}
	if in.MessageID > 0 {
		params["message_id"] = in.MessageID
	}
	if strings.TrimSpace(in.ID) != "" {
		params["id"] = strings.TrimSpace(in.ID)
	}
	if _, err := s.client.CallAny(ctx, "deleteMessage", params, 0); err != nil {
		return nil, err
	}
	return map[string]any{"ok": true}, nil
}

func compactRawJSON(raw json.RawMessage) string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return ""
	}
	// If caller passed a JSON string containing JSON, unwrap it cleanly.
	if len(trimmed) >= 2 && trimmed[0] == '"' {
		var s string
		if json.Unmarshal(raw, &s) == nil {
			trimmed = strings.TrimSpace(s)
		}
	}
	var buf bytes.Buffer
	if json.Compact(&buf, []byte(trimmed)) == nil {
		return buf.String()
	}
	return trimmed
}

func normalizeApprovalOptions(in []string) []string {
	var out []string
	for _, o := range in {
		o = trimBytesUTF8(strings.TrimSpace(o), maxQueryChoiceLen)
		if o != "" {
			out = append(out, o)
		}
		if len(out) == 4 {
			break
		}
	}
	if len(out) == 0 {
		return []string{"Approve", "Reject"}
	}
	return out
}

func isChoiceApproved(choice string, opts []string) bool {
	lower := strings.ToLower(strings.TrimSpace(choice))
	switch lower {
	case "reject", "rejected", "deny", "denied", "cancel", "canceled", "cancelled", "no", "abort", "拒绝", "取消", "不同意":
		return false
	}
	if len(opts) == 2 && strings.EqualFold(choice, opts[1]) {
		// Second option of a binary prompt is reject unless explicitly affirmative.
		switch lower {
		case "approve", "approved", "allow", "yes", "ok", "同意", "批准", "允许":
			return true
		}
		return false
	}
	return choice != ""
}

func trimBytesUTF8(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	for maxBytes > 0 && !utf8.RuneStart(s[maxBytes]) {
		maxBytes--
	}
	return s[:maxBytes]
}

func trimRunes(s string, maxRunes int) string {
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	r := []rune(s)
	return string(r[:maxRunes-1]) + "…"
}

func encodeJSONNoEscape(v any) string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
	return strings.TrimSuffix(buf.String(), "\n")
}

// approvalDataJSON guarantees the serialized JSON stays within widget.MaxData (1024 bytes)
// even when title/detail contain heavy JSON escaping (quotes, backslashes, newlines).
func approvalDataJSON(status, badge, cls, title, detail, statusText string) string {
	tCap, dCap, sCap := 180, 360, 120
	for {
		m := map[string]string{
			"status":     status,
			"badge":      badge,
			"cls":        cls,
			"title":      trimBytesUTF8(title, tCap),
			"detail":     trimBytesUTF8(detail, dCap),
			"statusText": trimBytesUTF8(statusText, sCap),
		}
		out := encodeJSONNoEscape(m)
		if len(out) <= widget.MaxData {
			return out
		}
		if dCap > 40 {
			dCap = dCap / 2
		} else if tCap > 40 {
			tCap = tCap / 2
		} else if sCap > 32 {
			sCap = sCap / 2
		} else {
			m["detail"] = ""
			m["title"] = trimBytesUTF8(title, 32)
			return encodeJSONNoEscape(m)
		}
	}
}

// ApprovalCard builds a compact, theme-adaptive, whitelist-clean HTML card
// with interactive buttons powered by TelegramWidget.request().
func ApprovalCard(options []string, link string) string {
	var b strings.Builder
	b.WriteString(`<style>`)
	b.WriteString(`.ap{padding:14px;border-radius:14px;background:rgba(127,127,127,.10)}`)
	b.WriteString(`.ap-hd{display:flex;flex-direction:row;align-items:center;gap:8px;margin-bottom:8px}`)
	b.WriteString(`.ap-tag{padding:2px 9px;border-radius:999px;font-size:11px;font-weight:700;background:#d97706;color:#fff}`)
	b.WriteString(`.ap-tag.ok{background:#12b76a}.ap-tag.no{background:#d92d20}.ap-tag.exp{background:#6d6d72}`)
	b.WriteString(`.ap-t{font-size:15px;font-weight:700}`)
	b.WriteString(`.ap-d{margin:0 0 12px;font-size:13.5px;line-height:19px;opacity:.82}`)
	b.WriteString(`.ap-row{display:flex;flex-direction:row;gap:8px;flex-wrap:wrap}`)
	b.WriteString(`.ap-btn{flex:1;min-width:92px;padding:9px 12px;border-radius:10px;border:0;font-size:14px;font-weight:600;background:#0a6ed1;color:#fff;text-align:center}`)
	b.WriteString(`.ap-btn.no{background:rgba(217,45,32,.14);color:#d92d20}`)
	b.WriteString(`.ap-btn.alt{background:rgba(127,127,127,.16);color:var(--tg-theme-text-color,#101828)}`)
	b.WriteString(`.ap-st{margin:10px 0 0;font-size:12.5px;opacity:.75}`)
	b.WriteString(`</style><div class="ap"><div class="ap-hd"><span id="tag" class="ap-tag {{cls}}">{{badge}}</span><span class="ap-t">{{title}}</span></div><p class="ap-d">{{detail}}</p><div id="btns" class="ap-row">`)
	for i, opt := range options {
		cls := "ap-btn"
		if !isChoiceApproved(opt, options) {
			cls = "ap-btn no"
		} else if i > 0 {
			cls = "ap-btn alt"
		}
		esc := html.EscapeString(opt)
		fmt.Fprintf(&b, `<button class="%s" data-choice="%s">%s</button>`, cls, esc, esc)
	}
	b.WriteString(`</div>`)
	if strings.HasPrefix(link, "https://") && len(link) <= 2048 {
		fmt.Fprintf(&b, `<p class="ap-st"><a href="%s">Open link</a></p>`, html.EscapeString(link))
	}
	b.WriteString(`<p id="st" class="ap-st">{{statusText}}</p></div><script>`)
	b.WriteString(`(function(){var done=false,busy=false,tag=document.getElementById("tag"),st=document.getElementById("st"),btns=document.getElementById("btns");`)
	b.WriteString(`function sync(){try{var d=JSON.parse(TelegramWidget.chatData||"{}");if(d.status&&d.status!=="pending"){done=true;busy=false;if(btns)btns.style.display="none";if(tag){tag.textContent=d.badge||d.status;tag.className="ap-tag "+(d.cls||"ok");}if(st)st.textContent=d.statusText||"";}}catch(e){}}`)
	b.WriteString(`sync();TelegramWidget.onEvent("chatDataChanged",sync);`)
	b.WriteString(`var list=document.querySelectorAll("button[data-choice]");for(var i=0;i<list.length;i++)(function(btn){btn.addEventListener("click",function(){if(done||busy)return;busy=true;var ch=btn.getAttribute("data-choice"),ok=btn.className.indexOf("no")<0;if(st)st.textContent="Sending: "+ch+"...";TelegramWidget.request(ch).then(function(ans){busy=false;if(done)return;done=true;if(btns)btns.style.display="none";if(tag){tag.textContent=ans||ch;tag.className="ap-tag "+(ok?"ok":"no");}if(st)st.textContent="Selected: "+ch;},function(err){busy=false;if(done)return;if(st)st.textContent="Failed: "+(err&&err.code?err.code:"ERROR");});});})(list[i]);})();`)
	b.WriteString(`</script>`)
	return b.String()
}
