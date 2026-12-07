package widget

import (
	"strings"
	"testing"
)

func TestCleanKeepsCard(t *testing.T) {
	src := `<div style="padding:12px"><span class="pill">{{status}}</span><h3>{{service}}</h3>` +
		`<a href="{{url}}">查看</a><a href="https://example.com">ok</a><table><tr><td colspan="2">x</td></tr></table>` +
		`<svg viewBox="0 0 10 10"><linearGradient id="g"></linearGradient><use href="#g"></use></svg></div>`
	got, err := Clean(src)
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := Clean(`<svg><rect fill="url(#g)" stroke="url( '#g' )" width="1"></rect></svg>`); !strings.Contains(got, `fill="url(#g)"`) || !strings.Contains(got, `stroke="url( &#39;#g&#39; )"`) {
		t.Errorf("same-document url() dropped: %s", got)
	}
	for _, want := range []string{`style="padding:12px"`, `{{status}}`, `href="{{url}}"`, `href="https://example.com"`, `colspan="2"`, `viewBox="0 0 10 10"`, `href="#g"`, `linearGradient`} {
		if !strings.Contains(got, want) {
			t.Errorf("cleaned HTML lost %q:\n%s", want, got)
		}
	}
}

func TestCleanRemovesActiveContent(t *testing.T) {
	cases := map[string]string{
		"script src":    `<div>a<script src="https://evil/x.js"></script></div>`,
		"module":        `<script type="module">import x from "https://evil/m.js"</script>`,
		"json script":   `<script type="text/plain">evil</script>`,
		"svg script":    `<svg><script>evil()</script></svg>`,
		"escaped":       `<script><!--<script></script><a href="https://evil/x">x</a></script>`,
		"handler":       `<button onclick="x()">b</button>`,
		"iframe":        `<iframe src="https://evil"></iframe>`,
		"remote img":    `<img src="https://evil/p.png">`,
		"javascript a":  `<a href="javascript:alert(1)">x</a>`,
		"http a":        `<a href="http://plain">x</a>`,
		"css url":       `<div style="background:url(https://evil/t.png)">x</div>`,
		"css import":    `<style>@import "https://evil/a.css";</style>`,
		"css escape":    `<div style="background:u\72l(https://evil)">x</div>`,
		"image-set":     `<div style="background-image:image-set('https://evil/p.png' 1x)">x</div>`,
		"webkit set":    `<style>.a{background:-webkit-image-set("https://evil/p.png" 1x)}</style>`,
		"cross-fade":    `<div style="background:cross-fade('https://evil/a.png', red 50%)">x</div>`,
		"input":         `<input value="x">`,
		"remote use":    `<svg><use href="https://evil/s.svg#a"></use></svg>`,
		"xlink":         `<svg><a xlink:href="javascript:x">y</a></svg>`,
		"form":          `<form action="https://evil"><button>go</button></form>`,
		"svg on":        `<svg onload="x()"></svg>`,
		"foreignObject": `<svg><foreignObject><div>x</div></foreignObject></svg>`,
		"svg fill url":  `<svg><rect fill="url(https://evil/p.svg#g)" mask="url( 'https://evil/m' )"></rect></svg>`,
		"svg filter":    `<svg><g filter="URL(//evil/f.svg#f)"></g></svg>`,
		"svg escape":    `<svg><path stroke="u\72l(https://evil/s)"></path></svg>`,
	}
	bad := []string{"<script", "evil", "onclick", "iframe", "https://evil", "javascript:", "http://plain", "@import", `\72`, "<input", "onload", "<form", "foreignobject", "foreignObject"}
	for name, src := range cases {
		got, err := Clean(src)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		for _, b := range bad {
			if strings.Contains(got, b) {
				t.Errorf("%s: cleaned HTML still has %q: %s", name, b, got)
			}
		}
	}
}

func TestCleanKeepsInlineScript(t *testing.T) {
	src := `<p id="n">{{n}}</p><button id="b">+1</button>` +
		`<script type="text/javascript" defer>document.getElementById("b").addEventListener("click", () => { if (1 < 2 && "</p>") n++ })</script>`
	got, err := Clean(src)
	if err != nil {
		t.Fatal(err)
	}
	want := `<script>document.getElementById("b").addEventListener("click", () => { if (1 < 2 && "</p>") n++ })</script>`
	// "<script" only counts as a tag: comparisons like i<scriptCount stay.
	if got, _ := Clean(`<script>var i = 0, scriptCount = 2; if (i<scriptCount) i++</script>`); !strings.Contains(got, "i<scriptCount") {
		t.Errorf("script with <scriptCount dropped: %q", got)
	}
	if !strings.Contains(got, want) {
		t.Errorf("inline script changed:\n got %s\nwant %s", got, want)
	}
	// The script counts towards the size limits like the rest of the card.
	if _, err := Clean("<script>" + strings.Repeat("x", MaxRaw) + "</script>"); err != ErrTooLarge {
		t.Errorf("script over limit: got %v", err)
	}
}

