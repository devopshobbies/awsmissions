"use strict";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k === "style") for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith("--")) el.style.setProperty(sk, sv); else el.style[sk] = sv; }
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) {
    if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

// replaceChildren() turns null/false into the literal text "null"/"false", so drop them first.
function show(parent, ...kids) {
  parent.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
}

async function api(method, path, body) {
  const res = await fetch("/api" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch (_) { /* empty body */ }
  if (!res.ok) {
    const d = data && data.detail;
    throw new Error(typeof d === "string" ? d : d ? JSON.stringify(d) : `Request failed (${res.status})`);
  }
  return data;
}

function toast(text, kind) {
  const el = h("div", { class: "toast" + (kind === "err" ? " err" : ""), role: "status", text });
  $toasts.append(el);
  setTimeout(() => el.remove(), kind === "err" ? 7000 : 3500);
}

function dialog({ title, body, actions, closable = true }) {
  const close = () => overlay.remove();
  const overlay = h("div", { class: "overlay", role: "dialog", "aria-modal": "true", "aria-label": title },
    h("div", { class: "dialog" }, h("h2", { text: title }), body, h("div", { class: "row", style: { marginTop: "12px", justifyContent: "flex-end" } },
      actions.map((a) => h("button", { class: "btn" + (a.primary ? " primary" : ""), text: a.label, onclick: () => { if (a.run) a.run(close); else close(); } })))));
  if (closable) {
    overlay.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
    overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) close(); });
  }
  document.body.append(overlay);
  const first = overlay.querySelector("input") || overlay.querySelector(".primary") || overlay.querySelector("button");
  if (first) first.focus();
  return close;
}

const pct = (a, b) => (b ? Math.min(100, Math.round((a / b) * 100)) : 0);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ─── Icons and theme ──────────────────────────────────────────────────────────

const ICONS = {
  menu: "M4 6h16M4 12h16M4 18h16", search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  moon: "M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z", play: "M6 4l14 8-14 8z", check: "M20 6L9 17l-5-5",
  refresh: "M21 12a9 9 0 1 1-3-6.7M21 4v5h-5", terminal: "M4 17l6-6-6-6M12 19h8",
  file: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5",
  focus: "M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3",
  panel: "M3 5h18v14H3zM9 5v14", bulb: "M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.3h6c0-1 .4-1.8 1-2.3A7 7 0 0 0 12 2z",
  book: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5zM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5",
  bolt: "M13 2L4 14h7l-1 8 9-12h-7z", star: "M12 2l3 7 7 .6-5.3 4.7 1.6 7.2L12 17.8 5.7 21.5l1.6-7.2L2 9.6 9 9z",
  trophy: "M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3",
  layers: "M12 2l10 5-10 5L2 7zM2 17l10 5 10-5M2 12l10 5 10-5", award: "M12 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM8.2 13.9L7 23l5-3 5 3-1.2-9.1",
  flag: "M4 22V4M4 4h13l-2 4 2 4H4",
};

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("class", "i"); svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]); svg.append(path);
  return svg;
}

const THEME_KEY = "awsm.theme";
const currentTheme = () => document.documentElement.dataset.theme;
function initTheme() {
  let t = null;
  try { t = localStorage.getItem(THEME_KEY); } catch (_) { /* storage unavailable */ }
  document.documentElement.dataset.theme = t || (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
}
function toggleTheme() {
  const t = currentTheme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem(THEME_KEY, t); } catch (_) { /* ignore */ }
  drawTop();
}

// ─── Minimal, safe Markdown (built with DOM nodes, never innerHTML) ───────────

