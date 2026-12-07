// The docs page: sidebar search, the section being read, the jump menu on
// narrow screens and the copy buttons. Tabs come from site.js.
(function () {
  'use strict';

  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  ready(function () {
    var nav = document.getElementById('docs-nav');
    var links = nav ? Array.prototype.slice.call(nav.querySelectorAll('a[href^="#"]')) : [];
    var sections = links.map(function (a) { return document.getElementById(a.getAttribute('href').slice(1)); });

    // Search: matches the link's text in both languages, its keywords and the
    // section's text. Non-matching links and sections are hidden.
    var q = document.getElementById('docs-q');
    var empty = nav && nav.querySelector('.empty');
    var noMatch = document.getElementById('no-match');
    function filter() {
      var term = (q.value || '').trim().toLowerCase();
      var shown = 0;
      links.forEach(function (a, i) {
        var sec = sections[i];
        var hay = (a.textContent + ' ' + (a.getAttribute('data-k') || '') + ' ' + (term.length > 2 && sec ? sec.textContent : '')).toLowerCase();
        var on = !term || hay.indexOf(term) >= 0;
        a.hidden = !on;
        if (sec) sec.hidden = !on;
        if (on) shown++;
      });
      var groups = nav.querySelectorAll('.grp');
      for (var g = 0; g < groups.length; g++) groups[g].hidden = !groups[g].querySelector('a:not([hidden])');
      if (empty) empty.hidden = shown > 0;
      if (noMatch) noMatch.style.display = shown > 0 ? 'none' : 'block';
    }
    if (q && nav) {
      q.addEventListener('input', filter);
      q.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          var first = nav.querySelector('a:not([hidden])');
          if (first) { e.preventDefault(); location.hash = first.getAttribute('href'); }
        } else if (e.key === 'Escape') {
          q.value = '';
          filter();
        }
      });
      // "/" focuses the search, as on most docs sites.
      document.addEventListener('keydown', function (e) {
        if (e.key === '/' && document.activeElement !== q && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) {
          e.preventDefault();
          q.focus();
        }
      });
    }

    // Jump menu for narrow screens, built from the sidebar in the current language.
    var jump = document.getElementById('docs-jump');
    function buildJump() {
      if (!jump || !nav) return;
      var lang = window.Honk ? window.Honk.lang() : 'zh';
      jump.textContent = '';
      var groups = nav.querySelectorAll('.grp');
      for (var g = 0; g < groups.length; g++) {
        var label = groups[g].querySelector(':scope > span');
        var og = document.createElement('optgroup');
        og.label = textIn(label, lang);
        var as = groups[g].querySelectorAll('a');
        for (var k = 0; k < as.length; k++) {
          var opt = document.createElement('option');
          opt.value = as[k].getAttribute('href');
          opt.textContent = textIn(as[k], lang);
          og.appendChild(opt);
        }
        jump.appendChild(og);
      }
      if (current) jump.value = '#' + current;
    }
    // The visible text of a node in one language (the other language's spans skipped).
    function textIn(node, lang) {
      var other = lang === 'zh' ? 'en' : 'zh';
      var out = '';
      (function walk(n) {
        for (var c = n.firstChild; c; c = c.nextSibling) {
          if (c.nodeType === 3) out += c.nodeValue;
          else if (c.nodeType === 1 && !c.classList.contains(other) && !c.classList.contains('verb')) walk(c);
        }
      })(node);
      return out.replace(/\s+/g, ' ').trim();
    }
    if (jump) jump.addEventListener('change', function () { location.hash = jump.value; });
    document.addEventListener('honk:lang', buildJump);

    // The section being read: the last one whose top has passed under the nav.
    var current = '';
    var frame = 0;
    function spy() {
      frame = 0;
      var id = '';
      for (var i = 0; i < sections.length; i++) {
        var s = sections[i];
        if (!s || s.hidden) continue;
        if (s.getBoundingClientRect().top <= 120) id = s.id;
      }
      if (!id && sections[0]) id = sections[0].id;
      if (id === current) return;
      current = id;
      links.forEach(function (a) {
        if (a.getAttribute('href') === '#' + id) {
          a.setAttribute('aria-current', 'true');
          // Keep it in view inside the sidebar without moving the page.
          var box = nav.getBoundingClientRect(), r = a.getBoundingClientRect();
          if (r.top < box.top || r.bottom > box.bottom) nav.scrollTop += r.top - box.top - box.height / 2;
        } else a.removeAttribute('aria-current');
      });
      if (jump) jump.value = '#' + id;
    }
    window.addEventListener('scroll', function () { if (!frame) frame = requestAnimationFrame(spy); }, { passive: true });
    spy();
    buildJump();

    // Copy buttons copy the visible code of their block.
    var copies = document.querySelectorAll('.code .copy');
    for (var c = 0; c < copies.length; c++) (function (btn) {
      var label = btn.innerHTML;
      var resetTimer = 0;
      btn.addEventListener('click', function () {
        var block = btn.closest('.code');
        var pres = block.querySelectorAll('pre');
        var pre = null;
        for (var i = 0; i < pres.length; i++) if (!pres[i].hidden) { pre = pres[i]; break; }
        if (!pre) return;
        var text = pre.textContent;
        var done = function () {
          clearTimeout(resetTimer);
          btn.innerHTML = '<svg class="i" aria-hidden="true"><use href="#i-check"/></svg><span class="zh">已复制</span><span class="en">Copied</span>';
          resetTimer = setTimeout(function () { btn.innerHTML = label; }, 1600);
        };
        if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, function () { fallback(text); done(); });
        else { fallback(text); done(); }
      });
    })(copies[c]);
    function fallback(text) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.className = 'sr';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (e) { /* nothing more to try */ }
      document.body.removeChild(ta);
    }

    initPlayground();
  });

  // Interactive HTML Card Playground: calls POST /v1/widget/inspect and renders
  // the sanitized card strictly via DOMParser + CSSOM (zero inline <style> or
  // style="" attributes so strict CSP style-src 'self' stays happy).
  function initPlayground() {
    var htmlEl = document.getElementById('pg-html');
    var dataEl = document.getElementById('pg-data');
    var stage = document.getElementById('pg-stage');
    var rawOut = document.getElementById('pg-raw');
    var zipOut = document.getElementById('pg-zip');
    var rawBar = document.getElementById('pg-raw-bar');
    var zipBar = document.getElementById('pg-zip-bar');
    var statusEl = document.getElementById('pg-status');
    var presetBtns = document.querySelectorAll('[data-pg-preset]');
    if (!htmlEl || !dataEl || !stage) return;

    var PRESETS = {
      deploy: {
        html: '<style>\n.card{padding:12px 14px;border-left:3px solid #12b76a;background:rgba(18,183,106,.08);border-radius:10px;font-size:13px}\n.pill{display:inline-block;padding:2px 8px;border-radius:999px;background:#12b76a;color:#fff;font-size:11px;font-weight:700}\n.t{margin:8px 0 4px;font-size:15px;font-weight:600}\n.meta{font-size:12px;color:var(--tg-theme-hint-color,#667085)}\n</style>\n<div class="card">\n  <span class="pill">{{status}}</span>\n  <h3 class="t">{{service}} {{version}}</h3>\n  <p class="meta">Region: {{region}} · Duration: {{duration}}</p>\n</div>',
        data: '{\n  "status": "LIVE",\n  "service": "honk-api",\n  "version": "v2.4.1",\n  "region": "us-east-1",\n  "duration": "42s"\n}'
      },
      alert: {
        html: '<style>\n.a{padding:12px 14px;border-left:3px solid #d92d20;background:rgba(217,45,32,.08);border-radius:10px;font-size:13px}\n.badge{display:inline-block;padding:2px 9px;border-radius:999px;background:#d92d20;color:#fff;font-size:11px;font-weight:700}\n.h{margin:8px 0 4px;font-size:15px;font-weight:600}\nul{margin:6px 0 0;padding-left:18px}\n</style>\n<div class="a">\n  <span class="badge">FIRING {{count}}</span>\n  <h3 class="h">{{name}}</h3>\n  <ul>\n    <li>{{host}} — CPU {{cpu}}</li>\n    <li>Threshold exceeded for 5m</li>\n  </ul>\n</div>',
        data: '{\n  "count": "2",\n  "name": "HighCPU",\n  "host": "web-1:9100",\n  "cpu": "94.2%"\n}'
      },
      progress: {
        html: '<style>\n.p{padding:12px 14px;border-radius:10px;background:rgba(127,127,127,.08);font-size:13px}\n.row{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px}\n.track{height:8px;border-radius:999px;background:rgba(127,127,127,.22);overflow:hidden}\n.fill{height:100%;border-radius:999px;background:#2563eb;width:72%}\n.sub{margin:8px 0 0;font-size:12px;color:var(--tg-theme-hint-color,#667085)}\n</style>\n<div class="p">\n  <div class="row"><strong>{{job}}</strong><span>{{pct}}</span></div>\n  <div class="track"><div class="fill"></div></div>\n  <p class="sub">{{stage}}</p>\n</div>',
        data: '{\n  "job": "Database migration",\n  "pct": "72%",\n  "stage": "Backfilling index 3 / 4"\n}'
      },
      approval: {
        html: '<style>\n.ap{padding:12px 14px;border-radius:10px;background:rgba(127,127,127,.08);font-size:13px}\n.tag{display:inline-block;padding:2px 8px;border-radius:999px;background:#d97706;color:#fff;font-size:11px;font-weight:700}\n.q{margin:8px 0 10px;font-size:14px;font-weight:600}\n.btns{display:flex;gap:8px}\nbutton{flex:1;padding:8px 10px;border-radius:8px;border:none;font-weight:600;cursor:pointer}\n.ok{background:#12b76a;color:#fff}\n.no{background:rgba(127,127,127,.2);color:var(--tg-theme-text-color,#101828)}\n</style>\n<div class="ap">\n  <span class="tag">APPROVAL</span>\n  <p class="q">{{prompt}}</p>\n  <div class="btns">\n    <button class="ok" data-choice="Approve">Approve</button>\n    <button class="no" data-choice="Reject">Reject</button>\n  </div>\n</div>',
        data: '{\n  "prompt": "Deploy v2.4.1 to production?"\n}'
      }
    };

    var ALLOWED_TAGS = {
      div: 1, span: 1, p: 1, br: 1, hr: 1, h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1,
      section: 1, article: 1, header: 1, footer: 1, main: 1, aside: 1, nav: 1,
      pre: 1, code: 1, blockquote: 1, figure: 1, figcaption: 1, strong: 1, b: 1,
      em: 1, i: 1, u: 1, s: 1, small: 1, sub: 1, sup: 1, mark: 1, abbr: 1, time: 1,
      ul: 1, ol: 1, li: 1, dl: 1, dt: 1, dd: 1, table: 1, caption: 1, thead: 1,
      tbody: 1, tfoot: 1, tr: 1, th: 1, td: 1, colgroup: 1, col: 1, details: 1,
      summary: 1, img: 1, a: 1, button: 1
    };

    var SVG_TAGS = {
      svg: 'svg', g: 'g', path: 'path', rect: 'rect', circle: 'circle', ellipse: 'ellipse',
      line: 'line', polyline: 'polyline', polygon: 'polygon', text: 'text', tspan: 'tspan',
      defs: 'defs', lineargradient: 'linearGradient', radialgradient: 'radialGradient',
      stop: 'stop', symbol: 'symbol', use: 'use', title: 'title', desc: 'desc'
    };

    var SVG_ATTRS = {
      viewbox: 'viewBox', preserveaspectratio: 'preserveAspectRatio',
      width: 'width', height: 'height', x: 'x', y: 'y', x1: 'x1', y1: 'y1', x2: 'x2', y2: 'y2',
      cx: 'cx', cy: 'cy', r: 'r', rx: 'rx', ry: 'ry', d: 'd', points: 'points',
      fill: 'fill', 'fill-opacity': 'fill-opacity', 'fill-rule': 'fill-rule',
      stroke: 'stroke', 'stroke-width': 'stroke-width', 'stroke-opacity': 'stroke-opacity',
      'stroke-linecap': 'stroke-linecap', 'stroke-linejoin': 'stroke-linejoin',
      'stroke-dasharray': 'stroke-dasharray', opacity: 'opacity', transform: 'transform',
      offset: 'offset', 'stop-color': 'stop-color', 'stop-opacity': 'stop-opacity',
      'font-size': 'font-size', 'font-weight': 'font-weight', 'text-anchor': 'text-anchor',
      'clip-path': 'clip-path', mask: 'mask', filter: 'filter', class: 'class', id: 'id', href: 'href'
    };

    var HTML_SAFE_ATTRS = { colspan: 1, rowspan: 1, open: 1, width: 1, height: 1, alt: 1, title: 1 };
    var SVG_NS = 'http://www.w3.org/2000/svg';
    var CSS_BAD_RE = /@import|expression\s*\(|\\|(?:^|[^\w-])(?:-webkit-)?(?:image-set|cross-fade|image|element|src)\s*\(/i;
    var CSS_URL_RE = /url\s*\(\s*['"]?\s*([^'")\s]*)/gi;
    var DATA_IMG_RE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;
    var HAS_OWN = Object.prototype.hasOwnProperty;

    var hasShadow = typeof stage.attachShadow === 'function';
    var shadow = hasShadow ? stage.attachShadow({ mode: 'open' }) : stage;
    var lastCleanHTML = null;
    var lastReport = null;
    var timer = 0;
    var reqSeq = 0;

    function isDark() {
      return document.documentElement.getAttribute('data-theme-now') === 'dark';
    }

    function lang() {
      return window.Honk ? window.Honk.lang() : 'zh';
    }

    function lookup(obj, path) {
      var parts = path.split('.');
      var cur = obj;
      for (var i = 0; i < parts.length; i++) {
        if (cur == null || typeof cur !== 'object' || !HAS_OWN.call(cur, parts[i])) return '';
        cur = cur[parts[i]];
      }
      if (cur == null) return '';
      if (typeof cur === 'object') {
        try { return JSON.stringify(cur); } catch (e) { return ''; }
      }
      return String(cur);
    }

    function expand(str, dataObj) {
      if (!str || str.indexOf('{{') < 0) return str;
      return str.replace(/\{\{\s*([A-Za-z0-9_.]+)\s*\}\}/g, function (_, k) {
        return lookup(dataObj, k);
      });
    }

    function badCSSValue(val) {
      if (CSS_BAD_RE.test(val)) return true;
      CSS_URL_RE.lastIndex = 0;
      var m;
      while ((m = CSS_URL_RE.exec(val)) !== null) {
        if (!/^data:image\/(png|jpeg|gif|webp);base64,/i.test(m[1])) return true;
      }
      return false;
    }

    function badSVGValue(val) {
      if (val.indexOf('\\') >= 0) return true;
      CSS_URL_RE.lastIndex = 0;
      var m;
      while ((m = CSS_URL_RE.exec(val)) !== null) {
        if (m[1].charAt(0) !== '#') return true;
      }
      return false;
    }

    function splitOutside(s, sep) {
      var out = [], depth = 0, quote = '', start = 0;
      for (var i = 0; i < s.length; i++) {
        var c = s.charAt(i);
        if (quote) {
          if (c === quote) quote = '';
          continue;
        }
        if (c === '"' || c === "'") quote = c;
        else if (c === '(') depth++;
        else if (c === ')') depth = Math.max(0, depth - 1);
        else if (c === sep && depth === 0) {
          out.push(s.slice(start, i));
          start = i + 1;
        }
      }
      out.push(s.slice(start));
      return out;
    }

    function parseDecls(text) {
      var out = [];
      if (!text) return out;
      var parts = splitOutside(text, ';');
      for (var i = 0; i < parts.length; i++) {
        var idx = parts[i].indexOf(':');
        if (idx < 0) continue;
        var prop = parts[i].slice(0, idx).trim();
        var val = parts[i].slice(idx + 1).trim();
        if (!prop || !val) continue;
        if (prop.indexOf('--') !== 0) prop = prop.toLowerCase();
        var imp = '';
        if (/!\s*important\s*$/i.test(val)) {
          imp = 'important';
          val = val.replace(/!\s*important\s*$/i, '').trim();
        }
        if (badCSSValue(val)) continue;
        out.push({ prop: prop, val: val, imp: imp });
      }
      return out;
    }

    function specificity(sel) {
      var s = sel.replace(/\[[^\]]*\]/g, '.a').replace(/:not\(([^)]*)\)/g, ' $1 ');
      var ids = (s.match(/#[A-Za-z0-9_-]+/g) || []).length;
      var cls = (s.match(/\.[A-Za-z0-9_-]+/g) || []).length + (s.match(/:[A-Za-z-]+/g) || []).length;
      var tags = (s.replace(/#[A-Za-z0-9_-]+|\.[A-Za-z0-9_-]+|:[A-Za-z-]+(?:\([^)]*\))?/g, ' ').match(/[A-Za-z][A-Za-z0-9-]*/g) || []).length;
      return ids * 10000 + cls * 100 + tags;
    }

    function mediaMatches(prelude, dark) {
      var cond = prelude.replace(/^@media\b/i, '').trim().toLowerCase();
      if (!cond) return true;
      var queries = splitOutside(cond, ',');
      for (var i = 0; i < queries.length; i++) {
        var q = queries[i].trim();
        if (!q || /^not\b/.test(q)) continue;
        q = q.replace(/^only\s+/, '');
        var ok = true;
        var schemeMatch = true;
        var tokens = q.split(/\s+and\s+/);
        for (var t = 0; t < tokens.length; t++) {
          var tok = tokens[t].trim();
          if (!tok || tok === 'screen' || tok === 'all') continue;
          var m = /^\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)$/.exec(tok);
          if (m) {
            if ((m[1] === 'dark') !== dark) schemeMatch = false;
            continue;
          }
          ok = false;
        }
        if (ok && schemeMatch) return true;
      }
      return false;
    }

    function findMatchingBrace(src, openIdx) {
      var depth = 1, quote = '', j = openIdx + 1;
      while (j < src.length && depth > 0) {
        var c = src.charAt(j);
        if (quote) {
          if (c === quote) quote = '';
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === '{') {
          depth++;
        } else if (c === '}') {
          depth--;
        }
        j++;
      }
      return depth === 0 ? j - 1 : -1;
    }

    function parseCSSRules(cssText, dark) {
      var rules = [], order = 0;
      var cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
      function parseBlock(src) {
        var i = 0;
        while (i < src.length) {
          while (i < src.length && /\s/.test(src.charAt(i))) i++;
          if (i >= src.length) break;
          if (src.charAt(i) === '@') {
            var semi = src.indexOf(';', i);
            var open = src.indexOf('{', i);
            if (semi >= 0 && (open < 0 || semi < open)) {
              i = semi + 1;
              continue;
            }
            if (open < 0) break;
            var close = findMatchingBrace(src, open);
            if (close < 0) break;
            var prelude = src.slice(i, open).trim();
            if (/^@media\b/i.test(prelude) && mediaMatches(prelude, dark)) {
              parseBlock(src.slice(open + 1, close));
            }
            i = close + 1;
            continue;
          }
          var bOpen = src.indexOf('{', i);
          if (bOpen < 0) break;
          var bClose = findMatchingBrace(src, bOpen);
          if (bClose < 0) break;
          var selText = src.slice(i, bOpen).trim();
          var decls = parseDecls(src.slice(bOpen + 1, bClose));
          if (selText && decls.length) {
            var sels = splitOutside(selText, ',');
            for (var s = 0; s < sels.length; s++) {
              var sel = sels[s].trim();
              if (sel) rules.push({ sel: sel, decls: decls, spec: specificity(sel), order: order++ });
            }
          }
          i = bClose + 1;
        }
      }
      parseBlock(cleaned);
      return rules;
    }

    function applyMatchedStyles(dst, src, rules, inlineStyleText) {
      var hits = [];
      for (var r = 0; r < rules.length; r++) {
        try {
          if (src.matches(rules[r].sel)) hits.push(rules[r]);
        } catch (e) { /* invalid selector */ }
      }
      hits.sort(function (a, b) { return a.spec - b.spec || a.order - b.order; });
      var sheetImportant = {};
      for (var h = 0; h < hits.length; h++) {
        var ds = hits[h].decls;
        for (var k = 0; k < ds.length; k++) {
          if (ds[k].imp) {
            sheetImportant[ds[k].prop] = true;
            try { dst.style.setProperty(ds[k].prop, ds[k].val, 'important'); } catch (e) { /* ignore */ }
          } else if (!sheetImportant[ds[k].prop]) {
            try { dst.style.setProperty(ds[k].prop, ds[k].val); } catch (e) { /* ignore */ }
          }
        }
      }
      var inlineDecls = parseDecls(inlineStyleText);
      for (var m = 0; m < inlineDecls.length; m++) {
        var d = inlineDecls[m];
        if (!d.imp && sheetImportant[d.prop]) continue;
        try { dst.style.setProperty(d.prop, d.val, d.imp); } catch (e) { /* ignore */ }
      }
    }

    function renderStage(cleanHTML, dataObj) {
      var dark = isDark();
      // Parse BEFORE expanding {{key}} so untrusted data can never inject tags or break attributes.
      var doc = new DOMParser().parseFromString('<body>' + cleanHTML + '</body>', 'text/html');
      var cssText = '';
      var styles = doc.querySelectorAll('style');
      for (var s = 0; s < styles.length; s++) {
        cssText += expand(styles[s].textContent || '', dataObj) + '\n';
        if (styles[s].parentNode) styles[s].parentNode.removeChild(styles[s]);
      }
      // Expand class attributes before selector matching so `.status-{{status}}` matches.
      var allEls = doc.body.querySelectorAll('[class]');
      for (var e = 0; e < allEls.length; e++) {
        var cVal = allEls[e].getAttribute('class');
        if (cVal && cVal.indexOf('{{') >= 0) allEls[e].setAttribute('class', expand(cVal, dataObj));
      }
      var rules = parseCSSRules(cssText, dark);

      var wrap = document.createElement('div');
      wrap.style.setProperty('font-family', 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif');
      wrap.style.setProperty('color-scheme', dark ? 'dark' : 'light');
      wrap.style.setProperty('color', dark ? '#f2f4f7' : '#101828');
      wrap.style.setProperty('line-height', '1.45');
      wrap.style.setProperty('word-break', 'break-word');
      // Populate Telegram/Honk theme custom properties so cards using var(--tg-theme-*) render accurately.
      wrap.style.setProperty('--tg-theme-bg-color', dark ? '#242321' : '#ffffff');
      wrap.style.setProperty('--tg-theme-secondary-bg-color', dark ? '#2b2a29' : '#f2f4f7');
      wrap.style.setProperty('--tg-theme-text-color', dark ? '#f2f4f7' : '#101828');
      wrap.style.setProperty('--tg-theme-hint-color', dark ? '#98a2b3' : '#667085');
      wrap.style.setProperty('--tg-theme-link-color', dark ? '#6cb2f7' : '#0a6ed1');
      wrap.style.setProperty('--tg-theme-button-color', '#0a6ed1');
      wrap.style.setProperty('--tg-theme-button-text-color', '#ffffff');
      wrap.style.setProperty('--tg-theme-section-separator-color', dark ? 'rgba(255,255,255,0.12)' : 'rgba(16,24,40,0.12)');
      // Apply :root and body rules onto the wrapper.
      for (var rr = 0; rr < rules.length; rr++) {
        if (/^(:root|body|html)$/i.test(rules[rr].sel)) {
          for (var rd = 0; rd < rules[rr].decls.length; rd++) {
            var d = rules[rr].decls[rd];
            try { wrap.style.setProperty(d.prop, d.val, d.imp); } catch (err) { /* ignore */ }
          }
        }
      }

      function cloneNode(src, parent, inSVG) {
        if (src.nodeType === 3) {
          parent.appendChild(document.createTextNode(expand(src.nodeValue || '', dataObj)));
          return;
        }
        if (src.nodeType !== 1) return;
        var tag = src.tagName.toLowerCase();
        var svgTag = SVG_TAGS[tag];
        if (svgTag && (inSVG || tag === 'svg')) {
          var sdst = document.createElementNS(SVG_NS, svgTag);
          for (var a = 0; a < src.attributes.length; a++) {
            var attr = src.attributes[a];
            var k = attr.name.toLowerCase();
            var mapped = SVG_ATTRS[k];
            if (!mapped) continue;
            if (mapped === 'id' && !hasShadow) continue;
            var v = expand(attr.value, dataObj).trim();
            if (mapped === 'href' && !(tag === 'use' && v.charAt(0) === '#')) continue;
            if (badSVGValue(v)) continue;
            sdst.setAttribute(mapped, v);
          }
          if (tag === 'svg') sdst.style.setProperty('max-width', '100%');
          applyMatchedStyles(sdst, src, rules, expand(src.getAttribute('style') || '', dataObj));
          for (var sc = src.firstChild; sc; sc = sc.nextSibling) cloneNode(sc, sdst, true);
          parent.appendChild(sdst);
          return;
        }
        if (!ALLOWED_TAGS[tag]) return;
        var dst = document.createElement(tag);
        if (hasShadow && src.id) dst.id = src.id;
        if (src.className && typeof src.className === 'string') dst.className = src.className;
        for (var ha = 0; ha < src.attributes.length; ha++) {
          var hk = src.attributes[ha].name.toLowerCase();
          if (HTML_SAFE_ATTRS[hk]) {
            dst.setAttribute(hk, expand(src.attributes[ha].value, dataObj));
          }
        }
        if (tag === 'a') {
          var href = expand(src.getAttribute('href') || '', dataObj).trim();
          if (href.indexOf('https://') === 0 || href.indexOf('#') === 0) {
            dst.setAttribute('href', href);
            if (href.indexOf('https://') === 0) {
              dst.setAttribute('target', '_blank');
              dst.setAttribute('rel', 'noopener noreferrer');
            }
          }
        }
        if (tag === 'img') {
          var imgSrc = expand(src.getAttribute('src') || '', dataObj).trim();
          if (DATA_IMG_RE.test(imgSrc)) {
            dst.setAttribute('src', imgSrc);
            dst.style.setProperty('max-width', '100%');
          }
        }
        if (tag === 'button') {
          dst.type = 'button';
          var choice = expand(src.getAttribute('data-choice') || src.textContent || 'click', dataObj);
          dst.addEventListener('click', function () {
            if (!statusEl) return;
            statusEl.className = 'pg-status ok';
            statusEl.textContent = (lang() === 'zh' ? '模拟点击按钮：' : 'Preview button click: ') + choice.trim();
          });
        }
        applyMatchedStyles(dst, src, rules, expand(src.getAttribute('style') || '', dataObj));
        for (var c = src.firstChild; c; c = c.nextSibling) cloneNode(c, dst, false);
        parent.appendChild(dst);
      }

      for (var n = doc.body.firstChild; n; n = n.nextSibling) cloneNode(n, wrap, false);
      shadow.textContent = '';
      shadow.appendChild(wrap);
    }

    function updateMetrics(rep, jsonErr, reqErr) {
      var maxRaw = (rep && rep.max_raw) || 32768;
      var maxZip = (rep && rep.max_compressed) || 4096;
      var raw = rep ? (rep.raw_size || (rep.error === 'WIDGET_TOO_LARGE' ? rep.input_size : 0)) : 0;
      var zip = (rep && rep.compressed_size) || 0;
      if (rawOut) rawOut.textContent = raw + ' / ' + maxRaw + ' B';
      if (zipOut) zipOut.textContent = zip + ' / ' + maxZip + ' B';
      if (rawBar) {
        var rp = Math.min(100, Math.round((raw / maxRaw) * 100));
        rawBar.style.setProperty('width', rp + '%');
        rawBar.className = raw > maxRaw ? 'over' : '';
      }
      if (zipBar) {
        var zp = Math.min(100, Math.round((zip / maxZip) * 100));
        zipBar.style.setProperty('width', zp + '%');
        zipBar.className = zip > maxZip ? 'over' : '';
      }
      if (!statusEl) return;
      var zh = lang() === 'zh';
      if (reqErr) {
        statusEl.className = 'pg-status err';
        statusEl.textContent = (zh ? '校验请求失败：' : 'Inspect request failed: ') + reqErr;
      } else if (jsonErr) {
        statusEl.className = 'pg-status warn';
        statusEl.textContent = (zh ? 'data 不是合法 JSON：' : 'Invalid JSON in data: ') + jsonErr;
      } else if (rep && rep.error) {
        statusEl.className = 'pg-status err';
        statusEl.textContent = (zh ? '校验未通过：' : 'Rejected: ') + rep.error;
      } else if (rep && rep.removed && rep.removed.length) {
        statusEl.className = 'pg-status warn';
        statusEl.textContent = (zh ? '白名单已移除：' : 'Stripped by whitelist: ') + rep.removed.join(', ');
      } else {
        statusEl.className = 'pg-status ok';
        statusEl.textContent = zh ? '白名单校验通过，未移除任何元素或属性。' : 'Passed whitelist with nothing removed.';
      }
    }

    function parseData() {
      var raw = (dataEl.value || '').trim();
      if (!raw) return { obj: {}, err: '' };
      try {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { obj: parsed, err: '' };
        return { obj: {}, err: 'expected JSON object' };
      } catch (e) {
        return { obj: {}, err: e.message || 'parse error' };
      }
    }

    function currentHTML() {
      return lastCleanHTML !== null ? lastCleanHTML : htmlEl.value;
    }

    function inspectNow() {
      var seq = ++reqSeq;
      var src = htmlEl.value || '';
      var canFetch = (location.protocol === 'http:' || location.protocol === 'https:') && typeof fetch === 'function';
      if (!canFetch) {
        lastCleanHTML = src;
        lastReport = { raw_size: src.length, compressed_size: src.length, max_raw: 32768, max_compressed: 4096, removed: [] };
        var d0 = parseData();
        renderStage(lastCleanHTML, d0.obj);
        updateMetrics(lastReport, d0.err);
        return;
      }
      fetch('/v1/widget/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ html: src })
      }).then(function (r) {
        return r.json().catch(function () { return null; }).then(function (env) { return { status: r.status, ok: r.ok, env: env }; });
      }).then(function (res) {
        if (seq !== reqSeq) return;
        var d = parseData();
        if (res.ok && res.env && res.env.ok && res.env.result) {
          lastReport = res.env.result;
          lastCleanHTML = res.env.result.html || '';
          renderStage(lastCleanHTML, d.obj);
          updateMetrics(lastReport, d.err);
        } else {
          var msg = (res.env && res.env.description) || ('HTTP ' + res.status);
          updateMetrics(lastReport, d.err, msg);
        }
      }).catch(function () {
        if (seq !== reqSeq) return;
        var d = parseData();
        lastCleanHTML = src;
        lastReport = { raw_size: src.length, compressed_size: src.length, max_raw: 32768, max_compressed: 4096, removed: [] };
        renderStage(lastCleanHTML, d.obj);
        updateMetrics(lastReport, d.err);
      });
    }

    function scheduleInspect() {
      clearTimeout(timer);
      timer = setTimeout(inspectNow, 220);
    }

    function selectPreset(name) {
      var p = PRESETS[name] || PRESETS.deploy;
      htmlEl.value = p.html;
      dataEl.value = p.data;
      for (var i = 0; i < presetBtns.length; i++) {
        presetBtns[i].setAttribute('aria-pressed', presetBtns[i].getAttribute('data-pg-preset') === name ? 'true' : 'false');
      }
      inspectNow();
    }

    for (var i = 0; i < presetBtns.length; i++) (function (btn) {
      btn.addEventListener('click', function () { selectPreset(btn.getAttribute('data-pg-preset')); });
    })(presetBtns[i]);

    htmlEl.addEventListener('input', scheduleInspect);
    dataEl.addEventListener('input', function () {
      var d = parseData();
      renderStage(currentHTML(), d.obj);
      updateMetrics(lastReport, d.err);
    });

    if (typeof MutationObserver !== 'undefined') {
      new MutationObserver(function () {
        renderStage(currentHTML(), parseData().obj);
      }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme-now'] });
    }
    document.addEventListener('honk:lang', function () {
      if (lastReport) updateMetrics(lastReport, parseData().err);
    });

    selectPreset('deploy');
  }
})();