func TestCleanKeepsStyleSheet(t *testing.T) {
	// A card written as for a Telegram widget: a <style> block in <head>,
	// classes and ids, media queries, custom properties and {{key}} in both.
	sheet := `:root { --accent: #f00 } .card > .title, #x { color: var(--accent) } ` +
		`.status-{{status}} .pill { background: {{tone}} } ` +
		`@media (prefers-color-scheme: dark) { .card { color: light-dark(#000, #fff) } }`
	src := `<html><head><style>` + sheet + `</style></head><body>` +
		`<div class="card status-{{status}}"><p class="title" id="x">t</p><span class="pill">{{label}}</span></div></body></html>`
	got, err := Clean(src)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"<style>" + sheet + "</style>", `class="card status-{{status}}"`, `class="title" id="x"`, `class="pill"`} {
		if !strings.Contains(got, want) {
			t.Errorf("cleaned HTML lost %q:\n%s", want, got)
		}
	}
}

func TestCleanKeepsDataImage(t *testing.T) {
	src := `<img src="data:image/png;base64,iVBORw0KGgo=" alt="x"><div style="background:url(data:image/png;base64,iVBO)">y</div>`
	got, err := Clean(src)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(got, `src="data:image/png;base64,iVBORw0KGgo="`) || !strings.Contains(got, `url(data:image/png`) {
		t.Errorf("data: images were removed: %s", got)
	}
}

func TestCleanLimits(t *testing.T) {
	if _, err := Clean(strings.Repeat("a", MaxRaw+1)); err != ErrTooLarge {
		t.Errorf("raw over limit: got %v", err)
	}
	// Random-looking text barely compresses, so 8 KB of it is over 4 KB zlib.
	var b strings.Builder
	x := uint32(1)
	for b.Len() < 8*1024 {
		x = x*1664525 + 1013904223
		b.WriteByte(byte('a' + x>>27%26))
	}
	if _, err := Clean("<p>" + b.String() + "</p>"); err != ErrTooLarge {
		t.Errorf("compressed over limit: got %v", err)
	}
	if _, err := Clean("<p>a\x00b</p>"); err != ErrInvalid {
		t.Errorf("NUL: got %v", err)
	}
	if got, err := Clean(""); got != "" || err != nil {
		t.Errorf("empty: got %q, %v", got, err)
	}
}

func TestCleanRejectsSVGStyleChildren(t *testing.T) {
	cases := []struct {
		name string
		src  string
		bad  []string
	}{
		{
			name: "svg style image tracking pixel",
			src:  `<svg><style><image href="https://evil.example/t.png"/></style><rect width="1" height="1"/></svg>`,
			bad:  []string{"evil.example", "<image", "<style"},
		},
		{
			name: "svg style script",
			src:  `<svg><style><script href="https://evil.example/x.js"/></style></svg>`,
			bad:  []string{"evil.example", "<script", "<style"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rep, err := Inspect(tc.src)
			if err != nil {
				t.Fatalf("Inspect failed: %v", err)
			}
			for _, bad := range tc.bad {
				if strings.Contains(strings.ToLower(rep.HTML), bad) {
					t.Errorf("sanitized HTML still contains %q: %s", bad, rep.HTML)
				}
			}
			if len(rep.Removed) == 0 {
				t.Errorf("expected removed items for %s, got none", tc.name)
			}
		})
	}
}

func TestCleanDepthAndRemovedCap(t *testing.T) {
	deep := strings.Repeat("<div>", 150) + "ok" + strings.Repeat("</div>", 150)
	got, err := Clean(deep)
	if err != nil {
		t.Fatalf("deep clean failed: %v", err)
	}
	if strings.Contains(got, "ok") {
		// Nodes beyond MaxDepth (128) are dropped safely without recursion overflow.
		t.Errorf("expected deep leaf beyond MaxDepth to be dropped: len=%d", len(got))
	}

	var b strings.Builder
	for i := 0; i < 200; i++ {
		b.WriteString("<x")
		b.WriteByte(byte('a' + (i/26)%26))
		b.WriteByte(byte('a' + i%26))
		b.WriteString("></x")
		b.WriteByte(byte('a' + (i/26)%26))
		b.WriteByte(byte('a' + i%26))
		b.WriteString(">")
	}
	rep, err := Inspect(b.String())
	if err != nil {
		t.Fatalf("many unknown tags failed: %v", err)
	}
	if len(rep.Removed) > maxRemoved {
		t.Errorf("removed len = %d, want <= %d", len(rep.Removed), maxRemoved)
	}
}