function inline(text) {
  const nodes = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    nodes.push(m[1] ? h("code", { text: m[1].slice(1, -1) }) : h("strong", { text: m[2].slice(2, -2) }));
    last = re.lastIndex;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function codeBlock(code, onSend) {
  const tools = h("div", { class: "tools" },
    h("button", { class: "btn sm", text: "Copy", onclick: async (e) => {
      try { await navigator.clipboard.writeText(code); e.target.textContent = "Copied"; } catch (_) { e.target.textContent = "Select and copy"; }
      setTimeout(() => (e.target.textContent = "Copy"), 1500);
    } }),
    onSend && h("button", { class: "btn sm", text: "Paste to terminal", onclick: () => onSend(code) }));
  return h("div", { class: "codeblock" }, h("pre", {}, h("code", { text: code })), tools);
}

const LIST_RE = /^\s*(?:[-*]|\d+\.)\s+(.*)/;

function renderMarkdown(md, onSend) {
  const root = h("div", { class: "md" });
  const lines = md.replace(/\r/g, "").split("\n");
  let para = [], i = 0;
  const flush = () => { if (para.length) { root.append(h("p", {}, inline(para.join(" ")))); para = []; } };
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      flush();
      const code = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
      i++;
      root.append(codeBlock(code.join("\n"), onSend));
      continue;
    }
    const head = line.match(/^(#{1,3})\s+(.*)/);
    if (head) { flush(); root.append(h("h" + (head[1].length + 2), {}, inline(head[2]))); i++; continue; }
    if (LIST_RE.test(line)) {
      flush();
      const list = h(/^\s*\d+\./.test(line) ? "ol" : "ul");
      for (let m; i < lines.length && (m = lines[i].match(LIST_RE)); i++) list.append(h("li", {}, inline(m[1])));
      root.append(list);
      continue;
    }
    if (!line.trim()) flush(); else para.push(line.trim());
    i++;
  }
  flush();
  return root;
}

// ─── State ────────────────────────────────────────────────────────────────────

const S = { data: null, filter: "", open: new Set(), poll: null, lastMsg: null, drawer: false };
const ctx = { id: null, m: null, tab: "terminal", files: [], cwd: "", edits: {}, file: null, solution: null, debrief: null, result: null, checking: false, focusTerm: false };
let viewToken = 0;
let $toasts, $top, $layout, $side, $main;

const isHome = () => !/^#\/m\/\d+/.test(location.hash);
const routeId = () => { const m = location.hash.match(/^#\/m\/(\d+)/); return m ? Number(m[1]) : null; };
const narrow = window.matchMedia("(max-width: 900px)");

// ─── Layout: toggles and draggable dividers (persisted) ───────────────────────

const LAYOUT_KEY = "awsm.layout.v1";
const DEFAULTS = { sideOpen: true, sideW: 300, briefOpen: true, briefW: 440, headOpen: true };
const L = { ...DEFAULTS, focus: false };
try { Object.assign(L, JSON.parse(localStorage.getItem(LAYOUT_KEY) || "{}")); } catch (_) { /* storage unavailable */ }
L.focus = false;

function saveLayout() {
  const { focus, ...keep } = L;
  try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(keep)); } catch (_) { /* ignore */ }
}

function applyLayout() {
  const root = document.documentElement.style;
  root.setProperty("--side-w", L.sideW + "px");
  root.setProperty("--brief-w", L.briefW + "px");
  if ($layout) {
    $layout.classList.toggle("side-closed", !L.sideOpen);
    $layout.classList.toggle("drawer-open", S.drawer);
  }
  document.body.classList.toggle("focus", L.focus);
  document.body.classList.toggle("brief-closed", !L.briefOpen);
  document.body.classList.toggle("head-closed", !L.headOpen);
}

function toggle(key) { L[key] = !L[key]; saveLayout(); applyLayout(); redrawChrome(); }
function toggleNav() {
  if (narrow.matches) S.drawer = !S.drawer; else { L.sideOpen = !L.sideOpen; saveLayout(); }
  applyLayout(); redrawChrome();
}
function toggleFocus() { L.focus = !L.focus; S.drawer = false; applyLayout(); redrawChrome(); }
function redrawChrome() { if (S.data) { drawTop(); if (routeId() === ctx.id && ctx.m) drawMission(); } }
narrow.addEventListener("change", () => { S.drawer = false; applyLayout(); });

// kind: "side" resizes the sidebar, "brief" resizes the instructions pane.
function splitter(kind) {
  const cfg = kind === "side"
    ? { key: "sideW", min: 200, max: () => 560, left: () => $layout.getBoundingClientRect().left }
    : { key: "briefW", min: 260, max: (el) => Math.max(260, el.parentElement.clientWidth - 360), left: (el) => el.parentElement.getBoundingClientRect().left };
  const set = (el, v) => { L[cfg.key] = clamp(Math.round(v), cfg.min, cfg.max(el)); applyLayout(); };
  const el = h("div", { class: `splitter splitter-${kind}`, role: "separator", "aria-orientation": "vertical", tabindex: "0",
    "aria-label": kind === "side" ? "Resize navigation" : "Resize instructions", title: "Drag to resize. Double-click to reset." });
  let grab = 0; // where inside the divider the pointer took hold, so the edge does not jump
  el.addEventListener("pointerdown", (e) => {
    grab = e.clientX - (cfg.left(el) + L[cfg.key]);
    el.setPointerCapture(e.pointerId); el.classList.add("drag"); document.body.classList.add("resizing");
  });
  el.addEventListener("pointermove", (e) => { if (el.hasPointerCapture(e.pointerId)) set(el, e.clientX - cfg.left(el) - grab); });
  const end = (e) => { if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId); el.classList.remove("drag"); document.body.classList.remove("resizing"); saveLayout(); };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
  el.addEventListener("dblclick", () => { L[cfg.key] = DEFAULTS[cfg.key]; applyLayout(); saveLayout(); });
  el.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 64 : 16;
    if (e.key === "ArrowLeft") { e.preventDefault(); set(el, L[cfg.key] - step); saveLayout(); }
    if (e.key === "ArrowRight") { e.preventDefault(); set(el, L[cfg.key] + step); saveLayout(); }
  });
  return el;
}

