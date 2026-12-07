package hooks

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"strings"
)

// flexString accepts a JSON string, number, or null and stores it as a string.
type flexString string

func (f *flexString) UnmarshalJSON(b []byte) error {
	b = bytes.TrimSpace(b)
	if len(b) == 0 || bytes.Equal(b, []byte("null")) {
		*f = ""
		return nil
	}
	if b[0] == '"' {
		var s string
		if err := json.Unmarshal(b, &s); err != nil {
			return err
		}
		*f = flexString(s)
		return nil
	}
	*f = flexString(string(b))
	return nil
}

// --- Sentry ---

type sentryEvent struct {
	Title       string     `json:"title"`
	Level       string     `json:"level"`
	Culprit     string     `json:"culprit"`
	Environment string     `json:"environment"`
	WebURL      string     `json:"web_url"`
	IssueID     flexString `json:"issue_id"`
	GroupID     flexString `json:"group_id"`
}

type sentryPayload struct {
	Action      string       `json:"action"`
	Project     string       `json:"project"`
	ProjectName string       `json:"project_name"`
	Level       string       `json:"level"`
	Message     string       `json:"message"`
	Culprit     string       `json:"culprit"`
	URL         string       `json:"url"`
	Event       *sentryEvent `json:"event"`
	Data        *struct {
		TriggeredRule string       `json:"triggered_rule"`
		WebURL        string       `json:"web_url"`
		Event         *sentryEvent `json:"event"`
		Issue         *struct {
			ID        flexString `json:"id"`
			ShortID   string     `json:"shortId"`
			Title     string     `json:"title"`
			Culprit   string     `json:"culprit"`
			Level     string     `json:"level"`
			Status    string     `json:"status"`
			Count     flexString `json:"count"`
			Permalink string     `json:"permalink"`
			Project   struct {
				Name string `json:"name"`
				Slug string `json:"slug"`
			} `json:"project"`
		} `json:"issue"`
		MetricAlert *struct {
			ID    flexString `json:"id"`
			Title string     `json:"title"`
		} `json:"metric_alert"`
	} `json:"data"`
}

