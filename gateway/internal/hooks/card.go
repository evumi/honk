package hooks

import (
	"fmt"
	"html"
	"net/url"
	"strings"
)

type cardField struct {
	Label string
	Value string
}

type cardSpec struct {
	Badge   string
	Color   string
	Meta    string
	Title   string
	Summary string
	Fields  []cardField
	Items   []string
	Link    string
	LinkTxt string
}

// cardStyle is shared by the built-in webhook cards. It adapts to light and
// dark mode via prefers-color-scheme and loads no external resources.
const cardStyle = `<style>` +
	`.hc{padding:12px 14px;border-radius:10px;background:rgba(127,127,127,.07);font-size:13px;line-height:1.45}` +
	`.hc-top{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}` +
	`.hc-pill{display:inline-block;padding:2px 9px;border-radius:999px;color:#fff;font-size:11px;font-weight:700}` +
	`.hc-meta{font-size:11px;color:#667085}` +
	`.hc-t{margin:0 0 6px;font-size:15px;font-weight:600;color:#101828}` +
	`.hc-p{margin:0 0 6px;color:#475467}` +
	`.hc-kv{display:flex;flex-wrap:wrap;gap:6px 14px;margin:6px 0}` +
	`.hc-k{font-size:11px;color:#667085}` +
	`.hc-v{font-size:12px;font-weight:600;color:#101828}` +
	`.hc-ul{margin:4px 0 6px;padding-left:18px;color:#344054}` +
	`.hc-a{display:inline-block;margin-top:4px;font-size:12px;font-weight:600;text-decoration:none}` +
	`@media (prefers-color-scheme:dark){` +
	`.hc{background:rgba(255,255,255,.06)}` +
	`.hc-t,.hc-v{color:#f2f4f7}` +
	`.hc-p,.hc-ul{color:#d0d5dd}` +
	`.hc-meta,.hc-k{color:#98a2b3}` +
	`}</style>`

func safeHexColor(c string) string {
	if len(c) >= 4 && len(c) <= 9 && c[0] == '#' {
		ok := true
		for i := 1; i < len(c); i++ {
			ch := c[i]
			if !((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F')) {
				ok = false
				break
			}
		}
		if ok {
			return c
		}
	}
	return "#2563eb"
}

func safeCardLink(raw string) string {
	raw = strings.TrimSpace(strings.ReplaceAll(raw, "\x00", ""))
	if raw == "" || len(raw) > maxURL {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return ""
	}
	return raw
}

func cleanCardText(s string, maxRunes int) string {
	return html.EscapeString(trunc(strings.ReplaceAll(s, "\x00", ""), maxRunes))
}

func renderCard(c cardSpec) string {
	color := safeHexColor(c.Color)
	var b strings.Builder
	b.WriteString(cardStyle)
	fmt.Fprintf(&b, `<div class="hc" style="border-left:3px solid %s">`, color)
	if c.Badge != "" || c.Meta != "" {
		b.WriteString(`<div class="hc-top">`)
		if c.Badge != "" {
			fmt.Fprintf(&b, `<span class="hc-pill" style="background:%s">%s</span>`, color, cleanCardText(c.Badge, 40))
		}
		if c.Meta != "" {
			fmt.Fprintf(&b, `<span class="hc-meta">%s</span>`, cleanCardText(c.Meta, 60))
		}
		b.WriteString(`</div>`)
	}
	if c.Title != "" {
		fmt.Fprintf(&b, `<h3 class="hc-t">%s</h3>`, cleanCardText(c.Title, 140))
	}
	if c.Summary != "" {
		fmt.Fprintf(&b, `<p class="hc-p">%s</p>`, cleanCardText(c.Summary, 260))
	}
	if len(c.Fields) > 0 {
		b.WriteString(`<div class="hc-kv">`)
		for _, f := range c.Fields {
			if strings.TrimSpace(f.Value) == "" {
				continue
			}
			fmt.Fprintf(&b, `<div><div class="hc-k">%s</div><div class="hc-v">%s</div></div>`,
				cleanCardText(f.Label, 32), cleanCardText(f.Value, 80))
		}
		b.WriteString(`</div>`)
	}
	if len(c.Items) > 0 {
		b.WriteString(`<ul class="hc-ul">`)
		for _, it := range c.Items {
			fmt.Fprintf(&b, `<li>%s</li>`, cleanCardText(it, 160))
		}
		b.WriteString(`</ul>`)
	}
	if link := safeCardLink(c.Link); link != "" {
		txt := c.LinkTxt
		if txt == "" {
			txt = "Open"
		}
		fmt.Fprintf(&b, `<a class="hc-a" style="color:%s" href="%s">%s →</a>`, color, html.EscapeString(link), cleanCardText(txt, 40))
	}
	b.WriteString(`</div>`)
	return b.String()
}