async function refresh() {
  S.data = await api("GET", "/state");
  drawTop();
  drawSide();
}

// ─── Top bar and sidebar ──────────────────────────────────────────────────────

const pill = (label, state) => h("span", { class: "pill " + state, text: label });

function drawTop() {
  const { player: p, health: hl, job } = S.data;
  const span = p.rank_target ? p.rank_target - p.rank_floor : 1;
  const env = job.state === "running" ? pill("Environment: " + job.message, "busy")
    : job.state === "error" ? pill("Environment: failed", "") : hl.localstack ? pill("LocalStack", "ok") : pill("LocalStack idle", hl.docker ? "idle" : "");
  const open = narrow.matches ? S.drawer : L.sideOpen;
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  show($top,
    h("button", { class: "iconbtn burger", "aria-label": "Toggle navigation", "aria-expanded": String(open), title: "Show or hide missions", onclick: toggleNav }, icon("menu")),
    h("a", { class: "brand", href: "#/" }, h("span", { class: "logo" }, icon("bolt")), h("span", { class: "t" }, "AWS", h("b", { text: "Missions" }))),
    h("button", { class: "searchbtn", "aria-label": "Search missions", onclick: openPalette }, icon("search"), h("span", { class: "lbl", text: "Search missions" }), h("kbd", { text: mac ? "⌘K" : "Ctrl K" })),
    h("span", { class: "spacer" }),
    h("div", { class: "pills" }, pill("Docker", hl.docker ? "ok" : ""), pill("AWS CLI", hl.aws_cli ? "ok" : ""), env),
    h("button", { class: "iconbtn", "aria-label": "Switch theme", title: "Switch light or dark theme", onclick: toggleTheme }, icon(currentTheme() === "dark" ? "sun" : "moon")),
    p.name && h("div", { class: "player" },
      h("div", { class: "avatar", title: "Progress to next rank", style: { "--p": p.rank_target ? pct(p.xp - p.rank_floor, span) : 100 } }, h("span", { text: p.name[0].toUpperCase() })),
      h("div", { class: "meta" }, h("div", { class: "name", text: p.name }), h("div", { class: "rank", text: `${p.rank} · ${p.xp} XP` }))));
}

function drawSide() {
  const q = S.filter.trim().toLowerCase();
  const sel = routeId();
  const hadFocus = document.activeElement && document.activeElement.matches(".sidebar input");
  const input = h("input", { type: "search", placeholder: "Filter missions", "aria-label": "Filter missions", value: S.filter,
    oninput: (e) => { S.filter = e.target.value; drawSide(); } });
  const mods = S.data.modules.map((mod) => {
    const levels = mod.levels.filter((lv) => !q || lv.title.toLowerCase().includes(q) || mod.title.toLowerCase().includes(q));
    if (!levels.length) return null;
    const done = mod.levels.filter((lv) => lv.completed).length;
    const expanded = q || S.open.has(mod.name);
    return h("div", { class: "mod" },
      h("button", { class: "mod-head", "aria-expanded": String(!!expanded), onclick: () => { S.open.has(mod.name) ? S.open.delete(mod.name) : S.open.add(mod.name); drawSide(); } },
        h("span", { text: (expanded ? "▾ " : "▸ ") + mod.title }), h("small", { text: `${done}/${mod.levels.length}` }),
        h("div", { class: "mod-bar" }, h("i", { style: { width: pct(done, mod.levels.length) + "%" } }))),
      expanded && levels.map((lv) => h("button", {
        class: "lv" + (lv.completed ? " done" : "") + (lv.id === S.data.recommended_id ? " rec" : "") + (lv.id === sel ? " sel" : ""),
        onclick: () => { location.hash = `#/m/${lv.id}`; if (narrow.matches) { S.drawer = false; applyLayout(); drawTop(); } } },
        h("span", { class: "ico", text: lv.completed ? "✓" : "" }),
        h("span", { class: "t", text: `${lv.number}. ${lv.title}` }),
        h("span", { class: "dot d-" + lv.difficulty, title: lv.difficulty }))));
  });
  $side.replaceChildren(input, ...mods.filter(Boolean));
  if (hadFocus) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
}

// ─── Command palette ──────────────────────────────────────────────────────────