// Sentry converts Sentry issue alert, error alert, and metric alert webhooks.
func Sentry(r Request) (url.Values, error) {
	var p sentryPayload
	if err := json.Unmarshal(r.Body, &p); err != nil {
		return nil, fmt.Errorf("invalid JSON body: %w", err)
	}
	var issueID, shortID, title, culprit, sev, project, env, count, link string
	if p.Data != nil {
		if iss := p.Data.Issue; iss != nil {
			issueID = string(iss.ID)
			shortID = iss.ShortID
			title = iss.Title
			culprit = iss.Culprit
			sev = iss.Level
			count = string(iss.Count)
			link = iss.Permalink
			project = firstNonEmpty(iss.Project.Slug, iss.Project.Name)
		}
		if ev := p.Data.Event; ev != nil {
			issueID = firstNonEmpty(issueID, string(ev.IssueID), string(ev.GroupID))
			title = firstNonEmpty(title, ev.Title)
			culprit = firstNonEmpty(culprit, ev.Culprit)
			sev = firstNonEmpty(sev, ev.Level)
			env = firstNonEmpty(env, ev.Environment)
			link = firstNonEmpty(link, ev.WebURL)
		}
		if ma := p.Data.MetricAlert; ma != nil {
			title = firstNonEmpty(title, ma.Title)
			if issueID == "" && string(ma.ID) != "" {
				issueID = "metric-" + string(ma.ID)
			}
		}
		culprit = firstNonEmpty(culprit, p.Data.TriggeredRule)
		link = firstNonEmpty(link, p.Data.WebURL)
	}
	if p.Event != nil {
		issueID = firstNonEmpty(issueID, string(p.Event.IssueID), string(p.Event.GroupID))
		title = firstNonEmpty(title, p.Event.Title)
		culprit = firstNonEmpty(culprit, p.Event.Culprit)
		sev = firstNonEmpty(sev, p.Event.Level)
		env = firstNonEmpty(env, p.Event.Environment)
		link = firstNonEmpty(link, p.Event.WebURL)
	}
	project = firstNonEmpty(project, p.ProjectName, p.Project)
	title = firstNonEmpty(title, p.Message)
	culprit = firstNonEmpty(culprit, p.Culprit)
	actLower := strings.ToLower(strings.TrimSpace(p.Action))
	if sev == "" && p.Level == "" {
		switch actLower {
		case "warning":
			sev = "warning"
		case "critical":
			sev = "fatal"
		}
	}
	sev = strings.ToLower(firstNonEmpty(sev, p.Level, "error"))
	link = firstNonEmpty(link, p.URL)

	if title == "" && culprit == "" && project == "" {
		return nil, ErrIgnored
	}
	if title == "" {
		title = "Sentry alert"
	}

	resolved := actLower == "resolved"
	passiveAct := actLower == "ignored" || actLower == "archived" || actLower == "assigned"
	fullTitle := title
	if project != "" {
		fullTitle = fmt.Sprintf("[%s] %s", project, title)
	}
	if resolved {
		fullTitle = "[RESOLVED] " + fullTitle
	}

	var bodyParts []string
	if culprit != "" {
		bodyParts = append(bodyParts, culprit)
	}
	if env != "" {
		bodyParts = append(bodyParts, "env: "+env)
	}
	if count != "" {
		bodyParts = append(bodyParts, "events: "+count)
	}
	body := strings.Join(bodyParts, " · ")
	if body == "" {
		body = title
	}

	v := url.Values{}
	v.Set("title", trunc(fullTitle, 250))
	v.Set("body", trunc(body, 1000))
	set(v, "group", firstNonEmpty(project, "sentry"))
	set(v, "url", link)
	if issueID != "" {
		v.Set("id", stableID("sentry", issueID))
	}

	badge, color := strings.ToUpper(sev), "#d92d20"
	switch {
	case resolved:
		v.Set("level", "passive")
		badge, color = "RESOLVED", "#12b76a"
	case passiveAct:
		v.Set("level", "passive")
		badge, color = strings.ToUpper(actLower), "#64748b"
	case sev == "fatal" || sev == "error":
		v.Set("level", "timeSensitive")
		color = "#d92d20"
	case sev == "warning":
		v.Set("level", "active")
		color = "#d97706"
	default:
		v.Set("level", "active")
		color = "#2563eb"
	}

	v.Set("html", renderCard(cardSpec{
		Badge:   badge,
		Color:   color,
		Meta:    firstNonEmpty(shortID, project),
		Title:   title,
		Summary: culprit,
		Fields: []cardField{
			{Label: "Project", Value: project},
			{Label: "Env", Value: env},
			{Label: "Events", Value: count},
		},
		Link:    link,
		LinkTxt: "Open in Sentry",
	}))
	return v, nil
}

// --- Uptime Kuma ---

type uptimeKumaPayload struct {
	Heartbeat *struct {
		MonitorID int      `json:"monitorID"`
		Status    *int     `json:"status"`
		Time      string   `json:"time"`
		Msg       string   `json:"msg"`
		Ping      *float64 `json:"ping"`
	} `json:"heartbeat"`
	Monitor *struct {
		ID   int    `json:"id"`
		Name string `json:"name"`
		URL  string `json:"url"`
		Type string `json:"type"`
	} `json:"monitor"`
	Msg string `json:"msg"`
}