function openPalette() {
  if (!S.data || document.querySelector(".palette")) return;
  const all = S.data.modules.flatMap((m) => m.levels.map((lv) => ({ ...lv, module: m.title })));
  let idx = 0, items = [];
  const input = h("input", { placeholder: "Jump to a mission…", "aria-label": "Search missions", autocomplete: "off", spellcheck: "false" });
  const list = h("div", { class: "plist", role: "listbox" });
  const overlay = h("div", { class: "overlay", role: "dialog", "aria-modal": "true", "aria-label": "Search missions" }, h("div", { class: "palette" }, input, list));
  const close = () => overlay.remove();
  const go = (lv) => { close(); location.hash = `#/m/${lv.id}`; };
  const render = () => {
    const q = input.value.trim().toLowerCase();
    items = all.filter((lv) => !q || `${lv.title} ${lv.module}`.toLowerCase().includes(q)).slice(0, 40);
    idx = Math.min(idx, Math.max(0, items.length - 1));
    list.replaceChildren(...items.map((lv, i) => h("button", { class: "pitem" + (i === idx ? " on" : ""), role: "option", onclick: () => go(lv) },
      h("span", { class: "dot d-" + lv.difficulty }), (lv.completed ? "✓ " : "") + lv.title, h("small", { text: lv.module }))));
    const on = list.querySelector(".on");
    if (on && on.scrollIntoView) on.scrollIntoView({ block: "nearest" });
  };
  input.addEventListener("input", () => { idx = 0; render(); });
  overlay.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown") { e.preventDefault(); idx = Math.min(idx + 1, items.length - 1); render(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); idx = Math.max(idx - 1, 0); render(); }
    else if (e.key === "Enter" && items[idx]) go(items[idx]);
  });
  overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) close(); });
  document.body.append(overlay);
  render(); input.focus();
}

document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !(e.target.closest && e.target.closest(".xterm"))) { e.preventDefault(); openPalette(); }
});

// ─── Home ─────────────────────────────────────────────────────────────────────

function drawHome() {
  const d = S.data, p = d.player, next = d.recommended_id;
  const all = d.modules.flatMap((m) => m.levels.map((lv) => ({ ...lv, module: m.title })));
  const nextLv = next && all.find((lv) => lv.id === next);
  const tile = (ic, value, label) => h("div", { class: "card stat" }, h("div", { class: "ic" }, icon(ic)), h("div", {}, h("b", { text: value }), h("span", { text: label })));
  const cards = d.modules.map((mod) => {
    const done = mod.levels.filter((lv) => lv.completed).length;
    const target = mod.levels.find((lv) => !lv.completed) || mod.levels[0];
    const share = pct(done, mod.levels.length);
    return h("a", { class: "card mcard", href: `#/m/${target.id}` },
      h("div", { class: "ring", style: { "--p": share } }, h("span", { text: share + "%" })),
      h("div", {}, h("b", { text: mod.title }), h("div", { class: "muted", text: `${done} of ${mod.levels.length} complete` })));
  });
  $main.className = "";
  show($main,
    h("section", { class: "hero" },
      h("div", { class: "grow" }, h("h1", { text: p.name ? `Welcome back, ${p.name}` : "Welcome" }),
        h("div", { class: "muted", text: nextLv ? `Up next: ${nextLv.title} (${nextLv.module}). Each mission is a broken AWS environment. Fix it in a real terminal, then run the check.` : "You have completed every mission. Replay any of them from the list." })),
      nextLv && h("a", { class: "btn primary lg", href: `#/m/${next}` }, icon("play"), p.completed ? "Continue" : "Start your first mission")),
    h("div", { class: "stats" }, tile("layers", `${p.completed}/${d.total}`, "missions complete"), tile("star", String(p.xp), "total XP"),
      tile("trophy", p.rank, "current rank"), tile("award", String(p.certificates.length), "module certificates")),
    h("div", { class: "sect", text: "Modules" }),
    h("div", { class: "grid" }, cards));
}

// ─── Terminal (xterm.js bound to a server-side PTY over WebSocket) ────────────

const terms = new Map(); // mission id -> { term, fit, host, ws, ro, opened, ended, raf }

const THEME = {
  background: "#0b0f14", foreground: "#d6deeb", cursor: "#ff9900", cursorAccent: "#0b0f14", selectionBackground: "#264f78",
  black: "#1c232d", red: "#f85149", green: "#3fb950", yellow: "#d29922", blue: "#58a6ff", magenta: "#a371f7", cyan: "#39c5cf", white: "#d6deeb",
  brightBlack: "#6e7681", brightRed: "#ff7b72", brightGreen: "#56d364", brightYellow: "#e3b341", brightBlue: "#79c0ff", brightMagenta: "#d2a8ff", brightCyan: "#56d4dd", brightWhite: "#ffffff",
};

function ensureTerm(id) {
  let t = terms.get(id);
  if (t) return t;
  const host = h("div", { class: "xterm-host" });
  const term = new Terminal({ cursorBlink: true, fontSize: 13, scrollback: 5000, theme: THEME,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace' });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  t = { term, fit, host, ws: null, ro: null, opened: false, ended: false, raf: 0 };
  term.onData((data) => {
    if (t.ws && t.ws.readyState === WebSocket.OPEN) t.ws.send(JSON.stringify({ type: "input", data }));
    else if (t.ended && data === "\r") connectTerm(id);
  });
  term.onResize(({ cols, rows }) => { if (t.ws && t.ws.readyState === WebSocket.OPEN) t.ws.send(JSON.stringify({ type: "resize", cols, rows })); });
  term.attachCustomKeyEventHandler((e) => {
    // Ctrl/Cmd+C copies when text is selected, otherwise it stays the shell's interrupt key.
    if (e.type === "keydown" && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && term.hasSelection()) {
      navigator.clipboard && navigator.clipboard.writeText(term.getSelection()).catch(() => {});
      return false;
    }
    return true;
  });
  t.ro = new ResizeObserver(() => { cancelAnimationFrame(t.raf); t.raf = requestAnimationFrame(() => fitTerm(t)); });
  terms.set(id, t);
  return t;
}

function fitTerm(t) {
  if (t.opened && t.host.isConnected && t.host.clientWidth > 0 && t.host.clientHeight > 0) {
    try { t.fit.fit(); } catch (_) { /* renderer not ready yet */ }
  }
}

function connectTerm(id) {
  const t = terms.get(id);
  if (!t) return;
  t.ended = false;
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${scheme}://${location.host}/ws/terminal/${id}?cols=${t.term.cols}&rows=${t.term.rows}`);
  ws.binaryType = "arraybuffer";
  t.ws = ws;
  ws.onmessage = (ev) => { if (typeof ev.data !== "string") t.term.write(new Uint8Array(ev.data)); };
  ws.onclose = (ev) => {
    if (t.ws !== ws) return;
    t.ws = null; t.ended = true;
    const note = ev.code === 4409 ? "Launch the mission to start a shell." : "[session ended. Press Enter for a new shell]";
    t.term.write(`\r\n\x1b[33m${note}\x1b[0m\r\n`);
  };
}

function disposeTerm(id) {
  const t = terms.get(id);
  if (!t) return;
  terms.delete(id);
  const ws = t.ws; t.ws = null;
  if (ws) ws.close();
  t.ro.disconnect(); cancelAnimationFrame(t.raf);
  t.term.dispose(); t.host.remove();
}

function attachTerm(id) {
  const t = terms.get(id);
  if (!t) return;
  if (!t.opened) { t.term.open(t.host); t.opened = true; }
  t.ro.disconnect(); t.ro.observe(t.host);
  fitTerm(t);
  if (!t.ws && !t.ended) connectTerm(id);
  if (ctx.focusTerm) { t.term.focus(); ctx.focusTerm = false; }
}

function pasteToTerminal(code) {
  ctx.tab = "terminal"; ctx.focusTerm = true; drawMission();
  const t = terms.get(ctx.id);
  if (t) t.term.paste(code);
}

// ─── Mission view ─────────────────────────────────────────────────────────────

const jobFor = (id) => (S.data.job.level_id === id ? S.data.job : null);
const isActive = (id) => S.data.active_level_id === id;

async function openMission(id) {
  const token = ++viewToken;
  $main.className = "";
  show($main,h("p", { class: "muted", text: "Loading…" }));
  try {
    const [m, f] = await Promise.all([api("GET", `/missions/${id}`), api("GET", `/missions/${id}/files`)]);
    if (token !== viewToken) return;
    Object.assign(ctx, { id, m, files: f.files, cwd: f.cwd, edits: {}, file: f.files[0] ? f.files[0].name : null, solution: null, debrief: null, result: null, checking: false, tab: "terminal" });
    ctx.focusTerm = isActive(id);
    drawMission();
  } catch (e) {
    show($main,h("div", { class: "banner err", text: e.message }));
  }
}

async function launch() {
  try {
    await api("POST", `/missions/${ctx.id}/launch`, {});
    for (const id of [...terms.keys()]) disposeTerm(id); // the server just closed every shell; their directories are gone
    ctx.result = null;
    ctx.focusTerm = true;
    await refresh();
    pollJob();
    drawMission();
  } catch (e) { toast(e.message, "err"); }
}

function pollJob() {
  clearInterval(S.poll);
  S.poll = setInterval(async () => {
    try {
      const r = await api("GET", "/job");
      S.data.job = r.job;
      S.data.active_level_id = r.active_level_id;
      if (r.job.state === "running") {
        if (r.job.message !== S.lastMsg) { S.lastMsg = r.job.message; drawTop(); if (routeId() === r.job.level_id) drawMission(); }
        return;
      }
      S.lastMsg = null;
      clearInterval(S.poll);
      await refresh();
      if (routeId() === r.job.level_id) {
        const f = await api("GET", `/missions/${ctx.id}/files`);
        Object.assign(ctx, { files: f.files, cwd: f.cwd, edits: {}, file: f.files[0] ? f.files[0].name : null });
        drawMission();
      }
    } catch (e) { clearInterval(S.poll); toast(e.message, "err"); }
  }, 1000);
}

async function check() {
  ctx.checking = true; drawMission();
  try {
    const r = await api("POST", `/missions/${ctx.id}/check`, {});
    if (r.success) {
      ctx.m.completed = true; ctx.result = { ok: true, text: r.output };
      await refresh();
      showSuccess(r);
    } else ctx.result = { ok: false, text: r.output };
  } catch (e) { ctx.result = { ok: false, text: e.message }; }
  ctx.checking = false; drawMission();
}

function showSuccess(r) {
  const p = r.player;
  const body = h("div", {},
    h("p", { text: r.first_completion ? `+${r.xp_awarded} XP. You are now ${p.rank} with ${p.xp} XP.` : "Fixed again. No extra XP for a replay." }),
    r.certificate && h("pre", { text: r.certificate.text }));
  const actions = [{ label: "Read debrief", run: (close) => { close(); loadDebrief(); } }];
  if (r.next_id) actions.push({ label: "Next mission", primary: true, run: async (close) => { close(); location.hash = `#/m/${r.next_id}`; try { await waitHash(); launch(); } catch (e) { toast(e.message, "err"); } } });
  else actions.push({ label: "Done", primary: true });
  dialog({ title: "Mission complete", body, actions });
}

const waitHash = () => new Promise((resolve, reject) => {
  const started = Date.now();
  const t = setInterval(() => {
    if (ctx.id === routeId() && ctx.m) { clearInterval(t); resolve(); }
    else if (Date.now() - started > 10000) { clearInterval(t); reject(new Error("Mission did not load")); }
  }, 50);
});

async function loadDebrief() {
  try { ctx.debrief = (await api("GET", `/missions/${ctx.id}/debrief`)).markdown; drawMission(); } catch (e) { toast(e.message, "err"); }
}

async function revealHint() {
  try {
    const r = await api("POST", `/missions/${ctx.id}/hint`, {});
    ctx.m.hints = ctx.m.hints.filter((x) => !x.deep).concat([r]);
    ctx.m.hints_used = r.number;
    drawMission();
  } catch (e) { toast(e.message, "err"); }
}

async function showSolution() {
  if (!confirm("Show the reference solution? Try the hints first if you can.")) return;
  try { ctx.solution = (await api("GET", `/missions/${ctx.id}/solution`)).markdown; drawMission(); } catch (e) { toast(e.message, "err"); }
}

// Reflect unsaved edits without a full redraw, which would drop the cursor.
function markDirty(name) {
  const tab = $main.querySelector(".flist button.sel");
  if (tab) tab.textContent = name + " ●";
  const save = $main.querySelector(".files .btn.primary");
  if (save) save.disabled = false;
}

async function saveFile(name) {
  const content = ctx.edits[name];
  if (content === undefined) return;
  try {
    await api("PUT", `/missions/${ctx.id}/files/${encodeURIComponent(name)}`, { content });
    const f = ctx.files.find((x) => x.name === name);
    if (f) f.content = content; else ctx.files.push({ name, content, original: false });
    delete ctx.edits[name];
    toast(`Saved. Reference it as file://${name}`);
    drawMission();
  } catch (e) { toast(e.message, "err"); }
}

function filesPanel() {
  const cur = ctx.files.find((f) => f.name === ctx.file);
  const value = cur ? (ctx.edits[cur.name] !== undefined ? ctx.edits[cur.name] : cur.content) : "";
  const list = h("div", { class: "flist", role: "tablist" },
    ctx.files.map((f) => h("button", { role: "tab", class: "f" + (f.name === ctx.file ? " sel" : ""), "aria-selected": String(f.name === ctx.file), title: f.name,
      onclick: () => { ctx.file = f.name; drawMission(); }, text: f.name + (ctx.edits[f.name] !== undefined ? " ●" : "") })),
    h("button", { class: "btn sm", text: "+ New file", onclick: () => {
      const input = h("input", { placeholder: "scratch.json", "aria-label": "File name" });
      dialog({ title: "New file", body: input, actions: [{ label: "Cancel" }, { label: "Create", primary: true, run: (close) => {
        const name = input.value.trim(); if (!name) return;
        if (!ctx.files.some((f) => f.name === name)) ctx.files.push({ name, content: "", original: false });
        ctx.edits[name] = ctx.edits[name] ?? ""; ctx.file = name; close(); drawMission();
      } }] });
    } }));
  if (!cur) return h("div", { class: "files" }, list, h("p", { class: "muted", text: "This mission has no helper files. Create a scratch file if a command needs one." }));
  const ta = h("textarea", { class: "editor", "aria-label": `Edit ${cur.name}`, spellcheck: "false", oninput: (e) => { ctx.edits[cur.name] = e.target.value; markDirty(cur.name); },
    onkeydown: (e) => {
      if (e.key === "Tab") { e.preventDefault(); ta.setRangeText("  ", ta.selectionStart, ta.selectionEnd, "end"); ctx.edits[cur.name] = ta.value; markDirty(cur.name); }
      if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); saveFile(cur.name); }
    } });
  ta.value = value;
  return h("div", { class: "files" }, list, h("div", { class: "fedit" }, ta,
    h("div", { class: "row", style: { marginTop: "8px" } },
      h("button", { class: "btn primary", text: "Save", disabled: ctx.edits[cur.name] === undefined, onclick: () => saveFile(cur.name) }),
      cur.original ? h("button", { class: "btn", text: "Restore original", onclick: async () => {
        try { const r = await api("POST", `/missions/${ctx.id}/files/${encodeURIComponent(cur.name)}/reset`, {}); cur.content = r.content; delete ctx.edits[cur.name]; drawMission(); } catch (e) { toast(e.message, "err"); }
      } }) : h("button", { class: "btn danger", text: "Delete", onclick: async () => {
        try { await api("DELETE", `/missions/${ctx.id}/files/${encodeURIComponent(cur.name)}`); ctx.files = ctx.files.filter((f) => f !== cur); delete ctx.edits[cur.name]; ctx.file = ctx.files[0] ? ctx.files[0].name : null; drawMission(); } catch (e) { toast(e.message, "err"); }
      } }),
      h("span", { class: "muted", text: `Ctrl+S saves to ${ctx.cwd}. The terminal starts in the same folder.` }))));
}