// UptimeKuma converts Uptime Kuma webhook notifications. Each monitor reuses
// its monitor id as the Honk message id so recovery updates the down alert.
func UptimeKuma(r Request) (url.Values, error) {
	var p uptimeKumaPayload
	if err := json.Unmarshal(r.Body, &p); err != nil {
		return nil, fmt.Errorf("invalid JSON body: %w", err)
	}
	if p.Heartbeat == nil && p.Monitor == nil && strings.TrimSpace(p.Msg) == "" {
		return nil, ErrIgnored
	}

	name := "Monitor"
	var monitorID int
	var targetURL string
	if p.Monitor != nil {
		name = firstNonEmpty(p.Monitor.Name, name)
		monitorID = p.Monitor.ID
		targetURL = p.Monitor.URL
	}
	if p.Heartbeat != nil && monitorID == 0 {
		monitorID = p.Heartbeat.MonitorID
	}

	badge, color, level := "UPTIME KUMA", "#2563eb", "active"
	var detail, pingStr, atTime string
	if p.Heartbeat != nil {
		detail = p.Heartbeat.Msg
		atTime = p.Heartbeat.Time
		if p.Heartbeat.Ping != nil && *p.Heartbeat.Ping >= 0 && !math.IsNaN(*p.Heartbeat.Ping) && !math.IsInf(*p.Heartbeat.Ping, 0) {
			pv := *p.Heartbeat.Ping
			if math.Trunc(pv) == pv {
				pingStr = fmt.Sprintf("%.0f ms", pv)
			} else {
				pingStr = fmt.Sprintf("%.1f ms", pv)
			}
		}
		if p.Heartbeat.Status != nil {
			switch *p.Heartbeat.Status {
			case 0:
				badge, color, level = "DOWN", "#d92d20", "timeSensitive"
			case 1:
				badge, color, level = "UP", "#12b76a", "passive"
			case 2:
				badge, color, level = "PENDING", "#d97706", "active"
			case 3:
				badge, color, level = "MAINTENANCE", "#2563eb", "passive"
			}
		}
	}
	summary := firstNonEmpty(detail, p.Msg, badge)
	title := fmt.Sprintf("[%s] %s", badge, name)

	v := url.Values{}
	v.Set("title", trunc(title, 250))
	v.Set("body", trunc(summary, 1000))
	v.Set("level", level)
	set(v, "group", "uptimekuma")
	set(v, "url", targetURL)
	if monitorID > 0 {
		v.Set("id", fmt.Sprintf("uk-%d", monitorID))
	}
	v.Set("html", renderCard(cardSpec{
		Badge:   badge,
		Color:   color,
		Meta:    pingStr,
		Title:   name,
		Summary: summary,
		Fields: []cardField{
			{Label: "Target", Value: targetURL},
			{Label: "Latency", Value: pingStr},
			{Label: "Time", Value: atTime},
		},
		Link:    targetURL,
		LinkTxt: "Open target",
	}))
	return v, nil
}

// --- GitLab ---

type gitlabPayload struct {
	ObjectKind        string `json:"object_kind"`
	EventName         string `json:"event_name"`
	Ref               string `json:"ref"`
	UserName          string `json:"user_name"`
	UserUsername      string `json:"user_username"`
	TotalCommitsCount int    `json:"total_commits_count"`
	// Release fields
	Action      string `json:"action"`
	Tag         string `json:"tag"`
	Name        string `json:"name"`
	Description string `json:"description"`
	URL         string `json:"url"`
	Project     struct {
		Name              string `json:"name"`
		PathWithNamespace string `json:"path_with_namespace"`
		WebURL            string `json:"web_url"`
	} `json:"project"`
	User struct {
		Name     string `json:"name"`
		Username string `json:"username"`
	} `json:"user"`
	Commit *struct {
		Message string `json:"message"`
		URL     string `json:"url"`
	} `json:"commit"`
	Commits []struct {
		Message string `json:"message"`
		URL     string `json:"url"`
	} `json:"commits"`
	ObjectAttributes *struct {
		ID           int64    `json:"id"`
		IID          int      `json:"iid"`
		Ref          string   `json:"ref"`
		Status       string   `json:"status"`
		Action       string   `json:"action"`
		State        string   `json:"state"`
		Title        string   `json:"title"`
		URL          string   `json:"url"`
		SourceBranch string   `json:"source_branch"`
		TargetBranch string   `json:"target_branch"`
		Duration     *float64 `json:"duration"`
	} `json:"object_attributes"`
}