function stepper(m, active) {
  const steps = [["Launch the mission", active || m.completed], ["Fix it in the terminal", m.completed], ["Run the check", m.completed]];
  const now = !active && !m.completed ? 0 : active && !m.completed ? 1 : -1;
  return h("ol", { class: "steps mh-more", "aria-label": "Progress" }, steps.map(([label, done], i) =>
    h("li", { class: done ? "done" : i === now ? "now" : "" }, h("span", { class: "n", text: done ? "✓" : String(i + 1) }), label)));
}

function drawMission() {
  const { m } = ctx;
  if (!m || routeId() !== ctx.id || !S.data) return;
  const job = jobFor(ctx.id);
  const active = isActive(ctx.id);
  const busy = S.data.job.state === "running";
  const preparing = busy && job;
  const after = [];

  const banner = preparing ? h("div", { class: "banner run", role: "status" }, h("span", { class: "spin" }), `Preparing environment: ${job.message}…`)
    : job && job.state === "error" ? h("div", { class: "banner err" }, h("b", { text: "Could not prepare this mission. " }), job.message, job.log && h("pre", { text: job.log }))
    : !S.data.health.docker || !S.data.health.aws_cli ? h("div", { class: "banner err", text: `Missing prerequisites: ${[!S.data.health.docker && "Docker", !S.data.health.aws_cli && "AWS CLI"].filter(Boolean).join(", ")}.` })
    : null;

  const result = ctx.result && h("div", { class: "banner " + (ctx.result.ok ? "ok" : "err"), role: "status" },
    h("b", { text: ctx.result.ok ? "Check passed. " : "Check failed. " }), ctx.result.text && h("pre", { text: ctx.result.text }));

  const hintCard = h("div", { class: "card" }, h("h3", {}, icon("bulb"), "Hints"),
    m.hints.length ? m.hints.map((x) => h("div", { class: "hint" + (x.deep ? " deep" : ""), text: x.text })) : h("p", { class: "muted", text: "Stuck? Hints get more specific each time. No hints used yet." }),
    h("button", { class: "btn", text: m.hints_used ? "Reveal next hint" : "Reveal hint", onclick: revealHint }));

  const solutionCard = h("div", { class: "card" }, h("h3", {}, icon("flag"), "Solution"),
    ctx.solution === null ? h("button", { class: "btn", text: "Show reference solution", onclick: showSolution })
      : renderMarkdown(ctx.solution, active ? pasteToTerminal : null));

  const debriefCard = h("div", { class: "card" }, h("h3", {}, icon("book"), "Debrief"),
    ctx.debrief === null ? h("button", { class: "btn", text: "Show debrief", onclick: loadDebrief }) : renderMarkdown(ctx.debrief));

  let panel;
  if (ctx.tab === "files") panel = filesPanel();
  else if (active && !busy) {
    const t = ensureTerm(ctx.id);
    panel = h("div", { class: "termwrap" }, t.host);
    after.push(() => attachTerm(ctx.id));
  } else panel = h("div", { class: "placeholder" }, h("div", {},
    h("h2", { text: preparing ? "Preparing the environment…" : "Your terminal is waiting" }),
    h("p", { text: preparing ? "LocalStack is restarting and the broken resources are being created." : "Press Launch mission to build this environment. You get a real bash shell with the AWS endpoint and test credentials already set." })));

  const termTools = ctx.tab === "terminal" && active && terms.has(ctx.id) ? [
    h("button", { class: "btn sm", text: "Clear", onclick: () => { const t = terms.get(ctx.id); if (t) { t.term.clear(); t.term.focus(); } } }),
    h("button", { class: "btn sm", text: "New shell", onclick: () => { disposeTerm(ctx.id); ctx.focusTerm = true; drawMission(); } })] : [];

  const tabs = h("div", { class: "tabs" },
    h("div", { role: "tablist", class: "row", style: { gap: "4px" } }, ["terminal", "files"].map((tb) =>
      h("button", { role: "tab", "aria-selected": String(ctx.tab === tb), onclick: () => { ctx.tab = tb; ctx.focusTerm = tb === "terminal"; drawMission(); } },
        icon(tb === "terminal" ? "terminal" : "file"), tb === "terminal" ? "Terminal" : `Files (${ctx.files.length})`))),
    h("div", { class: "tools" }, termTools,
      !L.focus && h("button", { class: "btn sm", text: L.briefOpen ? "Hide instructions" : "Show instructions", "aria-pressed": String(L.briefOpen), onclick: () => toggle("briefOpen") }),
      h("button", { class: "btn sm", "aria-pressed": String(L.focus), title: "Hide every bar and panel except the terminal", onclick: toggleFocus }, icon("focus"), L.focus ? "Exit focus" : "Focus")));

  $main.className = "fill";
  show($main,
    h("div", { class: "mhead" },
      h("div", { class: "mh-title" },
        h("div", { class: "crumb", text: `${m.module} · Level ${m.number}` }),
        h("h1", { text: m.title }),
        h("div", { class: "row mh-more" },
          h("span", { class: "badge" }, h("span", { class: "dot d-" + m.difficulty }), m.difficulty),
          h("span", { class: "chip", text: `${m.xp} XP` }), m.expected_time && h("span", { class: "chip", text: `~${m.expected_time}` }),
          m.completed && h("span", { class: "chip", text: "✓ completed" }), m.concepts.map((c) => h("span", { class: "chip", text: c }))),
        stepper(m, active)),
      h("div", { class: "row" },
        h("button", { class: "btn" + (active ? "" : " primary"), disabled: busy || !m.playable,
          onclick: () => { if (!active || confirm("Reset wipes LocalStack and your file edits for this mission. Continue?")) launch(); } },
          icon(active ? "refresh" : "play"), active ? "Reset mission" : "Launch mission"),
        h("button", { class: "btn primary", disabled: !active || busy || ctx.checking, onclick: check }, icon("check"), ctx.checking ? "Checking…" : "Check my fix"),
        h("button", { class: "btn sm", text: L.headOpen ? "Collapse header" : "Expand header", "aria-expanded": String(L.headOpen), onclick: () => toggle("headOpen") }))),
    banner, result,
    h("div", { class: "work" },
      h("section", { class: "pane brief" },
        h("div", { class: "card" }, h("h3", {}, icon("flag"), "Briefing"), h("p", { text: m.description }), h("div", { class: "objective" }, h("b", { text: "Objective: " }), m.objective)),
        hintCard, solutionCard, (m.completed || ctx.debrief !== null) && debriefCard),
      splitter("brief"),
      h("section", { class: "pane bench" }, tabs, panel)));
  after.forEach((fn) => fn());
}

// ─── Boot ─────────────────────────────────────────────────────────────────────

async function route() {
  if (!S.data) return;
  if (isHome()) { viewToken++; drawSide(); drawHome(); return; }
  const id = routeId();
  const mod = S.data.modules.find((x) => x.levels.some((lv) => lv.id === id));
  if (mod) S.open.add(mod.name);
  drawSide();
  await openMission(id);
}

async function boot() {
  initTheme();
  const app = document.getElementById("app");
  $toasts = h("div", { class: "toasts", "aria-live": "polite" });
  $top = h("header", { class: "topbar" });
  $side = h("nav", { class: "sidebar", "aria-label": "Missions" });
  $main = h("main", {});
  $layout = h("div", { class: "layout" }, $side, splitter("side"), $main, h("div", { class: "backdrop", onclick: () => { S.drawer = false; applyLayout(); drawTop(); } }));
  app.replaceChildren(h("div", { class: "shell" }, $top, $layout), $toasts);
  applyLayout();
  try { await refresh(); } catch (e) { show($main,h("div", { class: "banner err", text: "Cannot reach the server: " + e.message })); return; }

  if (!S.data.player.name) {
    const input = h("input", { placeholder: "Cloud Engineer", maxlength: "40", "aria-label": "Agent name" });
    dialog({ title: "Choose your agent name", closable: false, body: input,
      actions: [{ label: "Start", primary: true, run: async (close) => {
        try { await api("POST", "/player", { name: input.value.trim() || "Cloud Engineer" }); await refresh(); close(); route(); } catch (e) { toast(e.message, "err"); }
      } }] });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") e.target.closest(".dialog").querySelector(".primary").click(); });
  }
  if (S.data.job.state === "running") pollJob();
  setInterval(() => { if (!S.data.job || S.data.job.state !== "running") refresh().catch(() => {}); }, 15000);
  window.addEventListener("hashchange", route);
  route();
}

boot();