// GitLab converts GitLab repository/project webhooks (pipeline, merge_request,
// issue, push, tag_push, release).
func GitLab(r Request) (url.Values, error) {
	var p gitlabPayload
	if err := json.Unmarshal(r.Body, &p); err != nil {
		return nil, fmt.Errorf("invalid JSON body: %w", err)
	}
	kind := firstNonEmpty(p.ObjectKind, p.EventName, r.Header.Get("X-Gitlab-Event"), r.Query.Get("event"))
	if kind == "" {
		return nil, fmt.Errorf("missing object_kind or X-Gitlab-Event")
	}
	repo := firstNonEmpty(p.Project.PathWithNamespace, p.Project.Name, "gitlab")
	actor := firstNonEmpty(p.User.Username, p.User.Name, p.UserUsername, p.UserName)

	v := url.Values{}
	set(v, "group", repo)
	set(v, "url", p.Project.WebURL)

	switch {
	case kind == "pipeline" && p.ObjectAttributes != nil:
		oa := p.ObjectAttributes
		v.Set("id", stableID("gl-pipe", repo, oa.Ref))
		v.Set("title", trunc(fmt.Sprintf("%s pipeline: %s", repo, oa.Status), 250))
		msg := ""
		if p.Commit != nil {
			msg = firstLine(p.Commit.Message)
		}
		body := fmt.Sprintf("#%d on %s", oa.ID, oa.Ref)
		if msg != "" {
			body += "\n" + msg
		}
		v.Set("body", body)
		link := oa.URL
		if link == "" && p.Project.WebURL != "" && oa.ID > 0 {
			link = fmt.Sprintf("%s/-/pipelines/%d", strings.TrimRight(p.Project.WebURL, "/"), oa.ID)
		}
		set(v, "url", link)
		color := "#64748b"
		switch oa.Status {
		case "failed":
			v.Set("level", "timeSensitive")
			color = "#d92d20"
		case "success":
			v.Set("level", "active")
			color = "#12b76a"
		case "running", "pending", "created":
			v.Set("level", "passive")
			color = "#d97706"
		default:
			v.Set("level", "passive")
		}
		dur := ""
		if oa.Duration != nil && *oa.Duration > 0 && !math.IsNaN(*oa.Duration) && !math.IsInf(*oa.Duration, 0) {
			dur = fmt.Sprintf("%ds", int(math.Round(*oa.Duration)))
		}
		v.Set("html", renderCard(cardSpec{
			Badge:   "PIPELINE " + strings.ToUpper(oa.Status),
			Color:   color,
			Meta:    fmt.Sprintf("#%d · %s", oa.ID, oa.Ref),
			Title:   repo,
			Summary: msg,
			Fields: []cardField{
				{Label: "Branch", Value: oa.Ref},
				{Label: "By", Value: actor},
				{Label: "Duration", Value: dur},
			},
			Link:    link,
			LinkTxt: "View pipeline",
		}))
	case (kind == "merge_request" || kind == "issue") && p.ObjectAttributes != nil:
		oa := p.ObjectAttributes
		label := "issue"
		prefix := "#"
		if kind == "merge_request" {
			label = "MR"
			prefix = "!"
		}
		act := firstNonEmpty(oa.Action, oa.State, "updated")
		v.Set("id", stableID("gl-"+kind, repo, fmt.Sprint(oa.IID)))
		v.Set("title", trunc(fmt.Sprintf("%s %s %s%d %s", repo, label, prefix, oa.IID, act), 250))
		v.Set("body", trunc(fmt.Sprintf("%s (by %s)", oa.Title, firstNonEmpty(actor, "GitLab")), 1000))
		set(v, "url", oa.URL)
		v.Set("level", "passive")
		color := "#2563eb"
		switch act {
		case "merge", "merged":
			color = "#7c3aed"
		case "open", "opened", "reopen":
			color = "#12b76a"
		case "close", "closed":
			color = "#64748b"
		}
		fields := []cardField{
			{Label: "Project", Value: repo},
			{Label: "By", Value: actor},
		}
		if oa.SourceBranch != "" && oa.TargetBranch != "" {
			fields = append(fields, cardField{Label: "Flow", Value: oa.SourceBranch + " → " + oa.TargetBranch})
		}
		v.Set("html", renderCard(cardSpec{
			Badge:   strings.ToUpper(label + " " + act),
			Color:   color,
			Meta:    fmt.Sprintf("%s%d", prefix, oa.IID),
			Title:   oa.Title,
			Fields:  fields,
			Link:    oa.URL,
			LinkTxt: "View " + label,
		}))
	case kind == "push" || kind == "tag_push":
		branch := strings.TrimPrefix(strings.TrimPrefix(p.Ref, "refs/heads/"), "refs/tags/")
		n := p.TotalCommitsCount
		if n == 0 {
			n = len(p.Commits)
		}
		badge := "PUSH"
		if kind == "tag_push" {
			badge = "TAG"
		}
		v.Set("title", trunc(fmt.Sprintf("%s: %d commit(s) to %s", repo, n, branch), 250))
		summary := ""
		link := p.Project.WebURL
		if len(p.Commits) > 0 {
			last := p.Commits[len(p.Commits)-1]
			summary = firstLine(last.Message)
			if last.URL != "" {
				link = last.URL
			}
		}
		body := "by " + firstNonEmpty(actor, "GitLab")
		if summary != "" {
			body += "\n" + summary
		}
		v.Set("body", body)
		set(v, "url", link)
		v.Set("level", "passive")
		v.Set("html", renderCard(cardSpec{
			Badge:   badge,
			Color:   "#2563eb",
			Meta:    branch,
			Title:   v.Get("title"),
			Summary: summary,
			Fields: []cardField{
				{Label: "By", Value: actor},
				{Label: "Commits", Value: fmt.Sprint(n)},
			},
			Link:    link,
			LinkTxt: "View commit",
		}))
	case kind == "release":
		title := fmt.Sprintf("%s %s %s", repo, firstNonEmpty(p.Name, p.Tag), firstNonEmpty(p.Action, "created"))
		v.Set("title", trunc(title, 250))
		v.Set("body", trunc(firstNonEmpty(p.Description, p.Tag), 1000))
		set(v, "url", firstNonEmpty(p.URL, p.Project.WebURL))
		set(v, "copy", p.Tag)
		v.Set("level", "active")
		v.Set("html", renderCard(cardSpec{
			Badge:   "RELEASE",
			Color:   "#7c3aed",
			Meta:    p.Tag,
			Title:   firstNonEmpty(p.Name, p.Tag),
			Summary: firstLine(p.Description),
			Fields: []cardField{
				{Label: "Project", Value: repo},
				{Label: "Tag", Value: p.Tag},
			},
			Link:    firstNonEmpty(p.URL, p.Project.WebURL),
			LinkTxt: "View release",
		}))
	default:
		v.Set("title", trunc(fmt.Sprintf("%s %s", repo, kind), 250))
		v.Set("body", fmt.Sprintf("%s event by %s", kind, firstNonEmpty(actor, "GitLab")))
		v.Set("level", "passive")
	}
	return v, nil
}

// --- Stripe ---

type stripePayload struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Livemode bool   `json:"livemode"`
	Data     struct {
		Object struct {
			ID               string `json:"id"`
			Amount           *int64 `json:"amount"`
			AmountPaid       *int64 `json:"amount_paid"`
			AmountDue        *int64 `json:"amount_due"`
			AmountTotal      *int64 `json:"amount_total"`
			Currency         string `json:"currency"`
			Status           string `json:"status"`
			CustomerEmail    string `json:"customer_email"`
			CustomerName     string `json:"customer_name"`
			ReceiptEmail     string `json:"receipt_email"`
			Description      string `json:"description"`
			HostedInvoiceURL string `json:"hosted_invoice_url"`
			ReceiptURL       string `json:"receipt_url"`
			LastPaymentError *struct {
				Message string `json:"message"`
			} `json:"last_payment_error"`
		} `json:"object"`
	} `json:"data"`
}

var zeroDecimalCurrencies = map[string]bool{
	"bif": true, "clp": true, "djf": true, "gnf": true, "jpy": true,
	"kmf": true, "krw": true, "mga": true, "pyg": true, "rwf": true,
	"ugx": true, "vnd": true, "vuv": true, "xaf": true, "xof": true, "xpf": true,
}

var threeDecimalCurrencies = map[string]bool{
	"bhd": true, "jod": true, "kwd": true, "omr": true, "tnd": true,
}

func formatStripeMoney(amount *int64, currency string) string {
	if amount == nil || currency == "" {
		return ""
	}
	cur := strings.ToLower(strings.TrimSpace(currency))
	code := strings.ToUpper(cur)
	val := *amount
	if zeroDecimalCurrencies[cur] {
		return fmt.Sprintf("%s %d", code, val)
	}
	neg := ""
	var mag uint64
	if val < 0 {
		neg = "-"
		mag = uint64(-(val + 1)) + 1 // avoids int64 MinInt64 overflow
	} else {
		mag = uint64(val)
	}
	if threeDecimalCurrencies[cur] {
		return fmt.Sprintf("%s %s%d.%03d", code, neg, mag/1000, mag%1000)
	}
	return fmt.Sprintf("%s %s%d.%02d", code, neg, mag/100, mag%100)
}

// Stripe converts Stripe webhook events (payments, invoices, subscriptions,
// disputes) into concise payment cards.
func Stripe(r Request) (url.Values, error) {
	var p stripePayload
	if err := json.Unmarshal(r.Body, &p); err != nil {
		return nil, fmt.Errorf("invalid JSON body: %w", err)
	}
	if strings.TrimSpace(p.Type) == "" {
		return nil, fmt.Errorf("missing Stripe event type")
	}
	o := p.Data.Object
	evLower := strings.ToLower(p.Type)
	preferDue := strings.Contains(evLower, "failed") || strings.Contains(evLower, "uncollectible") ||
		strings.Contains(evLower, "requires_action") || strings.Contains(evLower, "finalized") ||
		strings.Contains(evLower, "upcoming") || o.Status == "open"
	var amtPtr *int64
	switch {
	case o.Amount != nil:
		amtPtr = o.Amount
	case preferDue && o.AmountDue != nil:
		amtPtr = o.AmountDue
	case o.AmountPaid != nil && (*o.AmountPaid != 0 || o.AmountDue == nil || *o.AmountDue == 0):
		amtPtr = o.AmountPaid
	case o.AmountTotal != nil:
		amtPtr = o.AmountTotal
	case o.AmountDue != nil:
		amtPtr = o.AmountDue
	}
	money := formatStripeMoney(amtPtr, o.Currency)
	customer := firstNonEmpty(o.CustomerEmail, o.ReceiptEmail, o.CustomerName)
	errMsg := ""
	if o.LastPaymentError != nil {
		errMsg = o.LastPaymentError.Message
	}

	level, color := "passive", "#2563eb"
	switch {
	case strings.Contains(evLower, "failed") || strings.Contains(evLower, "dispute") || strings.Contains(evLower, "uncollectible") || strings.Contains(evLower, "requires_action"):
		level, color = "timeSensitive", "#d92d20"
	case strings.Contains(evLower, "succeeded") || strings.Contains(evLower, "paid") || strings.Contains(evLower, "completed"):
		level, color = "active", "#12b76a"
	case strings.Contains(evLower, "deleted") || strings.Contains(evLower, "canceled"):
		level, color = "active", "#d97706"
	}

	mode := "TEST"
	if p.Livemode {
		mode = "LIVE"
	}
	title := "Stripe: " + p.Type
	if money != "" {
		title = fmt.Sprintf("%s (%s)", title, money)
	}
	var bodyParts []string
	if errMsg != "" {
		bodyParts = append(bodyParts, errMsg)
	}
	if customer != "" {
		bodyParts = append(bodyParts, customer)
	}
	if o.Description != "" {
		bodyParts = append(bodyParts, o.Description)
	}
	if o.ID != "" {
		bodyParts = append(bodyParts, o.ID)
	}
	body := strings.Join(bodyParts, " · ")
	if body == "" {
		body = p.Type
	}
	link := firstNonEmpty(o.HostedInvoiceURL, o.ReceiptURL)

	v := url.Values{}
	v.Set("title", trunc(title, 250))
	v.Set("body", trunc(body, 1000))
	v.Set("level", level)
	set(v, "group", "stripe")
	set(v, "url", link)
	set(v, "copy", o.ID)
	if o.ID != "" {
		v.Set("id", stableID("stripe", o.ID))
	} else if p.ID != "" {
		v.Set("id", stableID("stripe", p.ID))
	}

	v.Set("html", renderCard(cardSpec{
		Badge:   strings.ToUpper(strings.ReplaceAll(p.Type, ".", " ")),
		Color:   color,
		Meta:    mode,
		Title:   firstNonEmpty(money, p.Type),
		Summary: firstNonEmpty(errMsg, o.Description),
		Fields: []cardField{
			{Label: "Customer", Value: customer},
			{Label: "Status", Value: o.Status},
			{Label: "Object", Value: o.ID},
		},
		Link:    link,
		LinkTxt: "View receipt",
	}))
	return v, nil
}

func stableID(prefix string, parts ...string) string {
	sum := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return prefix + "-" + hex.EncodeToString(sum[:8])
}
