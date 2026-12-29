/* EwayEasy admin panel. Reads and changes go through /api/admin, which checks the admin role on every call. */
(() => {
  "use strict";

  const API = "/api/admin";
  const app = document.getElementById("app");
  const dialog = document.getElementById("dialog");
  const toastBox = document.getElementById("toast");
  let auth = null;
  let me = null;
  let range = loadRange();

  /* ---------- DOM helpers (text is always set as text, never as HTML) ---------- */

  function h(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === false || value === null || value === undefined) continue;
      if (key === "class") node.className = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (key === "html") throw new Error("no raw HTML");
      else node.setAttribute(key, value === true ? "" : String(value));
    }
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }
  const svg = (tag, attrs, ...children) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, String(value));
    for (const child of children.flat()) if (child) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    return node;
  };

  /** Replaces a node's children; nested arrays are flattened and empty values skipped. */
  function put(node, ...children) {
    node.replaceChildren(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false).map((child) => (child instanceof Node ? child : document.createTextNode(String(child)))));
  }

  function toast(message) {
    toastBox.textContent = message;
    toastBox.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => toastBox.classList.remove("show"), 3200);
  }

  /* ---------- Formatting ---------- */

  const inr = (paise) => (paise === null || paise === undefined ? "—" : new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2 }).format(paise / 100));
  const num = (value) => (value === null || value === undefined ? "—" : new Intl.NumberFormat("en-IN").format(value));
  const pct = (value) => (value === null || value === undefined ? "—" : `${(value * 100).toFixed(1)}%`);
  const ms = (value) => (value === null || value === undefined ? "—" : value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${value} ms`);
  const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
  const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "—");

  const TONES = {
    active: "good", approved: "good", paid: "good", ok: "good", generated: "good", credited: "good", charged: "info", part_b_pending: "warn", created: "warn", pending: "warn", held: "warn",
    expired: "warn", unknown: "warn", cancelled: "", refunded: "", rejected: "bad", timeout: "bad", network: "bad", provider_down: "bad", auth: "bad", rate_limited: "warn", quota: "bad", error: "bad", not_found: "warn",
    high: "bad", medium: "warn", low: "info", suspended: "bad", verified: "good", unverified: "warn",
    sent: "good", failed: "bad", opened: "info", unsubscribed: "bad",
  };
  const LABELS = { part_b_pending: "Part-B pending", created: "pending", provider_down: "provider down", rate_limited: "rate limited", not_found: "not found" };
  const badge = (value, label) => h("span", { class: `badge ${TONES[value] ?? ""}` }, label ?? LABELS[value] ?? value ?? "—");

  /** Steps of buying credits the app reports, in words and tone. */
  const STEP_LABELS = {
    wallet_opened: ["Opened wallet", ""], checkout_opened: ["Opened checkout", "info"], checkout_closed: ["Closed checkout (went back)", "warn"],
    payment_page_opened: ["Opened payment page", "info"], returned_paid: ["Came back · paid", "good"], returned_unpaid: ["Came back without paying", "bad"], payment_error: ["Payment error", "bad"],
  };
  const stepBadge = (step) => h("span", { class: `badge ${(STEP_LABELS[step] ?? [])[1] ?? ""}` }, (STEP_LABELS[step] ?? [])[0] ?? step ?? "—");
  /* Subscription plans, in words. */
  const PLAN_NAMES = { none: "No plan yet", trial: "Free trial", basic: "Basic", basic_plus: "Basic+", standard: "Standard", pro: "Pro", enterprise: "Enterprise" };
  const PERIODS = { month: "1 month", half: "6 months", year: "1 year" };
  const PLAN_SOURCES = { play: "Google Play", admin: "Given by an admin", sandbox: "Test server" };
  const planStateBadge = (state) => ({ active: h("span", { class: "badge good" }, "on"), trial: h("span", { class: "badge info" }, "on"), ended: h("span", { class: "badge warn" }, "over"), none: null })[state] ?? (state === "none" ? null : h("span", { class: "badge" }, "not counted yet"));
  const autopayBadge = (source, renews) => (source !== "play" ? "—" : renews ? h("span", { class: "badge good" }, "On") : h("span", { class: "badge warn" }, "Off"));
  /** The last day of a plan, and what happens then. */
  const planEndCell = (endsAt, state, renews) => (endsAt ? h("div", {}, day(endsAt), h("div", { class: "note", style: "margin:0" }, state === "ended" ? "over" : renews ? "renews by itself" : state === "trial" ? "trial ends" : "ends, does not renew")) : "—");
  /** What a payment was for: a plan, or (before plans) credits. */
  const boughtText = (p) => (p.plan ? `${p.plan.name} · ${PERIODS[p.plan.period] || p.plan.period}` : p.credits === null || p.credits === undefined ? "—" : `${num(p.credits)} credits`);
  const boughtCell = (p) => h("div", {}, boughtText(p), p.plan && p.plan.from && p.plan.to ? h("div", { class: "note", style: "margin:0" }, `${day(p.plan.from)} – ${day(p.plan.to)}`) : null);
  const amountCell = (p) => h("div", { title: p.amountSource === "list" ? "Google did not tell the amount charged" : null }, inr(p.amountPaise), p.amountSource === "list" ? h("div", { class: "note", style: "margin:0" }, "our list price") : null);

  const OUTCOME_TONES = { Paid: "good", "Came back without paying": "bad", "Expired unpaid": "warn", Cancelled: "", "On payment page (no result yet)": "warn", "Link created": "warn" };
  const outcomeBadge = (outcome) => h("span", { class: `badge ${OUTCOME_TONES[outcome] ?? ""}` }, outcome || "—");

  /* ---------- Date range (India time) ---------- */

  function istDate(offsetDays = 0) {
    const now = new Date(Date.now() + 5.5 * 3_600_000 + offsetDays * 86_400_000);
    return now.toISOString().slice(0, 10);
  }
  const startOf = (date) => new Date(`${date}T00:00:00+05:30`).toISOString();
  const endOf = (date) => new Date(`${date}T23:59:59.999+05:30`).toISOString();
  const PRESETS = {
    today: () => [istDate(), istDate()],
    yesterday: () => [istDate(-1), istDate(-1)],
    "7d": () => [istDate(-6), istDate()],
    "30d": () => [istDate(-29), istDate()],
    month: () => [`${istDate().slice(0, 8)}01`, istDate()],
    lastMonth: () => {
      const first = new Date(`${istDate().slice(0, 8)}01T00:00:00Z`);
      const last = new Date(first.getTime() - 86_400_000);
      return [`${last.toISOString().slice(0, 8)}01`, last.toISOString().slice(0, 10)];
    },
  };
  const PRESET_LABELS = { today: "Today", yesterday: "Yesterday", "7d": "7 days", "30d": "30 days", month: "This month", lastMonth: "Last month", custom: "Custom" };
  function loadRange() {
    try {
      const saved = JSON.parse(localStorage.getItem("admin-range") || "null");
      if (saved && (PRESETS[saved.preset] || saved.preset === "custom")) return saved;
    } catch { /* storage unavailable */ }
    return { preset: "30d" };
  }
  function rangeDates() {
    if (range.preset === "custom" && range.fromDate && range.toDate) return [range.fromDate, range.toDate];
    return (PRESETS[range.preset] || PRESETS["30d"])();
  }
  function rangeQuery() {
    const [from, to] = rangeDates();
    return `from=${encodeURIComponent(startOf(from))}&to=${encodeURIComponent(endOf(to))}`;
  }
  const rangeText = () => { const [from, to] = rangeDates(); return from === to ? day(startOf(from)) : `${day(startOf(from))} – ${day(startOf(to))}`; };

  function rangePicker(onChange) {
    const wrap = h("div", { class: "filters", style: "margin:0" });
    const seg = h("div", { class: "seg", role: "group", "aria-label": "Date range" });
    for (const key of Object.keys(PRESET_LABELS)) {
      seg.append(h("button", { type: "button", "aria-pressed": range.preset === key ? "true" : "false", onclick: () => {
        range = { ...range, preset: key };
        if (key === "custom" && !range.fromDate) { const [from, to] = PRESETS["30d"](); range.fromDate = from; range.toDate = to; }
        save(); onChange();
      } }, PRESET_LABELS[key]));
    }
    // The same choices as a select, shown instead of the buttons on phones (admin.css).
    const choose = h("select", { class: "input range-select", "aria-label": "Date range", onchange: (e) => {
      range = { ...range, preset: e.target.value };
      if (range.preset === "custom" && !range.fromDate) { const [from, to] = PRESETS["30d"](); range.fromDate = from; range.toDate = to; }
      save(); onChange();
    } }, Object.entries(PRESET_LABELS).map(([key, label]) => h("option", { value: key, selected: range.preset === key }, label)));
    wrap.append(seg, choose);
    if (range.preset === "custom") {
      const from = h("input", { class: "input", type: "date", value: range.fromDate, "aria-label": "From", onchange: (e) => { range.fromDate = e.target.value; save(); onChange(); } });
      const to = h("input", { class: "input", type: "date", value: range.toDate, "aria-label": "To", onchange: (e) => { range.toDate = e.target.value; save(); onChange(); } });
      wrap.append(from, to);
    }
    function save() { try { localStorage.setItem("admin-range", JSON.stringify(range)); } catch { /* ignore */ } }
    return wrap;
  }

  /* ---------- API ---------- */

  class ApiError extends Error { constructor(message, status, code) { super(message); this.status = status; this.code = code; } }

  async function api(path, options = {}, retried = false) {
    const user = auth.currentUser;
    if (!user) throw new ApiError("Signed out.", 401, "auth_required");
    const token = await user.getIdToken();
    let response;
    try {
      response = await fetch(`${API}${path}`, { method: options.method || (options.body ? "POST" : "GET"), headers: { authorization: `Bearer ${token}`, ...(options.body ? { "content-type": "application/json" } : {}) }, body: options.body ? JSON.stringify(options.body) : undefined });
    } catch {
      throw new ApiError("Could not reach the server. Check your connection.", 0, "offline");
    }
    if (options.raw && response.ok) return response;
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && data.error === "reauth_required" && !retried) {
      await reauthenticate();
      return api(path, options, true);
    }
    if (!response.ok) throw new ApiError(data.message || `Request failed (${response.status}).`, response.status, data.error);
    return data;
  }

  async function reauthenticate() {
    const user = auth.currentUser;
    const google = user.providerData.some((item) => item.providerId === "google.com");
    const ok = await confirmDialog({ title: "Confirm it's you", body: "Changes like credit adjustments need a fresh sign-in. Sign in again to continue.", confirm: "Sign in again" });
    if (!ok) throw new ApiError("Cancelled.", 401, "reauth_cancelled");
    if (google) {
      await user.reauthenticateWithPopup(new firebase.auth.GoogleAuthProvider());
    } else {
      const password = await promptDialog({ title: "Enter your password", label: `Password for ${user.email}`, type: "password" });
      if (!password) throw new ApiError("Cancelled.", 401, "reauth_cancelled");
      await user.reauthenticateWithCredential(firebase.auth.EmailAuthProvider.credential(user.email, password));
    }
    await user.getIdToken(true);
  }

  async function download(path, name) {
    const response = await api(path, { raw: true });
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = h("a", { href: url, download: name });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  /* ---------- Dialogs ---------- */

  function confirmDialog({ title, body, confirm = "Confirm", danger = false }) {
    return new Promise((resolve) => {
      put(dialog, h("form", { method: "dialog" },
        h("h2", {}, title), h("p", { style: "margin:0;color:var(--text-2)" }, body),
        h("div", { class: "actions" }, h("button", { class: "btn", value: "no" }, "Cancel"), h("button", { class: `btn ${danger ? "danger" : "primary"}`, value: "yes" }, confirm))));
      dialog.onclose = () => resolve(dialog.returnValue === "yes");
      dialog.showModal();
    });
  }

  function promptDialog({ title, label, type = "text" }) {
    return new Promise((resolve) => {
      const input = h("input", { class: "input", type, required: true, autocomplete: type === "password" ? "current-password" : "off" });
      put(dialog, h("form", { method: "dialog" }, h("h2", {}, title), h("label", {}, label, input),
        h("div", { class: "actions" }, h("button", { class: "btn", value: "no", formnovalidate: true }, "Cancel"), h("button", { class: "btn primary", value: "yes" }, "Continue"))));
      dialog.onclose = () => resolve(dialog.returnValue === "yes" ? input.value : null);
      dialog.showModal();
      input.focus();
    });
  }

  function formDialog({ title, fields, submit, danger = false, intro }) {
    return new Promise((resolve) => {
      const inputs = fields.map((field) => {
        const input = field.options
          ? h("select", { class: "input", name: field.name }, field.options.map(([value, label]) => h("option", { value, selected: value === field.value }, label)))
          : h("input", { class: "input", name: field.name, type: field.type || "text", required: field.required !== false, min: field.min, max: field.max, minlength: field.minlength, placeholder: field.placeholder || "", value: field.value ?? "" });
        return { field, input };
      });
      put(dialog, h("form", { method: "dialog" }, h("h2", {}, title), intro ? h("p", { style: "margin:0;color:var(--text-2)" }, intro) : null,
        inputs.map(({ field, input }) => h("label", {}, field.label, input)),
        h("div", { class: "actions" }, h("button", { class: "btn", value: "no", formnovalidate: true }, "Cancel"), h("button", { class: `btn ${danger ? "danger" : "primary"}`, value: "yes" }, submit))));
      dialog.onclose = () => resolve(dialog.returnValue === "yes" ? Object.fromEntries(inputs.map(({ field, input }) => [field.name, input.value])) : null);
      dialog.showModal();
    });
  }

  /* ---------- Building blocks ---------- */

  const tile = (label, value, sub) => h("div", { class: "tile" }, h("div", { class: "label" }, label), h("div", { class: "value" }, value), sub ? h("div", { class: "sub" }, sub) : null);
  const loading = () => h("div", { class: "grid kpis" }, Array.from({ length: 6 }, () => h("div", { class: "skeleton" })));
  const errorBox = (error, retry) => h("div", { class: "notice bad" }, error.message || "Something went wrong.", " ", retry ? h("button", { class: "btn small", onclick: retry }, "Retry") : null);

  function table(columns, rows, { onRow, empty = "Nothing here yet." } = {}) {
    if (!rows.length) return h("div", { class: "table-wrap" }, h("div", { class: "empty" }, empty));
    return h("div", { class: "table-wrap" }, h("table", {},
      h("thead", {}, h("tr", {}, columns.map((column) => h("th", { class: column.num ? "num" : "", scope: "col" }, column.label)))),
      h("tbody", {}, rows.map((row) => h("tr", { class: onRow ? "link" : "", tabindex: onRow ? "0" : null, onclick: onRow ? () => onRow(row) : null, onkeydown: onRow ? (e) => { if (e.key === "Enter") onRow(row); } : null },
        // data-label: on phones each row becomes a card of "label: value" pairs (admin.css).
        columns.map((column) => h("td", { class: [column.num ? "num" : "", column.wrap ? "wrap" : "", column.mono ? "mono" : ""].join(" "), "data-label": typeof column.label === "string" && column.label ? column.label : null }, column.render ? column.render(row) : row[column.key] ?? "—")))))));
  }

  function pager(result, go) {
    return h("div", { class: "pager" }, `${num(result.total)} result${result.total === 1 ? "" : "s"} · page ${result.page} of ${result.pages}`,
      h("div", { class: "filters", style: "margin:0" },
        h("button", { class: "btn small", disabled: result.page <= 1, onclick: () => go(result.page - 1) }, "Previous"),
        h("button", { class: "btn small", disabled: result.page >= result.pages, onclick: () => go(result.page + 1) }, "Next")));
  }

  /** One series of daily values as columns, with a hover tooltip and a screen-reader table. */
  function dayChart(title, points, format) {
    // Drawn at about the size it is shown, so 11px labels stay 11px.
    const width = 340;
    const height = 180;
    const pad = { top: 12, right: 6, bottom: 22, left: 40 };
    const max = Math.max(1, ...points.map((point) => point.value));
    const low = Math.min(0, ...points.map((point) => point.value));
    const step = niceStep(Math.max(max, -low) / 3);
    const top = Math.ceil(max / step) * step;
    // Below zero only when a day is (a loss).
    const bottom = low < 0 ? -Math.ceil(-low / step) * step : 0;
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;
    const slot = plotW / Math.max(1, points.length);
    const barW = Math.min(24, Math.max(2, slot - 2));
    const y = (value) => pad.top + plotH - ((value - bottom) / (top - bottom)) * plotH;
    const tip = h("div", { class: "tooltip" });
    const node = svg("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": title });
    for (let value = bottom; value <= top; value += step) {
      node.append(svg("line", { class: bottom < 0 && value === 0 ? "gridline zero" : "gridline", x1: pad.left, x2: width - pad.right, y1: y(value), y2: y(value) }));
      node.append(svg("text", { class: "tick", x: pad.left - 6, y: y(value) + 4, "text-anchor": "end" }, compact(value, format)));
    }
    const labelEvery = Math.ceil(points.length / 5);
    points.forEach((point, index) => {
      const x = pad.left + index * slot + (slot - barW) / 2;
      const down = point.value < 0;
      const barH = Math.abs(y(0) - y(point.value));
      const r = Math.min(4, barW / 2, barH);
      const inward = down ? -r : r;
      // Rounded at the data end only, square at the baseline.
      const d = barH > 0 ? `M${x},${y(0)} V${y(point.value) + inward} Q${x},${y(point.value)} ${x + r},${y(point.value)} H${x + barW - r} Q${x + barW},${y(point.value)} ${x + barW},${y(point.value) + inward} V${y(0)} Z` : "";
      const hit = svg("rect", { class: "bar-hit", x: pad.left + index * slot, y: pad.top, width: slot, height: plotH });
      const bar = svg("path", { class: down ? "bar loss" : "bar", d });
      hit.addEventListener("mouseenter", () => {
        bar.classList.add("active");
        tip.textContent = `${day(startOf(point.day))}: ${format ? format(point.value) : num(point.value)}`;
        const box = node.getBoundingClientRect();
        tip.style.left = `${((x + barW / 2) / width) * box.width}px`;
        tip.style.top = `${(y(point.value) / height) * box.height}px`;
        tip.style.opacity = "1";
      });
      hit.addEventListener("mouseleave", () => { bar.classList.remove("active"); tip.style.opacity = "0"; });
      node.append(hit, bar);
      if (index % labelEvery === 0) node.append(svg("text", { class: "tick", x: x + barW / 2, y: height - 6, "text-anchor": "middle" }, new Date(startOf(point.day)).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })));
    });
    const total = points.reduce((sum, point) => sum + point.value, 0);
    return h("div", { class: "card" }, h("h2", {}, title), h("div", { class: "note", style: "margin:-6px 0 8px" }, `Total ${format ? format(total) : num(total)} · ${rangeText()}`),
      h("div", { class: "chart" }, node, tip),
      h("table", { class: "sr-only" }, h("caption", {}, title), h("tbody", {}, points.map((point) => h("tr", {}, h("th", {}, point.day), h("td", {}, format ? format(point.value) : point.value))))));
  }
  function niceStep(raw) {
    const power = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
    return [1, 2, 5, 10].map((m) => m * power).find((value) => value >= raw) || power * 10;
  }
  function compact(value, format) {
    if (value < 0) return `-${compact(-value, format)}`;
    if (format === inr) value = value / 100;
    const prefix = format === inr ? "₹" : "";
    return value >= 100000 ? `${prefix}${(value / 100000).toFixed(1)}L` : value >= 1000 ? `${prefix}${(value / 1000).toFixed(value >= 10000 ? 0 : 1)}K` : `${prefix}${value}`;
  }

  /* ---------- Pages ---------- */

  const NAV = [
    { group: "Intelligence", feature: "bi" },
    { id: "bi-overview", label: "Business Overview", permission: "bi", feature: "bi" },
    { id: "bi-trials", label: "Trial to Paid", permission: "bi", feature: "bi" },
    { id: "bi-api", label: "API Setup Conversion", permission: "bi", feature: "bi" },
    { id: "bi-repeat", label: "Repeat Customers", permission: "bi", feature: "bi" },
    { id: "bi-revenue", label: "Revenue Intelligence", permission: ["bi", "payments", "bi.revenue"], feature: "bi" },
    { group: "Monitor" },
    { id: "overview", label: "Overview", permission: "overview" },
    { id: "activity", label: "Active users", permission: "users" },
    { id: "daily", label: "Documents per day", permission: "users" },
    { id: "users", label: "Users & businesses", permission: "users" },
    { id: "support", label: "Support", permission: "support" },
    { id: "logins", label: "E-way bill login checks", permission: "users" },
    { id: "ewbs", label: "E-way bills", permission: "ewbs" },
    { id: "einvoice-logins", label: "E-invoice login checks", permission: "users" },
    { id: "einvoices", label: "E-invoices", permission: "ewbs" },
    { id: "catalogues", label: "Products & catalogues", permission: "users" },
    { id: "orders", label: "Customer orders", permission: "users" },
    { id: "api", label: "API usage & quota", permission: "api" },
    { group: "Money" },
    { id: "analysis", label: "Analysis (daily profit)", permission: ["payments", "bi.revenue"] },
    { id: "subscriptions", label: "Subscriptions", permission: "payments" },
    { id: "payments", label: "Payments", permission: "payments" },
    { id: "upi", label: "UPI payments", permission: "payments" },
    { id: "credits", label: "Old credits", permission: "credits" },
    { id: "reconciliation", label: "Reconciliation", permission: "reconcile" },
    { group: "Growth" },
    { id: "email", label: "Email", permission: "email" },
    { group: "Admin" },
    { id: "reports", label: "Reports & export", permission: "export" },
    { id: "audit", label: "Audit log", permission: "audit" },
    { id: "settings", label: "Settings & health", permission: "health" },
    { id: "admins", label: "Admins & roles", permission: "admins" },
  ];
  const canDo = (permission) => Boolean(me) && (Array.isArray(permission) ? permission.every((one) => me.permissions.includes(one)) : me.permissions.includes(permission));
  /** A NAV entry this admin may open: its permission(s), and its feature switched on by the server. */
  const navAllowed = (item) => (!item.feature || (me && me.features && me.features[item.feature] !== false)) && (!item.id || canDo(item.permission));

  // Portal login checks: the portal only ever says "Invalid login credentials (108)", so each row shows what
  // the user changed since the previous try, the password shape, and (once a later login works) which field was wrong.
  const passwordShape = (p) => p ? [`${p.length} chars`, p.upper ? "A-Z" : null, p.lower ? "a-z" : null, p.digit ? "0-9" : null, p.special ? "SPECIAL CHARS" : null].filter(Boolean).join(" · ") : "—";
  const changedText = (c) => !c ? "first try" : c.username && c.password ? "both changed" : c.username ? "username changed" : c.password ? "password changed" : "NOTHING changed (same login again)";
  const loginColumns = (withUser) => [
    { label: "Time", render: (r) => when(r.at) },
    ...(withUser ? [{ label: "Business", wrap: true, render: (r) => r.businessName || r.uid.slice(0, 8) }] : []),
    { label: "GSTIN", mono: true, key: "gstin" },
    { label: "API username", mono: true, key: "username" },
    { label: "Password", wrap: true, render: (r) => passwordShape(r.password) },
    { label: "Vs previous try", wrap: true, render: (r) => changedText(r.changed) },
    { label: "Result", render: (r) => badge(r.outcome === "valid" ? "active" : r.outcome.startsWith("refused") || r.outcome === "blocked_input" ? "suspended" : "unknown", r.outcome) },
    { label: "Portal said", wrap: true, render: (r) => r.portal || "—" },
    { label: "What was wrong", wrap: true, render: (r) => r.verdict || (r.outcome.startsWith("refused") ? "not known yet (portal does not say; shows once a later login works)" : "") },
  ];

  /* ---------- E-invoices, their logins, products and orders: words, badges and columns ---------- */

  const EINV_STATES = { generated: ["Generated", "good"], cancelled: ["Cancelled", ""], rejected: ["Refused", "bad"], unknown: ["Not confirmed", "warn"], pending: ["Running", "warn"] };
  const einvBadge = (r) => h("div", { class: "filters", style: "margin:0;gap:4px" }, h("span", { class: `badge ${(EINV_STATES[r.state] || [])[1] ?? ""}` }, (EINV_STATES[r.state] || [r.state])[0]), r.testMode ? h("span", { class: "badge info", title: "Made in test mode: not sent to the government portal" }, "Test") : null);
  const DOC_TYPES = { INV: "Invoice", CRN: "Credit note", DBN: "Debit note" };
  const ownerCell = (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.businessName || "—"), h("div", { class: "note", style: "margin:0" }, r.userEmail || r.uid.slice(0, 10)));
  const einvoiceColumns = (withUser) => [
    { label: "Invoice", render: (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.invoiceNumber), h("div", { class: "note", style: "margin:0" }, `${DOC_TYPES[r.docType] || r.docType} · ${day(r.invoiceDate)}`)) },
    ...(withUser ? [{ label: "User", wrap: true, render: ownerCell }] : []),
    { label: "Buyer", wrap: true, render: (r) => h("div", {}, r.buyerName || "—", h("div", { class: "note mono", style: "margin:0" }, r.buyerGstin || "")) },
    { label: "Value", num: true, render: (r) => inr(r.totalPaise) },
    { label: "Status", render: einvBadge },
    { label: "Made", render: (r) => when(r.at) },
    { label: "IRN and e-way bill", render: (r) => h("div", {}, h("div", { class: "mono", title: r.irn || "" }, r.irn ? `${r.irn.slice(0, 12)}…` : "—"), r.ewbNumber ? h("div", { class: "note mono", style: "margin:0" }, r.ewbNumber) : r.withEwb ? h("div", { class: "note", style: "margin:0" }, "no e-way bill") : null) },
  ];

  const LOGIN_STATES = { verified: ["Working", "good"], refused: ["Refused", "bad"], unchecked: ["Not checked yet", "warn"] };
  const LOGIN_SOURCES = { einvoice: "Own e-invoice login", ewb: "E-way bill login" };
  const einvoiceLoginColumns = (withUser) => [
    ...(withUser ? [{ label: "User", wrap: true, render: ownerCell }] : []),
    { label: "GSTIN", mono: true, key: "gstin" },
    { label: "API username", mono: true, key: "username" },
    { label: "Login used", render: (r) => LOGIN_SOURCES[r.source] },
    { label: "Status", render: (r) => h("span", { class: `badge ${LOGIN_STATES[r.status][1]}` }, LOGIN_STATES[r.status][0]) },
    { label: "Checked", render: (r) => when(r.at) },
    ...(withUser ? [{ label: "Tries", num: true, render: (r) => h("div", {}, num(r.tries), r.refused ? h("div", { class: "note", style: "margin:0" }, `${num(r.refused)} refused`) : null) }] : []),
  ];
  const TRY_VIA = { save: "Saving the login", check: "Trying the e-way bill login", einvoice: "Making an e-invoice" };
  // What the e-way bill login checks show, and which login it was.
  const einvoiceTryColumns = (withUser) => [
    { label: "Time", render: (r) => when(r.at) },
    ...(withUser ? [{ label: "User", wrap: true, render: ownerCell }] : []),
    { label: "API username and GSTIN", render: (r) => h("div", {}, r.username ? h("div", { class: "mono", style: "font-weight:600" }, r.username) : h("div", { class: "note", style: "margin:0", title: "Usernames of refused tries are kept from this version of the server on" }, "username not kept then"), h("div", { class: "note mono", style: "margin:0" }, r.gstin)) },
    { label: "Result", wrap: true, render: (r) => h("div", {}, badge(r.outcome === "valid" ? "active" : r.outcome.startsWith("refused") ? "suspended" : "unknown", r.outcome), r.portal ? h("div", { class: "note", style: "margin:2px 0 0" }, `Portal said: ${r.portal}`) : null, r.outcome.startsWith("refused") && r.password ? h("div", { class: "note", style: "margin:0" }, `What was wrong: ${r.verdict || "not known yet"}`) : null) },
    { label: "Login used", wrap: true, render: (r) => h("div", {}, LOGIN_SOURCES[r.source], h("div", { class: "note", style: "margin:0" }, TRY_VIA[r.via] || ""),
      r.password ? [h("div", { class: "note", style: "margin:0" }, `Password: ${passwordShape(r.password)}`), h("div", { class: "note", style: "margin:0" }, r.changed ? `Since the try before: ${changedText(r.changed)}` : "First try")] : null) },
  ];

  const ORDER_STATES = { new: ["New", "info"], seen: ["Opened", "warn"], done: ["Done", "good"], converted: ["Made into a document", "good"], rejected: ["Rejected", "bad"] };
  const orderBadge = (r) => h("span", { class: `badge ${(ORDER_STATES[r.status] || [])[1] ?? ""}` }, r.status === "converted" && r.documentType ? `→ ${r.documentType}` : (ORDER_STATES[r.status] || [r.status])[0]);
  const orderColumns = (withUser) => [
    { label: "Order", render: (r) => `#${r.number}` },
    { label: "Received", render: (r) => when(r.createdAt) },
    ...(withUser ? [{ label: "Seller (our user)", wrap: true, render: ownerCell }] : []),
    { label: "Customer", wrap: true, render: (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.customerFirm || r.customerName || "—"), h("div", { class: "note", style: "margin:0" }, [r.customerFirm ? r.customerName : "", r.customerMobile].filter(Boolean).join(" · "))) },
    { label: "Items", num: true, render: (r) => num(r.items) },
    { label: "Value with GST", num: true, render: (r) => inr(r.totalPaise) },
    { label: "Status", render: orderBadge },
  ];
  /** A row of tiles: [label, value, note]. */
  const tiles = (...items) => h("div", { class: "grid kpis" }, items.filter(Boolean).map(([label, value, sub]) => tile(label, value, sub)));
  const gain = (paise) => (paise === null || paise === undefined ? "—" : h("span", { class: paise > 0 ? "gain" : paise < 0 ? "loss-text" : "" }, `${paise > 0 ? "+" : ""}${inr(paise)}`));
  const exportButton = (path, name) => (canDo("export") ? h("button", { class: "btn", onclick: () => download(path, name) }, "Export CSV") : null);

  const pages = {
    async einvoices(view, params) {
      if (params[0]) return einvoiceDetail(view, params[0], params[1]);
      const state = { q: "", state: "", kind: "real", page: 1, ...(pages.einvoices.state || {}) };
      pages.einvoices.state = state;
      view.append(head("E-invoices", "Every e-invoice (IRN) our users made or tried to make. Read-only: they are made and cancelled only from the app.", h("div", { class: "filters", style: "margin:0" }, rangePicker(render), exportButton(`/export/einvoices?${rangeQuery()}&${filterQuery(state)}`, "einvoices.csv"))));
      const top = h("div", {});
      const list = h("div", {}, loading());
      const reload = () => { state.page = 1; load(); };
      view.append(top, h("div", { class: "filters section" },
        h("input", { class: "input", type: "search", placeholder: "Search invoice no., IRN, buyer, GSTIN, user email", value: state.q, "aria-label": "Search e-invoices", onchange: (e) => { state.q = e.target.value; reload(); } }),
        select("Status", state.state, [["", "Any status"], ...Object.entries(EINV_STATES).map(([key, [label]]) => [key, label])], (v) => { state.state = v; reload(); }),
        select("Kind", state.kind, [["real", "Real"], ["test", "Test mode"], ["", "Real and test"]], (v) => { state.kind = v; reload(); })), list);
      async function load() {
        put(list, loading());
        try {
          const result = await api(`/einvoices?${rangeQuery()}&${filterQuery(state)}&page=${state.page}`);
          const s = result.summary;
          put(top, tiles(["E-invoices in period", num(s.generated), `${num(s.today)} today · ${num(s.allTime)} all time`], ["Users making them", num(s.users), "in period"], ["Value", inr(s.valuePaise), "cancelled ones left out"], ["With an e-way bill", num(s.withEwb), "made in the same step"],
            ["Cancelled", num(s.cancelled)], ["Refused", num(s.refused), s.unknown ? `${num(s.unknown)} not confirmed` : "by the portal, or a wrong login"], s.test ? ["Test mode", num(s.test), "not counted above"] : null));
          put(list, table(einvoiceColumns(true), result.items, { onRow: (r) => go(`einvoices/${encodeURIComponent(r.uid)}/${encodeURIComponent(r.id)}`), empty: "No e-invoices in this period." }), pager(result, (p) => { state.page = p; load(); }));
        } catch (error) { put(list, errorBox(error, load)); }
      }
      await load();
    },

    async "einvoice-logins"(view) {
      const state = biState("einvoice-logins", { days: "30" });
      view.append(head("E-invoice login checks", "The API username each user uses for e-invoices, and every try of it. Passwords are never kept, only their length and kinds of characters.",
        select("Period", state.days, [["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["180", "Last 180 days"]], (v) => { state.days = v; render(); })));
      const body = h("div", {}, loading());
      view.append(body);
      const d = await api(`/einvoice-logins?days=${state.days}`);
      const s = d.summary;
      const openUser = { onRow: (r) => go(`users/${encodeURIComponent(r.uid)}`) };
      put(body,
        tiles(["Users with a working login", num(s.working), "can make e-invoices"], ["Own e-invoice login", num(s.own), "GSTINs"], ["E-way bill login works", num(s.shared), "GSTINs, nothing more to set up"], ["Users stuck", num(s.stuck), "refused, and none works yet"], ["Tries in period", num(s.tries), `${num(s.refused)} refused`]),
        h("div", { class: "card section" }, h("h2", {}, "Each user's e-invoice login now"), table(einvoiceLoginColumns(true), d.logins, { ...openUser, empty: "No user has an e-invoice login yet." })),
        h("div", { class: "card section" }, h("h2", {}, `Every try in the last ${d.days} days`),
          h("p", { class: "note", style: "margin-top:0" }, "Older tries show the GSTIN and the result only: usernames, the portal's answer and password shapes are kept from this version of the server on. The portal never says which field is wrong; \"What was wrong\" is worked out once the same GSTIN logs in."),
          table(einvoiceTryColumns(true), d.rows, { ...openUser, empty: "No tries in this period." })));
    },

    async catalogues(view) {
      const state = { q: "", has: "", sort: "products", page: 1, ...(pages.catalogues.state || {}) };
      pages.catalogues.state = state;
      view.append(head("Products & catalogues", "Which users added products, which of them share a catalogue link, and the orders they get through it.", exportButton(`/export/catalogues?${filterQuery(state)}`, "catalogues.csv")));
      const top = h("div", {});
      const list = h("div", {}, loading());
      const reload = () => { state.page = 1; load(); };
      view.append(top, h("div", { class: "filters section" },
        h("input", { class: "input", type: "search", placeholder: "Search business, email, GSTIN", value: state.q, "aria-label": "Search users", onchange: (e) => { state.q = e.target.value; reload(); } }),
        select("Show", state.has, [["", "Everyone with any of these"], ["products", "Added products"], ["link", "Shares a catalogue link"], ["nolink", "Products, but no link"], ["orders", "Got orders"]], (v) => { state.has = v; reload(); }),
        select("Sort", state.sort, [["products", "Most products"], ["orders", "Most orders"], ["value", "Highest order value"], ["lastOrderAt", "Latest order"], ["lastProductAt", "Latest product change"], ["firstLinkAt", "Newest link"]], (v) => { state.sort = v; reload(); })), list);
      async function load() {
        put(list, loading());
        try {
          const result = await api(`/catalogues?${filterQuery(state)}&page=${state.page}`);
          const s = result.summary;
          put(top, tiles(["Users with products", num(s.withProducts), `of ${num(s.accounts)} users`], ["Products added", num(s.products), "services included"], ["Users with a catalogue link", num(s.withLink), `${num(s.linksOpen)} open now`], ["Users who got orders", num(s.withOrders)], ["Orders received", num(s.orders), `${num(s.ordersNew)} not opened yet`], ["Order value", inr(s.ordersPaise), "with GST, rejected left out"]));
          put(list, table([
            { label: "User", wrap: true, render: (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.businessName || r.name || "—"), h("div", { class: "note", style: "margin:0" }, r.userEmail || r.uid.slice(0, 10))) },
            { label: "Products", num: true, render: (r) => h("div", {}, num(r.products + r.services), r.variants || r.services ? h("div", { class: "note", style: "margin:0" }, [r.variants ? `${num(r.variants)} variants` : "", r.services ? `${num(r.services)} services` : ""].filter(Boolean).join(" · ")) : null) },
            { label: "With photo", num: true, render: (r) => num(r.withPhoto) },
            { label: "In catalogue", num: true, render: (r) => h("div", {}, num(r.catalogueLimit === null ? r.inCatalogue : Math.min(r.inCatalogue, r.catalogueLimit)), r.catalogueLimit !== null && r.inCatalogue > r.catalogueLimit ? h("div", { class: "note", style: "margin:0" }, `plan limit, ${num(r.inCatalogue)} ticked`) : null) },
            { label: "Catalogue link", render: (r) => (r.links.length ? h("div", {}, h("span", { class: `badge ${r.linkOpen ? "good" : "warn"}` }, r.linkOpen ? "Open" : "Closed by plan"), h("div", { class: "note", style: "margin:0" }, `since ${day(r.firstLinkAt)}${r.links.length > 1 ? ` · ${r.links.length} firms` : ""}`)) : "—") },
            { label: "Orders", num: true, render: (r) => h("div", {}, num(r.orders), r.ordersNew ? h("div", { class: "note", style: "margin:0" }, `${num(r.ordersNew)} new`) : null) },
            { label: "Order value", num: true, render: (r) => (r.orders ? inr(r.ordersPaise) : "—") },
            { label: "Last order", render: (r) => day(r.lastOrderAt) },
            { label: "Last product change", render: (r) => day(r.lastProductAt) },
          ], result.items, { onRow: (r) => go(`users/${encodeURIComponent(r.uid)}/shop`), empty: "No users match." }), pager(result, (p) => { state.page = p; load(); }),
            h("div", { class: "note" }, `Data as of ${when(result.builtAt)} (refreshed every 5 minutes). A catalogue PDF is made on the phone and never reaches the server, so only shared links are counted.`));
        } catch (error) { put(list, errorBox(error, load)); }
      }
      await load();
    },

    async orders(view, params) {
      if (params[0]) return orderDetail(view, params[0], params[1]);
      const state = { q: "", status: "", page: 1, ...(pages.orders.state || {}) };
      pages.orders.state = state;
      view.append(head("Customer orders", "Orders our users received from their customers through catalogue links.", h("div", { class: "filters", style: "margin:0" }, rangePicker(render), exportButton(`/export/orders?${rangeQuery()}&${filterQuery(state)}`, "orders.csv"))));
      const top = h("div", {});
      const list = h("div", {}, loading());
      const reload = () => { state.page = 1; load(); };
      view.append(top, h("div", { class: "filters section" },
        h("input", { class: "input", type: "search", placeholder: "Search seller, customer, mobile, GSTIN, product", value: state.q, "aria-label": "Search orders", onchange: (e) => { state.q = e.target.value; reload(); } }),
        select("Status", state.status, [["", "Any status"], ...Object.entries(ORDER_STATES).map(([key, [label]]) => [key, label])], (v) => { state.status = v; reload(); })), list);
      async function load() {
        put(list, loading());
        try {
          const result = await api(`/orders?${rangeQuery()}&${filterQuery(state)}&page=${state.page}`);
          const s = result.summary;
          put(top, tiles(["Orders in period", num(s.orders)], ["Users who got them", num(s.sellers)], ["Order value", inr(s.valuePaise), "with GST, rejected left out"], ["Not opened yet", num(s.new)], ["Made into a document", num(s.converted), "invoice or challan"], ["Rejected", num(s.rejected)]));
          put(list, table(orderColumns(true), result.items, { onRow: (r) => go(`orders/${encodeURIComponent(r.uid)}/${encodeURIComponent(r.id)}`), empty: "No orders in this period." }), pager(result, (p) => { state.page = p; load(); }));
        } catch (error) { put(list, errorBox(error, load)); }
      }
      await load();
    },

    async analysis(view) {
      view.append(head("Analysis", "API credits used, money received and profit, day by day (India time).", h("div", { class: "filters", style: "margin:0" }, rangePicker(render), exportButton(`/export/analysis?${rangeQuery()}`, "analysis.csv"))));
      const body = h("div", {}, loading());
      view.append(body);
      const d = await api(`/analysis?${rangeQuery()}`);
      const t = d.totals;
      const days = [...d.days].reverse();
      const today = d.days.find((r) => r.day === istDate());
      const dayName = (value) => day(`${value}T12:00:00+05:30`);
      const rate = inr(d.creditPaise);
      const oldSales = t.creditSales > 0;
      const chart = (title, value, format) => dayChart(title, d.days.map((r) => ({ day: r.day, value: value(r) ?? 0 })), format);
      put(body,
        h("div", { class: "note", style: "margin:-8px 0 12px" }, `${rangeText()} · 1 credit = ${rate} · profit = money received − credits × ${rate}`),
        t.capped ? h("div", { class: "notice warn" }, "A day in this period has more than 20,000 API calls; its credits are counted from the latest 20,000.") : null,
        t.unknownDays ? h("div", { class: "notice warn" }, `${num(t.unknownDays)} days are older than the API call log (120 days), so their credits and profit are not known and not in the totals.`) : null,
        tiles(["Profit in period", gain(t.profitPaise), today ? `today ${inr(today.profitPaise)}` : null], ["Subscription money", inr(t.subscriptionPaise), `${num(t.subscriptions)} payment${t.subscriptions === 1 ? "" : "s"}${today ? ` · today ${inr(today.subscriptionPaise)}` : ""}`],
          oldSales ? ["Old credit sales", inr(t.creditSalesPaise), `${num(t.creditSales)} payment${t.creditSales === 1 ? "" : "s"}, before plans`] : null,
          ["API credits used", num(t.credits), today ? `today ${num(today.credits)}` : null], ["API cost", inr(t.costPaise), `${num(t.credits)} × ${rate}`],
          ["gstinapi.in credits left", d.quota ? num(d.quota.creditsRemaining) : "Not reported", d.quota ? `worth ${inr(d.quota.creditsRemaining * d.creditPaise)} · ${when(d.quota.reportedAt)}` : "shown after the provider reports it"]),
        h("div", { class: "grid three section" }, chart("Profit per day", (r) => r.profitPaise, inr), chart("Money received per day", (r) => r.moneyPaise, inr), chart("API credits used per day", (r) => r.credits)),
        h("div", { class: "card section" }, h("h2", {}, "Day by day"), table([
          { label: "Date", render: (r) => dayName(r.day) },
          { label: "Credits used", num: true, render: (r) => num(r.credits) },
          { label: `API cost (× ${rate})`, num: true, render: (r) => inr(r.costPaise) },
          { label: "Subscriptions", num: true, render: (r) => h("div", {}, r.subscriptions ? inr(r.subscriptionPaise) : "—", r.subscriptions ? h("div", { class: "note", style: "margin:0" }, `${num(r.subscriptions)} payment${r.subscriptions === 1 ? "" : "s"}`) : null) },
          ...(oldSales ? [{ label: "Old credit sales", num: true, render: (r) => (r.creditSales ? inr(r.creditSalesPaise) : "—") }] : []),
          { label: "Profit", num: true, render: (r) => gain(r.profitPaise) },
          { label: "Credits left that day", num: true, render: (r) => num(r.balance) },
        ], days, { empty: "No days in this period." })),
        h("div", { class: "grid two section" },
          h("div", { class: "card" }, h("h2", {}, "What used the credits"), table([
            { label: "For", wrap: true, render: (r) => h("div", {}, r.label, h("div", { class: "note", style: "margin:0" }, `${num(r.paid)} × ${r.price}${r.refused ? ` + ${num(r.refused)} refused × ${d.refusedCredits}` : ""}`)) },
            { label: "Credits", num: true, render: (r) => num(r.credits) }, { label: "Cost", num: true, render: (r) => inr(r.costPaise) },
          ], d.operations, { empty: "No credits used in this period." })),
          h("div", { class: "card" }, h("h2", {}, "Plans sold"), table([{ label: "Plan", key: "plan" }, { label: "Period", key: "period" }, { label: "Payments", num: true, render: (r) => num(r.count) }, { label: "Money", num: true, render: (r) => inr(r.paise) }], d.plans, { empty: "No plan payments in this period." }))),
        h("div", { class: "bi-footer section" }, h("div", {}, "How this is worked out"), h("ul", {},
          h("li", {}, "Money received is what customers paid: Google Play's fee and GST are not taken off. Free trials, plans given by an admin and test purchases are not in it."),
          t.listPriced ? h("li", {}, `${num(t.listPriced)} payment${t.listPriced === 1 ? " is" : "s are"} at our list price, because Google did not tell the amount.`) : null,
          h("li", {}, `Credits are counted from our log of calls with gstinapi.in's published prices: e-way bill or e-invoice 3, cancel 2, GSTIN lookup 1, a document the portal refuses ${d.refusedCredits} (from 26 Dec 2026), login checks free. Test mode is free.`),
          h("li", {}, "\"Credits left that day\" is gstinapi.in's own figure after the day's last call, kept from this version of the server on: compare it with the day before to check the count."),
          h("li", {}, "Other costs (Google Maps distances, Firebase, ads) are not in it."))),
      );
    },

    /* ---------- Intelligence (docs/admin-intelligence) ---------- */

    async "bi-overview"(view) {
      view.append(head("Business Overview", "New accounts, activation, successful e-way bills and paying customers, compared with the period before.", rangePicker(render)));
      const body = h("div", {}, loading());
      view.append(body);
      const d = await api(`/bi/overview?${rangeQuery()}`);
      const k = d.kpis;
      put(body,
        h("div", { class: "note", style: "margin:-8px 0 12px" }, `${rangeText()} · compared with ${day(d.previousRange.from)} – ${day(d.previousRange.to)}`),
        h("div", { class: "grid kpis" },
          deltaTile("New accounts", num(k.newAccounts.value), k.newAccounts),
          deltaTile("Activated (API login verified)", num(k.activated.value), k.activated, `${num(k.activated.total)} activated in all`),
          deltaTile("Successful e-way bills", num(k.ewbsGenerated.value), k.ewbsGenerated),
          deltaTile("Generation success rate", pct(k.successRate.value), k.successRate, `${num(k.successRate.rejected)} rejected · ${num(k.successRate.unknown)} unknown`, "points"),
          deltaTile("Paying customers", num(k.payingCustomers.value), k.payingCustomers, `${num(k.payingCustomers.ever)} ever`),
          k.revenue ? deltaTile("Revenue", inr(k.revenue.value), k.revenue, `${num(k.revenue.paidCount)} payment${k.revenue.paidCount === 1 ? "" : "s"}`, inr) : null,
          tile("Paid plans on now", num(k.activePlans.value), `${num(k.activePlans.autopay)} on autopay${k.activePlans.monthlyPaise !== undefined ? ` · ${inr(k.activePlans.monthlyPaise)} a month` : ""}`),
          tile("On the free trial now", num(k.activePlans.trial))),
        h("div", { class: "grid three section" },
          dayChart("New accounts per day", d.series.newAccounts),
          dayChart("Successful e-way bills per day", d.series.ewbsGenerated),
          dayChart("Activations per day", d.series.activated),
          d.series.revenue ? dayChart("Revenue per day", d.series.revenue, inr) : null),
        h("div", { class: "card section" }, h("h2", {}, "Why submissions failed (rejected / unknown)"),
          table([{ label: "Code", mono: true, key: "code" }, { label: "Submissions", num: true, render: (r) => num(r.count) }], d.topErrors, { empty: "No failed submissions in this period." })),
        biFooter(d));
    },

    async "bi-api"(view) {
      const state = biState("bi-api", { cohort: "all" });
      view.append(head("API Setup Conversion", "Where accounts stop on the way from sign-up to a working e-way bill API login, why logins are refused, and who to help next.",
        h("div", { class: "filters", style: "margin:0" }, select("Accounts", state.cohort, [["all", "All accounts"], ["range", "Signed up in period"]], (value) => { state.cohort = value; render(); }), rangePicker(render))));
      const body = h("div", {}, loading());
      view.append(body);
      const d = await api(`/bi/api-setup?${rangeQuery()}&cohort=${encodeURIComponent(state.cohort)}`);
      const step = (key) => d.funnel.find((item) => item.key === key) || { count: 0 };
      const lists = [
        ["GSTIN set, never tried API login", d.lists.gstinNoTry],
        ["Refused, not retried in 48 h", d.lists.refusedNotRetried],
        ["Verified, no e-way bill yet", d.lists.verifiedNoEwb],
      ];
      const columns = [
        { label: "Business", wrap: true, render: (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.businessName || "—"), h("div", { class: "note mono", style: "margin:0" }, r.uid.slice(0, 10))) },
        { label: "GSTIN", mono: true, render: (r) => r.gstin || "—" },
        ...(d.pii ? [{ label: "Email", render: (r) => r.email || "—" }, { label: "Phone", mono: true, render: (r) => r.phone || "—" }] : []),
        { label: "Last activity", render: (r) => when(r.lastActivityAt) },
        { label: "Attempts", num: true, render: (r) => num(r.attempts) },
        { label: "Last try", render: (r) => when(r.lastAttemptAt) },
      ];
      const tabBar = h("div", { class: "tabs", role: "tablist" });
      const panel = h("div", { role: "tabpanel" });
      const show = (index) => {
        [...tabBar.children].forEach((button, i) => button.setAttribute("aria-selected", i === index ? "true" : "false"));
        const [label, list] = lists[index];
        const copy = d.pii && list.rows.length ? h("button", { class: "btn small", type: "button", onclick: () => {
          const text = list.rows.map((r) => [r.businessName || "", r.phone || "", r.email || ""].join("\t")).join("\n");
          navigator.clipboard?.writeText(text).then(() => toast(`${num(list.rows.length)} rows copied`), () => toast("Could not copy"));
        } }, "Copy phone/email list") : null;
        put(panel, h("div", { class: "filters" }, h("span", { class: "note", style: "margin:0" }, `${num(list.total)} account${list.total === 1 ? "" : "s"}${list.capped ? ` · showing the ${num(list.rows.length)} most recently active` : ""}`), copy),
          table(columns, list.rows, { onRow: (r) => go(`users/${encodeURIComponent(r.uid)}`), empty: `Nobody in “${label}”.` }));
      };
      lists.forEach(([label, list], index) => tabBar.append(h("button", { role: "tab", type: "button", onclick: () => show(index) }, `${label} (${num(list.total)})`)));
      show(0);
      const reasons = d.reasons.map((r) => ({ label: r.label, value: r.attempts, sub: `${num(r.accounts)} account${r.accounts === 1 ? "" : "s"}` }));
      put(body,
        h("div", { class: "grid kpis" },
          tile("GSTIN set", num(step("gstin").count), `of ${num(step("accounts").count)} accounts`),
          tile("Tried an API login", num(step("apiStarted").count), `${num(d.attemptsInRange.total)} checks in period`),
          tile("Activated", num(step("activated").count), `${num(d.activatedInRange)} in period${d.activatedDateUnknown ? ` · ${num(d.activatedDateUnknown)} date unknown` : ""}`),
          tile("Refused in period", num(d.attemptsInRange.refused), `${num(d.attemptsInRange.accepted)} accepted`),
          tile("Sign-up → verified (median)", d.medianHoursSignupToVerified === null ? "—" : hoursText(d.medianHoursSignupToVerified), "where both dates are known")),
        h("div", { class: "grid two section" },
          h("div", { class: "card" }, h("h2", {}, "Funnel"), funnelChart(d.funnel)),
          h("div", { class: "card" }, h("h2", {}, "Why logins were refused (in period)"), hbars(reasons), h("p", { class: "note" }, "One refused attempt can match several reasons."))),
        h("div", { class: "card section" }, h("h2", {}, "Who to help next"), tabBar, panel),
        biFooter(d));
    },

    async "bi-trials"(view) {
      const state = biState("bi-trials", { cohort: "all", who: "all", reason: "" });
      view.append(head("Trial to Paid", "How many free trials become a paid plan, where the others stop, and whom to call today.",
        h("div", { class: "filters", style: "margin:0" },
          select("Users", state.who, [["all", "All users"], ["new", "New sign-ups"], ["old", "Older accounts"]], (value) => { state.who = value; render(); }),
          select("Trials", state.cohort, [["all", "All trials"], ["range", "Started in period"]], (value) => { state.cohort = value; render(); }),
          state.cohort === "range" ? rangePicker(render) : null)));
      const body = h("div", {}, loading());
      view.append(body);
      const d = await api(`/bi/trials?${rangeQuery()}&cohort=${encodeURIComponent(state.cohort)}&who=${encodeURIComponent(state.who)}`);
      const k = d.kpis;
      const share = (part, whole) => (whole ? pct(part / whole) : "—");
      const REASONS = {
        checkout: ["Opened payment, did not pay", "bad"],
        limit: ["Trial limit nearly used", "warn"],
        ending: ["Trial ends in 7 days, uses the app", "info"],
        ended: ["Trial over, had used it", ""],
      };
      const daysText = (r) => (r.daysLeft > 0 ? `${num(r.daysLeft)} day${r.daysLeft === 1 ? "" : "s"} left` : "over");
      const chips = h("div", { class: "chips", role: "group", "aria-label": "Why to call" });
      const list = h("div", {});
      const paint = () => {
        const rows = d.calls.rows.filter((r) => !state.reason || r.reasons.includes(state.reason));
        put(chips, [["", `Everyone (${num(d.calls.total)})`], ...Object.entries(REASONS).map(([key, [label]]) => [key, `${label} (${num(d.calls.byReason[key])})`])].map(([value, label]) =>
          h("button", { type: "button", class: "chip", "aria-pressed": state.reason === value ? "true" : "false", onclick: () => { state.reason = value; paint(); } }, label)));
        const copy = d.pii && rows.length ? h("button", { class: "btn small", type: "button", onclick: () => {
          const text = rows.map((r) => [r.businessName || "", r.phone || "", r.email || "", r.reasons.map((reason) => REASONS[reason][0]).join(", ")].join("\t")).join("\n");
          navigator.clipboard?.writeText(text).then(() => toast(`${num(rows.length)} rows copied`), () => toast("Could not copy"));
        } }, "Copy this list") : null;
        put(list,
          h("div", { class: "filters" }, h("span", { class: "note", style: "margin:0" }, `${num(d.calls.withPhone)} of ${num(d.calls.total)} have a phone number${d.calls.capped ? ` · the first ${num(d.calls.rows.length)} are listed` : ""}`), copy),
          table([
            { label: "Business", wrap: true, render: (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.businessName || "—"), h("div", { class: "note", style: "margin:0" }, r.email || r.uid.slice(0, 10))) },
            ...(d.pii ? [{ label: "Phone", mono: true, render: (r) => (r.phone ? h("a", { href: `tel:${r.phone.replace(/[^\d+]/g, "")}`, onclick: (e) => e.stopPropagation() }, r.phone) : "—") }] : []),
            { label: "Why call", wrap: true, render: (r) => h("div", {}, r.reasons.map((reason) => h("div", { style: "margin-bottom:3px" }, h("span", { class: `badge ${REASONS[reason][1]}` }, REASONS[reason][0]))),
              r.reasons.includes("checkout") ? h("div", { class: "note", style: "margin:0" }, `${r.checkoutPlan ? `${r.checkoutPlan} plan, ` : ""}${when(r.checkoutAt)}${r.checkoutTimes > 1 ? ` · ${num(r.checkoutTimes)} times` : ""}${r.checkoutError ? ` · ${r.checkoutError}` : ""}`) : null) },
            { label: "Used in the trial", wrap: true, render: (r) => h("div", {}, r.used.length ? r.used.map((item) => h("div", {}, `${num(item.used)} of ${num(item.limit)} ${item.what}`)) : "—", r.credits ? h("div", { class: "note", style: "margin:0" }, `${num(r.credits)} bought credits left`) : null) },
            { label: "Trial ends", render: (r) => h("div", {}, day(r.trialEndsAt), h("div", { class: "note", style: "margin:0" }, daysText(r))) },
            { label: "App opened", render: (r) => h("div", {}, `${num(r.openDays)} of last 7 days`, h("div", { class: "note", style: "margin:0" }, r.lastOpenAt ? `last ${day(r.lastOpenAt)}` : "")) },
          ], rows, { onRow: canDo("users") ? (r) => go(`users/${encodeURIComponent(r.uid)}`) : null, empty: "Nobody to call in this list today." }));
      };
      paint();
      put(body,
        h("div", { class: "grid kpis" },
          tile("Free trials started", num(k.trials), `${num(k.running)} running · ${num(k.over)} over without a plan`),
          tile("Became paid", num(k.paid), k.paidRate === null ? "" : `${pct(k.paidRate)} of the trials so far`),
          tile("Final rate", k.finishedRate === null ? "—" : pct(k.finishedRate), k.finished ? `${num(k.finishedPaid)} of ${num(k.finished)} trials whose month is over` : k.firstEndsAt ? `the first trial ends on ${day(k.firstEndsAt)}` : "no trials yet"),
          tile("Trial start → payment", k.medianDaysToPay === null ? "—" : k.medianDaysToPay < 1 ? "same day" : `${k.medianDaysToPay.toFixed(1)} days`, "median of those who paid"),
          k.paisePerTrial === undefined ? null : tile("Money for each trial", k.paisePerTrial === null ? "—" : inr(k.paisePerTrial), `${inr(k.paidPaise)} from all of them so far`)),
        h("div", { class: "card section" }, h("h2", {}, "Whom to call today"), h("p", { class: "note" }, "The most likely buyers first. Always about today, whatever is chosen at the top."), chips, list),
        h("div", { class: "grid two section" },
          h("div", { class: "card" }, h("h2", {}, "Where they stop"), funnelChart(d.funnel)),
          h("div", { class: "card" }, h("h2", {}, "Plan taken first"), d.firstPlans.length ? hbars(d.firstPlans.map((r) => ({ label: r.plan, value: r.count, sub: `${share(r.count, k.paid)} of those who paid` }))) : h("div", { class: "empty" }, "Nobody has paid yet."))),
        h("div", { class: "card section" }, h("h2", {}, "What the buyers did in their trial"), h("p", { class: "note" }, `Compare with all trials: ${k.paidRate === null ? "—" : pct(k.paidRate)} paid. Fewer than 10 users in a line says little.`), table([
          { label: "In the trial they…", wrap: true, key: "label" },
          { label: "Users", num: true, render: (r) => num(r.trials) },
          { label: "Paid", num: true, render: (r) => num(r.paid) },
          { label: "Became paid", num: true, render: (r) => h("span", { style: r.trials >= 10 ? "font-weight:650" : "" }, r.rate === null ? "—" : pct(r.rate)) },
        ], d.features)),
        h("div", { class: "card section" }, h("h2", {}, "Week by week"), h("p", { class: "note" }, "By the week the trial started. \"Paid in 7 days\" gives every week the same time, so it shows first whether a change in the app or the ads works."), table([
          { label: "Week from", render: (r) => day(r.week) },
          { label: "Trials", num: true, render: (r) => num(r.trials) },
          { label: "Made a document", num: true, render: (r) => `${num(r.documents)} (${share(r.documents, r.trials)})` },
          { label: "Opened payment", num: true, render: (r) => `${num(r.checkouts)} (${share(r.checkouts, r.trials)})` },
          { label: "Paid in 7 days", num: true, render: (r) => (r.early === null ? "too early" : `${num(r.early)} (${pct(r.earlyRate)})`) },
          { label: "Paid", num: true, render: (r) => `${num(r.paid)} (${pct(r.rate)})` },
          { label: "Result", render: (r) => (r.final ? h("span", { class: "badge good" }, "final") : h("span", { class: "badge" }, "so far")) },
        ], d.cohorts, { empty: "No trials." })),
        biFooter(d));
    },

    async "bi-repeat"(view) {
      const state = biState("bi-repeat", { scope: "range" });
      view.append(head("Repeat Customers", "Accounts that come back: e-way bills on two or more India days, or two or more real purchases.",
        h("div", { class: "filters", style: "margin:0" }, select("Scope", state.scope, [["range", "In period"], ["all", "All time"]], (value) => { state.scope = value; render(); }), rangePicker(render))));
      const body = h("div", {}, loading());
      view.append(body);
      const d = await api(`/bi/repeat-customers?${rangeQuery()}&scope=${encodeURIComponent(state.scope)}`);
      const c = d.counts;
      put(body,
        h("div", { class: "grid kpis" },
          tile("Repeat", num(c.repeat), `${pct(c.repeatShare)} of customers with activity`),
          tile("One-time", num(c.oneTime), "1 bill day, at most 1 purchase"),
          tile("Never", num(c.never), "no bill and no purchase"),
          tile("Repeat by bill days", num(c.repeatByEwbDays), `${num(c.repeatByPurchases)} by purchases`)),
        h("div", { class: "card section" }, h("h2", {}, `Customers by value (${num(d.customers.total)})`),
          d.customers.capped ? h("p", { class: "note", style: "margin-top:0" }, `Showing the top ${num(d.customers.rows.length)}.`) : null,
          table([
            { label: "Business", wrap: true, render: (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.businessName || "—"), h("div", { class: "note", style: "margin:0" }, r.email || r.uid)) },
            { label: "Segment", render: (r) => badge(r.segment === "repeat" ? "active" : "pending", r.segment === "repeat" ? "repeat" : "one-time") },
            { label: "EWB days", num: true, render: (r) => num(r.ewbDays) },
            { label: "EWBs", num: true, render: (r) => num(r.ewbCount) },
            { label: "Purchases", num: true, render: (r) => num(r.purchases) },
            { label: "Paid", num: true, render: (r) => (r.paidPaise === null ? "—" : inr(r.paidPaise)) },
            { label: "Last EWB", render: (r) => when(r.lastEwbAt) },
            { label: "Days since activity", num: true, render: (r) => num(r.daysSinceActivity) },
          ], d.customers.rows, { onRow: (r) => go(`users/${encodeURIComponent(r.uid)}`), empty: "No bills or purchases in this period." })),
        biFooter(d));
    },

    async "bi-revenue"(view) {
      view.append(head("Revenue Intelligence", "Real money in: plans paid in Google Play, and older credit purchases (Razorpay, UPI). Test purchases are never counted.", rangePicker(render)));
      const body = h("div", {}, loading());
      view.append(body);
      const d = await api(`/bi/revenue?${rangeQuery()}`);
      const k = d.kpis;
      const providerName = { razorpay: "Razorpay", upi: "UPI (approved)", play: "Google Play" };
      put(body,
        d.pendingUpi.count ? h("div", { class: "notice warn" }, `${num(d.pendingUpi.count)} UPI claim${d.pendingUpi.count === 1 ? "" : "s"} (${inr(d.pendingUpi.paise)}) waiting for approval, oldest ${num(d.pendingUpi.oldestAgeHours)} h. Not counted as revenue. `, canDo("payments") ? h("button", { class: "btn small", onclick: () => go("upi") }, "Review") : null) : null,
        h("div", { class: "grid kpis" },
          deltaTile("Revenue", inr(k.revenue.value), k.revenue, `${inr(k.planRevenue.value)} from plans (${num(k.planRevenue.count)})`, inr),
          deltaTile("Payments", num(k.paidCount.value), k.paidCount),
          deltaTile("Paying customers", num(k.payingCustomers.value), k.payingCustomers),
          deltaTile("ARPPU", inr(k.arppu.value), k.arppu, "revenue per paying customer", inr),
          tile("MRR (autopay)", inr(d.mrr.paise), `${num(d.mrr.autopay)} of ${num(d.mrr.active)} paid plans renew by themselves`),
          tile("Renewals due in 30 days", inr(d.due30.paise), `${num(d.due30.count)} plans on autopay`),
          tile("Last 30 days", inr(d.trailing30Paise), "all payments"),
          tile("Old credits in wallets", num(d.liability.credits), `≈ ${inr(d.liability.paise)}`)),
        h("div", { class: "grid two section" },
          dayChart("Revenue per day", d.series.total, inr),
          h("div", { class: "card" }, h("h2", {}, "By provider"), table([
            { label: "Provider", render: (r) => providerName[r.provider] || r.provider },
            { label: "Revenue", num: true, render: (r) => inr(r.paise) },
            { label: "Payments", num: true, render: (r) => num(r.count) },
            { label: "Note", wrap: true, render: (r) => (r.provider === "play" ? `as Google charged, before its fee${r.listPriceCount ? `; ${num(r.listPriceCount)} at our list price` : ""}` : "gross, incl. GST; credits only") },
          ], d.byProvider))),
        h("div", { class: "grid two section" },
          h("div", { class: "card" }, h("h2", {}, "First vs repeat purchases"), h("div", { class: "grid kpis" },
            tile("First purchase", inr(d.firstPurchase.paise), `${num(d.firstPurchase.count)} payment${d.firstPurchase.count === 1 ? "" : "s"}`), tile("Repeat purchase", inr(d.repeatPurchase.paise), `${num(d.repeatPurchase.count)} payment${d.repeatPurchase.count === 1 ? "" : "s"}`))),
          h("div", { class: "card" }, h("h2", {}, "What was sold"), table([{ label: "Plan or credits", key: "label" }, { label: "Bought", num: true, render: (r) => num(r.count) }, { label: "Revenue", num: true, render: (r) => inr(r.paise) }], d.soldMix, { empty: "No purchases in this period." }))),
        h("div", { class: "grid kpis section" },
          tile("Razorpay links created", num(d.razorpayLinks.created), `${num(d.razorpayLinks.paid)} paid · ${num(d.razorpayLinks.open)} open`),
          tile("Links expired / cancelled", num(d.razorpayLinks.expired + d.razorpayLinks.cancelled)),
          tile("Sandbox (excluded)", inr(d.sandboxExcluded.paise), `${num(d.sandboxExcluded.count)} test purchases`),
          tile("Refunds", "Not tracked", "no refund flow yet")),
        biFooter(d));
    },

    async logins(view) {
      view.append(head("E-way bill login checks", "Every e-way bill API login check, newest first. The portal answers every wrong login with code 108 and never names the field; \"What was wrong\" is worked out once the same GSTIN logs in successfully."));
      const body = h("div", {}, loading());
      view.append(body);
      const d = await api("/login-checks?days=30");
      put(body, h("div", { class: "card" }, table(loginColumns(true), d.rows, { onRow: (r) => go(`users/${encodeURIComponent(r.uid)}`), empty: "No login checks in the last 30 days." })));
    },
    async overview(view) {
      view.append(head("Overview", "Live totals from accounts, subscriptions, e-way bills and API logs.", rangePicker(render)));
      const body = h("div", {}, loading());
      view.append(body);
      const upiNotice = h("div", {});
      if (canDo("payments")) {
        api("/upi-claims").then((d) => {
          const waiting = (d.claims || []).filter((c) => c.status === "pending").length;
          if (waiting) put(upiNotice, h("div", { class: "notice warn" }, `${num(waiting)} UPI payment${waiting === 1 ? "" : "s"} waiting for approval. `, h("button", { class: "btn small", onclick: () => go("upi") }, "Review")));
        }).catch(() => {});
      }
      const o = await api(`/overview?${rangeQuery()}`);
      put(body,
        upiNotice,
        notesFor(o),
        h("h3", {}, "Users"),
        h("div", { class: "grid kpis" }, tile("Registered users", num(o.users.total), `${num(o.users.newInRange)} new in period`), tile("Verified email", num(o.users.verified), `${num(o.users.unverified)} unverified`),
          tile("New today", num(o.users.newToday), `${num(o.users.new7d)} in 7 days · ${num(o.users.new30d)} in 30`), tile("Signed in during period", num(o.users.signedInInRange), "by last sign-in"),
          tile("Suspended", num(o.users.suspended)), tile("Never made a bill", num(o.users.neverGenerated))),
        o.clients ? [h("h3", { class: "section" }, "Mobile app vs website"), h("div", { class: "grid kpis" },
          tile("📱 Mobile app only", num(o.clients.accounts.mobileOnly), "accounts (incl. those from before the website)"),
          tile("🖥 Website only", num(o.clients.accounts.webOnly), "accounts"),
          tile("📱🖥 Both", num(o.clients.accounts.both), "accounts using app and website"),
          tile("Sign-ups in period", `${num(o.clients.signups.android + o.clients.signups.legacy)} / ${num(o.clients.signups.web)}`, `mobile / website${o.clients.signups.legacy ? ` · ${num(o.clients.signups.legacy)} mobile before website launch` : ""}${o.clients.signups.capped ? " · first 5,000" : ""}`),
          tile("Active on mobile in period", num(o.clients.active.mobile), `${num(o.clients.active.mobileOnly)} mobile only`),
          tile("Active on website in period", num(o.clients.active.web), `${num(o.clients.active.webOnly)} website only · ${num(o.clients.active.both)} both${o.clients.active.capped ? " · latest 50,000 opens" : ""}`))] : null,
        o.invoices ? [h("h3", { class: "section" }, "Invoices made in the app"), h("div", { class: "grid kpis" },
          tile("Users making invoices", num(o.invoices.usersMaking), `of ${num(o.users.total)} users`),
          tile("Made invoices in last 30 days", num(o.invoices.usersLast30), "different accounts"),
          tile("Never made an invoice", num(o.invoices.usersNever), "set up, but no invoice yet"),
          tile("Sales invoices", num(o.invoices.total), `${num(o.invoices.last30)} in last 30 days (incl. purchases)`),
          tile("Purchase bills", num(o.invoices.purchases), `${num(o.invoices.drafts)} drafts not counted`))] : null,
        h("h3", { class: "section" }, "E-way bills"),
        h("div", { class: "grid kpis" }, tile("Generated in period", num(o.ewbs.generated), `${num(o.ewbs.allTime)} all time`), tile("Generated today", num(o.ewbs.today)),
          tile("Still active", num(o.ewbs.active), `${num(o.ewbs.partBPending)} Part-B pending`), tile("Cancelled", num(o.ewbs.cancelled), `${num(o.ewbs.expired)} expired`),
          tile("Generation success rate", pct(o.ewbs.successRate), `${num(o.ewbs.failedAttempts)} failed of ${num(o.ewbs.attempts)} attempts`)),
        o.api ? [h("h3", { class: "section" }, "Provider API"), h("div", { class: "grid kpis" }, tile("API requests", num(o.api.total), `${num(o.api.testMode)} in test mode`), tile("Failed", num(o.api.failed), `error rate ${pct(o.api.errorRate)}`),
          tile("Timeouts", num(o.api.timeouts), `${num(o.api.rateLimited)} rate-limited`), tile("Avg response", ms(o.api.avgMs), `p95 ${ms(o.api.p95Ms)}`), quotaTile(o.quota))] : null,
        o.plans ? [h("h3", { class: "section" }, "Subscriptions, now"),
          o.plans.notCounted ? h("div", { class: "notice warn" }, `${num(o.plans.notCounted)} accounts are not counted here yet. Open Settings & health and press Rebuild counters once.`) : null,
          h("div", { class: "grid kpis" },
            tile("Paid plans", num(o.plans.active), `${num(o.plans.autopay)} on autopay`),
            tile("Free trials", num(o.plans.trial), `${num(o.plans.trialOver)} trials over without a plan`),
            tile("Renewing in 7 days", num(o.plans.renewingSoon), "Google Play charges by itself"),
            tile("Ending in 7 days", num(o.plans.endingSoon), "do not renew by themselves"),
            tile("Plans over", num(o.plans.over), "had a paid plan"),
            tile("Payment problem", num(o.plans.problem), "Google Play could not charge"),
            tile("No plan yet", num(o.plans.none), "not opened in an app with plans")),
          canDo("payments") ? h("p", { class: "note" }, h("a", { href: "#/subscriptions" }, "See who is on which plan")) : null] : null,
        o.payments ? [h("h3", { class: "section" }, "Payments"), h("div", { class: "grid kpis" }, tile("Collected in period", inr(o.payments.grossPaise), `${num(o.payments.paidCount)} payment${o.payments.paidCount === 1 ? "" : "s"}`),
          tile("Today", inr(o.payments.todayPaise), `${num(o.payments.todayCount)} payment${o.payments.todayCount === 1 ? "" : "s"}`), o.credits ? tile("Old credits in wallets", num(o.credits.outstanding), `${num(o.credits.consumed)} used in period`) : null, tile("Refunds", "Not tracked", "refunds in Google Play are not shown here"))] : null,
        h("div", { class: "grid three section" }, dayChart("E-way bills per day", o.ewbs.series), o.api ? dayChart("API requests per day", o.api.series) : null, o.payments ? dayChart("Collected per day", o.payments.series, inr) : null),
        h("div", { class: "grid two section" },
          h("div", { class: "card" }, h("h2", {}, "Latest e-way bills"), table([{ label: "Bill", key: "ewbNumber", mono: true }, { label: "User", render: (r) => r.userEmail ?? "—" }, { label: "Generated", render: (r) => when(r.generatedAt) }, { label: "Status", render: (r) => badge(r.status) }], o.recent.ewbs, { onRow: (r) => go(`ewbs/${r.uid}/${r.id}`), empty: "No e-way bills yet." })),
          o.payments ? h("div", { class: "card" }, h("h2", {}, "Latest payments"), table([{ label: "User", render: (r) => r.userEmail ?? "—" }, { label: "For", render: (r) => boughtText(r) }, { label: "Amount", num: true, render: (r) => inr(r.amountPaise) }, { label: "Paid", render: (r) => when(r.paidAt) }], o.recent.payments, { onRow: (r) => go(`payments/${r.uid}/${r.id}`), empty: "No payments yet." })) : null),
        o.recent.admin.length ? h("div", { class: "card section" }, h("h2", {}, "Recent admin activity"), auditTable(o.recent.admin)) : null,
      );
    },

    async daily(view, params) {
      view.append(head("Documents per day", "Sales invoices, e-way bills and e-invoices made each day (India time), and which accounts made them. Sales invoices: saved, not drafts or purchases. E-way bills: every bill generated, cancelled ones included. E-invoices: real IRNs only, cancelled ones included.", rangePicker(render)));
      const body = h("div", {}, loading());
      view.append(body);
      const d = await api(`/daily-documents?${rangeQuery()}`);
      const s = d.summary;
      const days = [...d.days].reverse();
      const busyDays = days.filter((r) => r.invoices || r.ewbs || r.einvoices);
      let picked = params[0] && busyDays.some((r) => r.day === params[0]) ? params[0] : "";
      const counts = (r) => `${num(r.invoices)} invoices · ${num(r.ewbs)} e-way bills · ${num(r.einvoices)} e-invoices`;
      const userBox = h("div", {});
      const dayName = (value) => day(`${value}T12:00:00+05:30`);
      const showUsers = () => {
        const rows = picked ? d.users.filter((r) => r.day === picked) : d.users;
        const note = picked ? counts(days.find((r) => r.day === picked) || { invoices: 0, ewbs: 0, einvoices: 0 }) : "One row per account per day, newest day first. Tap a row to open the account.";
        put(userBox, h("p", { class: "note" }, note), table([
          { label: "Date", render: (r) => dayName(r.day) },
          { label: "Name / email", wrap: true, render: (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.name || r.businessName || "—"), h("div", { class: "note", style: "margin:0" }, r.email || r.uid)) },
          { label: "Business", wrap: true, render: (r) => h("div", {}, r.businessName || "—", r.gstin ? h("div", { class: "note mono", style: "margin:0" }, r.gstin) : null) },
          { label: "Sales invoices", num: true, render: (r) => num(r.invoices) },
          { label: "E-way bills", num: true, render: (r) => num(r.ewbs) },
          { label: "E-invoices", num: true, render: (r) => num(r.einvoices) },
        ], rows, { onRow: (r) => go(`users/${r.uid}`), empty: picked ? "No documents on this day." : "No documents in this period." }));
      };
      const daySelect = h("select", { class: "input", "aria-label": "Show users for", onchange: (e) => { picked = e.target.value; showUsers(); } },
        h("option", { value: "" }, "All days"), busyDays.map((r) => h("option", { value: r.day, selected: r.day === picked }, `${dayName(r.day)} (${num(r.users)} users)`)));
      showUsers();
      put(body,
        h("div", { class: "note", style: "margin:-8px 0 12px" }, rangeText()),
        h("div", { class: "grid kpis" },
          tile("Sales invoices today", num(s.today.invoices), `${num(s.invoices)} in period`),
          tile("E-way bills today", num(s.today.ewbs), `${num(s.ewbs)} in period`),
          tile("E-invoices today", num(s.today.einvoices), `${num(s.einvoices)} in period`),
          tile("Users making documents today", num(s.today.users), `${num(s.users)} different accounts in period`)),
        h("div", { class: "grid three section" }, dayChart("Sales invoices per day", d.series.invoices), dayChart("E-way bills per day", d.series.ewbs), dayChart("E-invoices per day", d.series.einvoices)),
        h("div", { class: "card section" }, h("h2", {}, "Day by day"),
          h("p", { class: "note", style: "margin-top:0" }, "Tap a day to see who made the documents."),
          table([
            { label: "Date", render: (r) => dayName(r.day) },
            { label: "Sales invoices", num: true, render: (r) => num(r.invoices) },
            { label: "E-way bills", num: true, render: (r) => num(r.ewbs) },
            { label: "E-invoices", num: true, render: (r) => num(r.einvoices) },
            { label: "Users", num: true, render: (r) => num(r.users) },
          ], days, { onRow: (r) => { if (!r.users) return; picked = r.day; daySelect.value = r.day; showUsers(); userBox.scrollIntoView({ behavior: "smooth", block: "start" }); }, empty: "No days in this period." })),
        h("div", { class: "card section" },
          h("div", { style: "display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap" }, h("h2", { style: "margin:0" }, "Which user made them"), daySelect),
          userBox),
      );
    },

    async activity(view) {
      view.append(head("Active users", "Accounts that opened the app each day, and how many times the app was opened. An open is counted when the app starts, or comes back after 30 minutes away.", rangePicker(render)));
      const body = h("div", {}, loading());
      view.append(body);
      const a = await api(`/activity?${rangeQuery()}`);
      const s = a.summary;
      const days = [...a.days].reverse();
      put(body,
        a.capped ? h("div", { class: "notice warn" }, "Showing the latest 50,000 opens in this period; narrow the dates for exact totals.") : h("div", { class: "note", style: "margin:-8px 0 12px" }, rangeText()),
        h("div", { class: "grid kpis" },
          tile("Active today", num(s.activeToday), `${num(s.opensToday)} app opens today`),
          tile("Active in period", num(s.activeInRange), "different accounts"),
          tile("App opens in period", num(s.opensInRange)),
          tile("Avg daily active", num(s.avgDailyActive), "users per day"),
          tile("Opens per active user", num(s.avgOpensPerUserDay), "per day, on average"),
          tile("Busiest day", s.peakDay && s.peakDay.activeUsers ? `${num(s.peakDay.activeUsers)} users` : "—", s.peakDay && s.peakDay.activeUsers ? `${day(`${s.peakDay.day}T12:00:00+05:30`)} · ${num(s.peakDay.opens)} opens` : "")),
        h("div", { class: "grid two section" }, dayChart("Active users per day", a.activeSeries), dayChart("App opens per day", a.opensSeries)),
        h("div", { class: "grid two section" },
          h("div", { class: "card" }, h("h2", {}, "Day by day"), table([
            { label: "Date", render: (r) => day(`${r.day}T12:00:00+05:30`) },
            { label: "Active users", num: true, render: (r) => num(r.activeUsers) },
            { label: "App opens", num: true, render: (r) => num(r.opens) },
            { label: "Opens per user", num: true, render: (r) => (r.activeUsers ? (r.opens / r.activeUsers).toFixed(1) : "—") },
          ], days, { empty: "No app opens in this period." })),
          h("div", { class: "card" }, h("h2", {}, `Active users (${num(a.users.length)})`), table([
            { label: "Name / email", wrap: true, render: (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.name || r.businessName || "—"), h("div", { class: "note", style: "margin:0" }, r.email || r.uid)) },
            { label: "Business", wrap: true, render: (r) => r.businessName || "—" },
            { label: "Opens", num: true, render: (r) => num(r.opens) },
            { label: "Days active", num: true, render: (r) => num(r.activeDays) },
            { label: "Last opened", render: (r) => when(r.lastOpenAt) },
            { label: "App", render: (r) => [r.platform, r.appVersion].filter(Boolean).join(" ") || "—" },
          ], a.users, { onRow: (r) => go(`users/${r.uid}`), empty: "No one opened the app in this period." }))),
        h("div", { class: "card section" }, h("h2", {}, "Active users: plan and payments"),
          h("p", { class: "note", style: "margin-top:0" }, "Paid is all time."),
          table([
            { label: "Name / email", wrap: true, render: (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.name || r.businessName || "—"), h("div", { class: "note", style: "margin:0" }, r.email || r.uid)) },
            { label: "Paid", num: true, render: (r) => (r.paidPayments ? `${inr(r.paidPaise)} (${r.paidPayments})` : "Never paid") },
            { label: "Plan", render: (r) => h("span", { style: "white-space:nowrap" }, PLAN_NAMES[r.planId] || r.planId, " ", planStateBadge(r.planState)) },
            { label: "Plan end / renewal", render: (r) => planEndCell(r.planEndsAt, r.planState, r.planRenews) },
            { label: "Old credits left", num: true, render: (r) => num(r.balance) },
          ], a.users, { onRow: (r) => go(`users/${r.uid}`), empty: "No one opened the app in this period." })),
      );
    },

    async support(view, params) {
      if (params[0]) return supportThread(view, params[0]);
      const state = { status: "open", ...(pages.support.state || {}) };
      pages.support.state = state;
      view.append(head("Support", "Messages users send from the app's support chat. The assistant answers at once; reply here and the user gets a notification. To write to any user first, open them in Users & businesses → Send message (up to 10 messages per user per day)."));
      const body = h("div", {}, loading());
      view.append(body);
      let d;
      try { d = await api(`/support${state.status ? `?status=${state.status}` : ""}`); } catch (error) { return put(body, errorBox(error, render)); }
      const seg = h("div", { class: "seg", role: "group", "aria-label": "Status" });
      for (const [value, label] of [["open", `Waiting for reply (${d.counts.open})`], ["replied", `Replied (${d.counts.replied})`], ["closed", `Closed (${d.counts.closed})`], ["", `All (${d.counts.total})`]]) {
        seg.append(h("button", { type: "button", "aria-pressed": state.status === value ? "true" : "false", onclick: () => { state.status = value; render(); } }, label));
      }
      put(body, h("div", { class: "filters" }, seg),
        table([
          { label: "User", wrap: true, render: (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.name || r.businessName || "—"), h("div", { class: "note", style: "margin:0" }, r.email || r.uid)) },
          { label: "Business", wrap: true, render: (r) => h("div", {}, r.businessName || "—", r.gstin ? h("div", { class: "note mono", style: "margin:0" }, r.gstin) : null) },
          { label: "Topic", render: (r) => r.topicLabel },
          { label: "Last message", wrap: true, render: (r) => (r.lastMessage.length > 120 ? `${r.lastMessage.slice(0, 117)}…` : r.lastMessage) },
          { label: "Received", render: (r) => when(r.lastUserAt) },
          { label: "Status", render: (r) => badge(r.status === "open" ? "pending" : r.status === "replied" ? "active" : "cancelled", r.status === "open" ? "waiting" : r.status) },
        ], d.threads, { onRow: (r) => go(`support/${r.uid}`), empty: state.status === "open" ? "No one is waiting for a reply." : "No messages here." }));
    },

    async upi(view) {
      const state = { status: "pending", ...(pages.upi.state || {}) };
      pages.upi.state = state;
      view.append(head("UPI payments", "Users paid to your UPI ID and sent the UTR. Check your bank / Google Pay for a credit of this amount with this UTR, then approve. Approving adds the credits, e-mails the invoice and notifies the user."));
      const body = h("div", {}, loading());
      view.append(body);
      let d;
      try { d = await api("/upi-claims"); } catch (error) { return put(body, errorBox(error, render)); }
      const all = d.claims || [];
      const pending = all.filter((c) => c.status === "pending");
      const rows = state.status === "pending" ? pending : [...pending, ...all.filter((c) => c.status !== "pending")];
      const seg = h("div", { class: "seg", role: "group", "aria-label": "Status" });
      for (const [value, label] of [["pending", `Pending (${pending.length})`], ["", `All (${all.length})`]]) {
        seg.append(h("button", { type: "button", "aria-pressed": state.status === value ? "true" : "false", onclick: () => { state.status = value; render(); } }, label));
      }
      const canDecide = canDo("credits.adjust");
      const copy = (text) => (e) => {
        e.stopPropagation();
        navigator.clipboard?.writeText(text).then(() => toast("UTR copied"), () => toast("Could not copy"));
      };
      put(body, h("div", { class: "filters" }, seg),
        table([
          { label: "Time", render: (r) => when(r.createdAt) },
          { label: "Business", wrap: true, render: (r) => h("a", { href: `#/users/${encodeURIComponent(r.uid)}` }, r.businessName || r.uid.slice(0, 8)) },
          { label: "UTR", render: (r) => h("span", { style: "white-space:nowrap" }, h("span", { class: "mono" }, r.utr), " ", h("button", { class: "btn small", type: "button", title: "Copy UTR", onclick: copy(r.utr) }, "Copy")) },
          { label: "Credits", num: true, render: (r) => num(r.credits) },
          { label: "Amount (₹)", num: true, render: (r) => inr(r.amountPaise) },
          { label: "Status", render: (r) => badge(r.status) },
          { label: "Decided", wrap: true, render: (r) => (r.decidedAt ? h("div", {}, h("div", {}, r.decidedBy || "—"), h("div", { class: "note", style: "margin:0" }, when(r.decidedAt)), r.note ? h("div", { class: "note", style: "margin:0" }, r.note) : null) : "—") },
          { label: "Actions", render: (r) => (r.status === "pending" && canDecide ? h("span", { style: "white-space:nowrap" },
            h("button", { class: "btn small primary", type: "button", onclick: (e) => { e.stopPropagation(); approve(r); } }, "Approve"), " ",
            h("button", { class: "btn small danger", type: "button", onclick: (e) => { e.stopPropagation(); reject(r); } }, "Reject")) : "") },
        ], rows, { empty: state.status === "pending" ? "No UPI payments waiting for approval." : "No UPI payments yet." }));

      async function approve(r) {
        if (!(await confirmDialog({ title: `Approve ${num(r.credits)} credits?`, body: `Only approve if ${inr(r.amountPaise)} with UTR ${r.utr} is in your account. ${r.businessName || r.uid} gets ${num(r.credits)} credits, the invoice by e-mail and a notification.`, confirm: "Approve" }))) return;
        try {
          const result = await api(`/upi-claims/${encodeURIComponent(r.utr)}/approve`, { body: {} });
          toast(result.credited ? `Approved: ${num(r.credits)} credits added.` : "Approved.");
          render();
        } catch (error) { if (error.code !== "reauth_cancelled") toast(error.message); }
      }
      async function reject(r) {
        const values = await formDialog({ title: "Reject this UPI payment?", intro: `${inr(r.amountPaise)} · UTR ${r.utr}. The user sees the reason.`, danger: true, submit: "Reject", fields: [{ name: "reason", label: "Reason (shown to the user)", minlength: 5, placeholder: "e.g. No payment with this UTR found" }] });
        if (!values) return;
        const reason = values.reason.trim();
        if (reason.length < 5 || reason.length > 200) return toast("Give a reason of 5 to 200 characters.");
        try {
          await api(`/upi-claims/${encodeURIComponent(r.utr)}/reject`, { body: { reason } });
          toast("Rejected. The user has been told.");
          render();
        } catch (error) { if (error.code !== "reauth_cancelled") toast(error.message); }
      }
    },

    async users(view, params) {
      if (params[0]) return userDetail(view, params[0], params[1]);
      const state = { q: "", client: "", status: "", verified: "", paid: "", bills: "", invoices: "", plan: "", sort: "createdAt", page: 1, ...(pages.users.state || {}) };
      pages.users.state = state;
      view.append(head("Users & businesses", "Every registered account, with its business, plan, bills and payments.", canDo("export") ? h("button", { class: "btn", onclick: () => download(`/export/users?${filterQuery(state)}`, "users.csv") }, "Export CSV") : null));
      const list = h("div", {}, loading());
      const reload = () => { state.page = 1; state.cursors = [""]; load(); };
      // Which app the account uses: chips (stay visible on phones, unlike .seg).
      const chips = h("div", { class: "chips", role: "group", "aria-label": "App used" });
      const paintChips = () => put(chips, ...[["", "All"], ["mobile", "📱 Mobile"], ["web", "🖥 Website"], ["both", "Both"]].map(([value, label]) =>
        h("button", { type: "button", class: "chip", "aria-pressed": state.client === value ? "true" : "false", onclick: () => { state.client = value; paintChips(); reload(); } }, label)));
      paintChips();
      view.append(chips);
      view.append(h("div", { class: "filters" },
        h("input", { class: "input", type: "search", placeholder: "Search name, email, user ID, business, GSTIN, bill no., payment ID", value: state.q, "aria-label": "Search users", onchange: (e) => { state.q = e.target.value; reload(); } }),
        select("Status", state.status, [["", "Any status"], ["active", "Active"], ["suspended", "Suspended"]], (v) => { state.status = v; reload(); }),
        select("Email", state.verified, [["", "Any email"], ["yes", "Verified"], ["no", "Unverified"]], (v) => { state.verified = v; reload(); }),
        select("Plan", state.plan, [["", "Any plan"], ["paid", "Paid plan now"], ["on_trial", "Free trial now"], ["over", "Plan or trial over"], ["none", "No plan yet"], ...["basic", "basic_plus", "standard", "pro", "enterprise"].map((id) => [id, PLAN_NAMES[id]])], (v) => { state.plan = v; reload(); }),
        select("Paid", state.paid, [["", "Paid or free"], ["yes", "Has paid"], ["no", "Never paid"]], (v) => { state.paid = v; reload(); }),
        select("Bills", state.bills, [["", "Any usage"], ["yes", "Made bills"], ["no", "No bills"]], (v) => { state.bills = v; reload(); }),
        select("Invoices", state.invoices, [["", "Any invoices"], ["yes", "Made invoices"], ["recent", "Invoices in last 30 days"], ["no", "No invoices"]], (v) => { state.invoices = v; reload(); }),
        select("Sort", state.sort, [["createdAt", "Newest"], ["lastSignInAt", "Last sign-in"], ["invoiceCount", "Most invoices"], ["lastInvoiceAt", "Latest invoice"], ["ewbTotal", "Most bills"], ["paidPaise", "Most paid"]], (v) => { state.sort = v; reload(); })), list);
      function cursorPager(result) {
        state.cursors = state.cursors || [""];
        if (result.next) state.cursors[state.page] = result.next;
        const from = (state.page - 1) * 50 + 1;
        return h("div", { class: "pager" }, `${num(result.total)} result${result.total === 1 ? "" : "s"} · showing ${result.items.length ? `${num(from)}–${num(from + result.items.length - 1)}` : "none"}`,
          h("div", { class: "filters", style: "margin:0" },
            h("button", { class: "btn small", disabled: state.page <= 1, onclick: () => { state.page -= 1; load(); } }, "Previous"),
            h("button", { class: "btn small", disabled: !result.next, onclick: () => { state.page += 1; load(); } }, "Next")));
      }
      async function load() {
        put(list, loading());
        try {
          const cursor = (state.cursors || [])[state.page - 1] || "";
          const result = await api(`/users?${filterQuery(state)}&page=${state.page}${cursor ? `&after=${encodeURIComponent(cursor)}` : ""}`);
          put(list, table([
            { label: "Name / email", wrap: true, render: (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.name || "—"), h("div", { class: "note", style: "margin:0" }, r.email || r.uid)) },
            { label: "Status", render: (r) => h("div", { class: "filters", style: "margin:0;gap:4px" }, badge(r.suspended || r.disabled ? "suspended" : "active", r.suspended || r.disabled ? "suspended" : "active"), badge(r.emailVerified ? "verified" : "unverified")) },
            { label: "Uses", render: (r) => clientBadges(r) },
            { label: "Business", wrap: true, render: (r) => h("div", {}, r.businessName || "—", r.gstin ? h("div", { class: "note mono", style: "margin:0" }, r.gstin) : null) },
            { label: "Type / category", wrap: true, render: (r) => h("div", {}, r.businessType || "—", h("div", { class: "note", style: "margin:0" }, r.businessCategory || "—")) },
            { label: "Registered", render: (r) => day(r.createdAt) },
            { label: "Last sign-in", render: (r) => when(r.lastSignInAt) },
            { label: "Invoices", num: true, render: (r) => h("div", { title: `${num(r.purchaseCount)} purchase bills · ${num(r.draftCount)} drafts` }, num(r.invoiceCount), r.invoicesLast30 ? h("div", { class: "note", style: "margin:0" }, `${num(r.invoicesLast30)} in 30 days`) : null) },
            { label: "Last invoice", render: (r) => day(r.lastInvoiceAt) },
            { label: "Bills", num: true, render: (r) => num(r.ewbTotal) },
            { label: "Plan", render: (r) => h("div", {}, h("span", { style: "white-space:nowrap" }, PLAN_NAMES[r.planId] || r.planId || "—", " ", planStateBadge(r.planState)), r.planPeriod ? h("div", { class: "note", style: "margin:0" }, PERIODS[r.planPeriod]) : null) },
            { label: "Plan start", render: (r) => day(r.planStartedAt) },
            { label: "Plan end / renewal", render: (r) => planEndCell(r.planEndsAt, r.planState, r.planRenews) },
            { label: "Autopay", render: (r) => autopayBadge(r.planSource, r.planRenews) },
            { label: "Paid", num: true, render: (r) => (r.paidPayments ? `${inr(r.paidPaise)} (${r.paidPayments})` : "—") },
          ], result.items, { onRow: (r) => go(`users/${r.uid}`), empty: "No users match these filters." }),
            result.paged === "cursor" ? cursorPager(result) : pager(result, (p) => { state.page = p; load(); }),
            h("div", { class: "note" }, result.paged === "cursor" ? "From the user index (50 per page). One filter at a time (the app chip wins); search finds an exact user ID, email or GSTIN." : `Data as of ${when(result.builtAt)} (refreshed every minute).`));
        } catch (error) { put(list, errorBox(error, load)); }
      }
      await load();
    },

    async ewbs(view, params) {
      if (params[0]) return ewbDetail(view, params[0], params[1]);
      const state = { q: "", status: "", page: 1, ...(pages.ewbs.state || {}) };
      pages.ewbs.state = state;
      view.append(head("E-way bills", "Every bill the provider confirmed, platform-wide. Read-only: bills are changed only from the app.", h("div", { class: "filters", style: "margin:0" }, rangePicker(render), canDo("export") ? h("button", { class: "btn", onclick: () => download(`/export/ewbs?${rangeQuery()}`, "ewbs.csv") }, "Export CSV") : null)));
      const list = h("div", {}, loading());
      view.append(h("div", { class: "filters" },
        h("input", { class: "input", type: "search", placeholder: "Search bill no., invoice no., buyer, GSTIN, user email", value: state.q, "aria-label": "Search bills", onchange: (e) => { state.q = e.target.value; state.page = 1; load(); } }),
        select("Status", state.status, [["", "Any status"], ["active", "Active"], ["part_b_pending", "Part-B pending"], ["expired", "Expired"], ["cancelled", "Cancelled"]], (v) => { state.status = v; state.page = 1; load(); })), list);
      async function load() {
        put(list, loading());
        try {
          const result = await api(`/ewbs?${rangeQuery()}&${filterQuery(state)}&page=${state.page}`);
          put(list, table([
            { label: "E-way bill", mono: true, key: "ewbNumber" },
            { label: "User", wrap: true, render: (r) => h("div", {}, r.userEmail || "—", r.businessName ? h("div", { class: "note", style: "margin:0" }, r.businessName) : null) },
            { label: "Invoice", render: (r) => `${r.invoiceNumber} · ${day(r.invoiceDate)}` },
            { label: "Generated", render: (r) => when(r.generatedAt) },
            { label: "Value", num: true, render: (r) => inr(r.totalPaise) },
            { label: "Credits used", num: true, render: (r) => (r.creditsCharged ? num(r.creditsCharged) : "—") },
            { label: "Provider", key: "provider" },
            { label: "Status", render: (r) => badge(r.status) },
          ], result.items, { onRow: (r) => go(`ewbs/${r.uid}/${r.id}`), empty: "No e-way bills in this period." }), pager(result, (p) => { state.page = p; load(); }));
        } catch (error) { put(list, errorBox(error, load)); }
      }
      await load();
    },

    async api(view) {
      const state = { operation: "", outcome: "", page: 1, ...(pages.api.state || {}) };
      pages.api.state = state;
      view.append(head("API usage & quota", "Every outbound provider request is logged (each retry separately). Bills generated ≠ API requests.", h("div", { class: "filters", style: "margin:0" }, rangePicker(render), canDo("export") ? h("button", { class: "btn", onclick: () => download(`/export/api-calls?${rangeQuery()}`, "api-calls.csv") }, "Export CSV") : null)));
      const body = h("div", {}, loading());
      view.append(body);
      async function load() {
        put(body, loading());
        try {
          const data = await api(`/api-usage?${rangeQuery()}&${filterQuery(state)}&page=${state.page}`);
          const s = data.summary;
          put(body, 
            data.capped ? h("div", { class: "notice warn" }, "Showing the latest 20,000 calls in this period; narrow the dates for exact totals.") : null,
            h("div", { class: "grid kpis" }, tile("Requests", num(s.total), `${num(s.testMode)} in test mode`), tile("Succeeded", num(s.ok)), tile("Failed", num(s.failed), `error rate ${pct(s.errorRate)}`), tile("Timeouts / network", num(s.timeouts + s.network)),
              tile("Rate-limited", num(s.rateLimited)), tile("Auth failures", num(s.authFailures)), tile("Provider down", num(s.providerDown)), tile("Response time", ms(s.avgMs), `p50 ${ms(s.p50Ms)} · p95 ${ms(s.p95Ms)}`),
              tile("Busiest hour", data.peakHour ? `${num(data.peakHour[1])} requests` : "—", data.peakHour ? `${day(`${data.peakHour[0].slice(0, 10)}T12:00:00+05:30`)}, ${data.peakHour[0].slice(11)}:00 IST` : ""), quotaTile(data.quota)),
            h("div", { class: "grid two section" },
              h("div", { class: "card" }, h("h2", {}, "By operation"), table([{ label: "Operation", key: "name", mono: true }, { label: "Requests", num: true, render: (r) => num(r.total) }, { label: "Failed", num: true, render: (r) => num(r.failed) }, { label: "Avg time", num: true, render: (r) => ms(r.avgMs) }], s.byOperation)),
              h("div", { class: "card" }, h("h2", {}, "By provider"), table([{ label: "Provider", key: "name" }, { label: "Requests", num: true, render: (r) => num(r.total) }, { label: "Failed", num: true, render: (r) => num(r.failed) }, { label: "Avg time", num: true, render: (r) => ms(r.avgMs) }], s.byProvider))),
            h("div", { class: "filters section" },
              select("Operation", state.operation, [["", "All operations"], ...["ewb_generate", "ewb_cancel", "ewb_part_b", "ewb_extend", "ewb_consolidate", "einv_generate", "einv_cancel", "gstin_lookup", "credentials_test", "einv_credentials_test", "distance"].map((op) => [op, op])], (v) => { state.operation = v; state.page = 1; load(); }),
              select("Outcome", state.outcome, [["", "All outcomes"], ["ok", "Succeeded"], ["failed", "Failed (any)"], ["rejected", "Rejected"], ["timeout", "Timeout"], ["rate_limited", "Rate-limited"], ["auth", "Auth failure"], ["provider_down", "Provider down"]], (v) => { state.outcome = v; state.page = 1; load(); })),
            table([
              { label: "Time", render: (r) => when(r.at) }, { label: "Provider", key: "provider" }, { label: "Operation", mono: true, key: "operation" }, { label: "Outcome", render: (r) => badge(r.outcome) },
              { label: "HTTP", num: true, render: (r) => r.httpStatus || "—" }, { label: "Code", mono: true, render: (r) => r.errorCode || "" }, { label: "Time taken", num: true, render: (r) => ms(r.durationMs) },
              { label: "Try", num: true, key: "attempt" }, { label: "Test", render: (r) => (r.testMode ? "yes" : "") }, { label: "User", mono: true, render: (r) => (r.workspaceId ? h("a", { href: `#/users/${encodeURIComponent(r.workspaceId)}` }, r.workspaceId.slice(0, 10)) : "—") }, { label: "Bill", mono: true, render: (r) => r.ewbNumber || "" },
            ], data.calls.items, { empty: "No provider calls in this period." }), pager(data.calls, (p) => { state.page = p; load(); }));
        } catch (error) { put(body, errorBox(error, load)); }
      }
      await load();
    },

    async subscriptions(view) {
      const state = { q: "", plan: "", view: "", page: 1, ...(pages.subscriptions.state || {}) };
      pages.subscriptions.state = state;
      view.append(head("Subscriptions", "Who is on which plan, from when to when, and what renews by itself. Google Play takes the payments; the server asks Google every hour about plans whose last day has come.",
        canDo("export") ? h("button", { class: "btn", onclick: () => download(`/export/subscriptions?${filterQuery(state)}`, "subscriptions.csv") }, "Export CSV") : null));
      const top = h("div", {}, loading());
      const chips = h("div", { class: "chips section", role: "group", "aria-label": "Show" });
      const list = h("div", {});
      const reload = () => { state.page = 1; load(); };
      const VIEWS = [["", "All"], ["paid", "Paid plans on"], ["trial", "Free trial"], ["renewing", "Renewing in 7 days"], ["ending", "Ending in 7 days"], ["trial_ending", "Trial ending in 7 days"], ["autopay_off", "Autopay off"], ["problem", "Payment problem"], ["given", "Given by an admin"], ["over", "Plan over"], ["trial_over", "Trial over, no plan"]];
      view.append(top, chips, h("div", { class: "filters" },
        h("input", { class: "input", type: "search", placeholder: "Search name, email, business, GSTIN, user ID", value: state.q, "aria-label": "Search subscriptions", onchange: (e) => { state.q = e.target.value; reload(); } }),
        select("Plan", state.plan, [["", "Any plan"], ...["trial", "basic", "basic_plus", "standard", "pro", "enterprise"].map((id) => [id, PLAN_NAMES[id]])], (v) => { state.plan = v; reload(); })), list);
      const usedText = (used, limit) => (limit === 0 ? "—" : `${num(used)} of ${limit === null ? "no limit" : num(limit)}`);
      async function load() {
        put(list, loading());
        try {
          const d = await api(`/subscriptions?${filterQuery(state)}&page=${state.page}`);
          const s = d.summary;
          put(top,
            d.sold ? null : h("div", { class: "notice warn" }, "Google Play payments are off on this server: plans cannot be bought."),
            h("div", { class: "grid kpis" },
              tile("Paid plans on now", num(s.views.paid), `${num(s.autopay)} on autopay · ${num(s.views.autopay_off)} with autopay off`),
              tile("Income a month (autopay)", inr(s.monthlyPaise), "at our list prices, before Google's fee"),
              tile("Renewals due in 30 days", inr(s.due30.paise), `${num(s.due30.count)} plan${s.due30.count === 1 ? "" : "s"} on autopay`),
              tile("Free trials on now", num(s.views.trial), `${num(s.views.trial_ending)} end in 7 days`),
              tile("Trial over, no plan", num(s.views.trial_over)),
              tile("Paid plan over", num(s.views.over)),
              tile("Payment problem", num(s.views.problem), "Google Play could not charge"),
              tile("No plan yet", num(s.none), "not opened in an app with plans; they use credits")),
            h("div", { class: "card section" }, h("h2", {}, "Accounts on each plan now"), table([
              { label: "Plan", render: (r) => h("span", { style: "font-weight:600" }, r.name) },
              { label: "Accounts", num: true, render: (r) => num(r.accounts) },
              ...Object.entries(PERIODS).map(([id, label]) => ({ label, num: true, render: (r) => h("div", {}, num(r.periods[id]), h("div", { class: "note", style: "margin:0" }, inr(r.prices[id]))) })),
              { label: "Autopay on", num: true, render: (r) => num(r.autopay) },
              { label: "Income a month", num: true, render: (r) => inr(r.monthlyPaise) },
            ], s.byPlan)));
          put(chips, VIEWS.map(([value, label]) => h("button", { type: "button", class: "chip", "aria-pressed": state.view === value ? "true" : "false", onclick: () => { state.view = value; reload(); } }, value ? `${label} (${num(s.views[value])})` : label)));
          put(list, table([
            { label: "Name / email", wrap: true, render: (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.name || r.businessName || "—"), h("div", { class: "note", style: "margin:0" }, r.email || r.uid)) },
            { label: "Business", wrap: true, render: (r) => h("div", {}, r.businessName || "—", r.gstin ? h("div", { class: "note mono", style: "margin:0" }, r.gstin) : null) },
            { label: "Plan", render: (r) => h("div", {}, h("span", { style: "white-space:nowrap" }, r.planName, " ", planStateBadge(r.state)), h("div", { class: "note", style: "margin:0" }, [r.period ? PERIODS[r.period] : "", r.source ? PLAN_SOURCES[r.source] : "", r.test ? "test, no money" : ""].filter(Boolean).join(" · "))) },
            { label: "Start date", render: (r) => day(r.startedAt) },
            { label: "End / renewal date", render: (r) => planEndCell(r.endsAt, r.state, r.renews) },
            { label: "Days left", num: true, render: (r) => (r.state === "ended" ? `over ${num(Math.max(0, -r.daysLeft))} days` : num(Math.max(0, r.daysLeft))) },
            { label: "Autopay", render: (r) => h("div", {}, autopayBadge(r.source, r.renews), r.renews && r.renewalPaise ? h("div", { class: "note", style: "margin:0" }, `next ${inr(r.renewalPaise)}`) : null, r.paymentProblem ? h("div", {}, h("span", { class: "badge bad" }, "payment problem")) : null) },
            { label: "Last payment", num: true, render: (r) => (r.lastPaidAt ? h("div", {}, inr(r.lastPaidPaise), h("div", { class: "note", style: "margin:0" }, `${day(r.lastPaidAt)}${r.lastPaidIsListPrice ? " · list price" : ""}`)) : "—") },
            { label: "Paid for plans", num: true, render: (r) => (r.planPayments ? `${inr(r.planPaidPaise)} (${num(r.planPayments)})` : "—") },
            { label: "E-way bills used", num: true, render: (r) => usedText(r.used.ewb, r.used.ewbLimit) },
            { label: "E-invoices used", num: true, render: (r) => usedText(r.used.einvoice, r.used.einvoiceLimit) },
          ], d.items, { onRow: canDo("users") ? (r) => go(`users/${encodeURIComponent(r.uid)}`) : null, empty: "No accounts in this list." }),
            pager(d, (p) => { state.page = p; load(); }),
            h("div", { class: "note" }, `Data as of ${when(d.builtAt)} (refreshed every minute). Used: this calendar month, or the whole free trial. Autopay is what Google said when it was last asked: when the app is opened (at most once a day) and when the plan's last day comes.`));
        } catch (error) { put(top); put(list, errorBox(error, load)); }
      }
      await load();
    },

    async payments(view, params) {
      if (params[0]) return paymentDetail(view, params[0], params[1]);
      const state = { q: "", status: "", provider: "real", kind: "", page: 1, ...(pages.payments.state || {}) };
      pages.payments.state = state;
      view.append(head("Payments", "Every payment: plans paid in Google Play, each renewal on its own, and older credit purchases. The amount is what the customer paid; gateway fees are not recorded.", h("div", { class: "filters", style: "margin:0" }, rangePicker(render), canDo("export") ? h("button", { class: "btn", onclick: () => download(`/export/payments?${rangeQuery()}`, "payments.csv") }, "Export CSV") : null)));
      const list = h("div", {}, loading());
      view.append(h("div", { class: "filters" },
        h("input", { class: "input", type: "search", placeholder: "Search order ID, payment ID, customer", value: state.q, "aria-label": "Search payments", onchange: (e) => { state.q = e.target.value; state.page = 1; load(); } }),
        select("Status", state.status, [["", "Any status"], ["paid", "Paid"], ["created", "Pending"], ["expired", "Expired"], ["cancelled", "Cancelled"]], (v) => { state.status = v; state.page = 1; load(); }),
        select("For", state.kind, [["", "Plans and credits"], ["plan", "Plans"], ["credits", "Credits (old)"]], (v) => { state.kind = v; state.page = 1; load(); }),
        select("Gateway", state.provider, [["real", "All gateways"], ["play", "Google Play"], ["razorpay", "Razorpay"], ["upi", "UPI"], ["sandbox", "Test payments"]], (v) => { state.provider = v; state.page = 1; load(); })), list);
      async function load() {
        put(list, loading());
        try {
          const result = await api(`/payments?${rangeQuery()}&${filterQuery(state)}&page=${state.page}`);
          put(list, 
            h("div", { class: "grid kpis", style: "margin-bottom:12px" }, tile("Collected", inr(result.totals.grossPaise), `${num(result.totals.paidCount)} payment${result.totals.paidCount === 1 ? "" : "s"}`), tile("From plans", inr(result.totals.planPaise), `${num(result.totals.planCount)} payment${result.totals.planCount === 1 ? "" : "s"}`), tile("From old credits", inr(result.totals.grossPaise - result.totals.planPaise), `${num(result.totals.paidCount - result.totals.planCount)} payment${result.totals.paidCount - result.totals.planCount === 1 ? "" : "s"}`), tile("Pending", num(result.totals.pending)), tile("Expired / cancelled", num(result.totals.expiredOrCancelled))),
            table([
              { label: "Customer", wrap: true, render: (r) => h("div", {}, r.userName || "—", h("div", { class: "note", style: "margin:0" }, r.userEmail || r.uid)) },
              { label: "For", render: boughtCell }, { label: "Amount", num: true, render: amountCell },
              { label: "Paid", render: (r) => when(r.paidAt) }, { label: "Invoice", mono: true, render: (r) => r.invoiceNumber || "—" },
              { label: "Order / payment ID", mono: true, render: (r) => r.paymentId || r.id }, { label: "Status", render: (r) => badge(r.status) }, { label: "Gateway", render: (r) => ({ play: "Google Play", razorpay: "Razorpay", upi: "UPI", sandbox: "test" }[r.provider] || r.provider) },
            ], result.items, { onRow: (r) => go(`payments/${r.uid}/${r.id}`), empty: "No payments in this period." }), pager(result, (p) => { state.page = p; load(); }));
        } catch (error) { put(list, errorBox(error, load)); }
      }
      await load();

      // The app's log of each step buying credits: who opened checkout, went back, reached the payment page, came back unpaid or paid.
      const logState = { q: "", step: "", page: 1, ...(pages.payments.logState || {}) };
      pages.payments.logState = logState;
      const log = h("div", {}, loading());
      view.append(h("div", { class: "card section" },
        h("h2", {}, "Buying credits, step by step (old app versions)"),
        h("p", { class: "note", style: "margin-top:0" }, "Reported by app versions 1.3.11 and later that still sell credits. A step without a payment link is a checkout the user closed before paying."),
        h("div", { class: "filters" },
          h("input", { class: "input", type: "search", placeholder: "Search email, user ID, link ID", value: logState.q, "aria-label": "Search payment steps", onchange: (e) => { logState.q = e.target.value; logState.page = 1; loadLog(); } }),
          select("Step", logState.step, [["", "All steps"], ...Object.entries(STEP_LABELS).map(([value, [label]]) => [value, label])], (v) => { logState.step = v; logState.page = 1; loadLog(); })),
        log));
      async function loadLog() {
        put(log, loading());
        try {
          const data = await api(`/payment-log?${rangeQuery()}&${filterQuery(logState)}&page=${logState.page}`);
          const s = data.summary;
          put(log,
            data.capped ? h("div", { class: "notice warn" }, "Showing the latest 50,000 steps in this period; narrow the dates for exact totals.") : null,
            h("div", { class: "grid kpis", style: "margin-bottom:12px" },
              tile("Wallet opened", num(s.walletOpens)), tile("Checkout opened", num(s.checkouts), `${num(s.checkoutAccounts)} accounts`), tile("Went back at checkout", num(s.closedAtCheckout)),
              tile("Payment page opened", num(s.paymentPages)), tile("Came back without paying", num(s.cameBackUnpaid)), tile("Came back paid", num(s.cameBackPaid)), tile("Errors", num(s.errors))),
            table([
              { label: "Time", render: (r) => when(r.at) },
              { label: "User", wrap: true, render: (r) => h("div", {}, r.name || "—", h("div", { class: "note", style: "margin:0" }, r.email || r.uid)) },
              { label: "Step", render: (r) => stepBadge(r.step) },
              { label: "Credits", num: true, render: (r) => num(r.credits) },
              { label: "Link", mono: true, render: (r) => (r.purchaseId ? h("a", { href: `#/payments/${encodeURIComponent(r.uid)}/${encodeURIComponent(r.purchaseId)}` }, r.purchaseId) : "—") },
              { label: "Note", wrap: true, render: (r) => r.note || "" },
              { label: "App", render: (r) => r.appVersion || "—" },
            ], data.items, { onRow: (r) => go(`users/${r.uid}`), empty: "No payment steps in this period." }), pager(data, (p) => { logState.page = p; loadLog(); }));
        } catch (error) { put(log, errorBox(error, loadLog)); }
      }
      await loadLog();
    },

    async credits(view) {
      const state = { kind: "", page: 1, ...(pages.credits.state || {}) };
      pages.credits.state = state;
      view.append(head("Old credits", "Credits from before subscription plans. An account with a plan uses its bought credits (5 for each bill) only when the plan has no room or is over; accounts not opened in an app with plans still pay with credits. To add or remove credits, open the user.", h("div", { class: "filters", style: "margin:0" }, rangePicker(render), canDo("export") ? h("button", { class: "btn", onclick: () => download(`/export/ledger?${rangeQuery()}`, "credit-ledger.csv") }, "Export CSV") : null)));
      const list = h("div", {}, loading());
      view.append(h("div", { class: "filters" }, select("Type", state.kind, [["", "All types"], ["topup", "Bought"], ["grant", "Welcome"], ["adjust", "Admin adjustment"], ["generate", "Generate"], ["part_b", "Part-B"], ["cancel", "Cancel"], ["extend", "Extend"], ["consolidate", "Consolidate"]], (v) => { state.kind = v; state.page = 1; load(); })), list);
      async function load() {
        put(list, loading());
        try {
          const result = await api(`/ledger?${rangeQuery()}&${filterQuery(state)}&page=${state.page}`);
          put(list, 
            result.ledgerTrimmed ? h("div", { class: "notice warn" }, "Some wallets have more than 1,000 entries; their oldest entries are no longer stored.") : null,
            h("div", { class: "card", style: "margin-bottom:12px" }, h("h2", {}, "Prices"), h("dl", { class: "kv" },
              h("dt", {}, "1 credit"), h("dd", {}, inr(result.pricing.creditPricePaise)),
              h("dt", {}, "Packs offered"), h("dd", {}, result.pricing.packs.map((pack) => `${num(pack)} credits`).join(", ")),
              h("dt", {}, "Cost per action"), h("dd", {}, Object.entries(result.costs).map(([action, cost]) => `${action} ${cost}`).join(" · "))),
              h("div", { class: "note" }, "Prices and packs are server settings (CREDIT_PRICE_PAISE, CREDIT_PACKS_JSON, CREDIT_COSTS_JSON in functions/.env); change them there and deploy.")),
            table([
              { label: "Time", render: (r) => when(r.at) }, { label: "User", render: (r) => h("a", { href: `#/users/${encodeURIComponent(r.uid)}` }, r.userEmail || r.uid.slice(0, 10)) },
              { label: "Type", key: "kind" }, { label: "Credits", num: true, render: (r) => (r.credits > 0 ? `+${num(r.credits)}` : num(r.credits)) }, { label: "State", render: (r) => badge(r.status) },
              { label: "Bill / purchase", mono: true, render: (r) => r.ewbNumber || r.targetId || "" }, { label: "Note", wrap: true, render: (r) => [r.note, r.actor ? ` · by ${r.actor}` : ""].join("") },
            ], result.items, { empty: "No credit movements in this period." }), pager(result, (p) => { state.page = p; load(); }));
        } catch (error) { put(list, errorBox(error, load)); }
      }
      await load();
    },

    async reconciliation(view) {
      view.append(head("Reconciliation", "Cross-checks payments, credits and e-way bills per account. Nothing is changed automatically.", h("button", { class: "btn primary", onclick: () => render() }, "Run again")));
      const body = h("div", {}, loading());
      view.append(body);
      const result = await api("/reconciliation");
      const high = result.findings.filter((finding) => finding.severity === "high").length;
      put(body, 
        h("div", { class: `notice ${high ? "bad" : result.findings.length ? "warn" : ""}` }, high ? `${high} serious finding${high === 1 ? "" : "s"} need a look.` : result.findings.length ? "No serious findings; some items need attention." : "Everything reconciles: every paid plan is on its account, every paid credit purchase was credited once, every charge has a bill, and every balance matches its ledger."),
        result.ledgerTrimmed ? h("div", { class: "notice warn" }, "Some wallets have more than 1,000 ledger entries; balance and charge checks are skipped for them.") : null,
        h("div", { class: "grid kpis" }, Object.entries(result.checked).map(([key, value]) => tile({ accounts: "Accounts checked", purchases: "Purchases checked", ledgerEntries: "Credit entries checked", ewbs: "E-way bills checked", webhookEvents: "Webhook deliveries (90 days)" }[key] || key, num(value)))),
        h("div", { class: "section" }, table([
          { label: "Severity", render: (r) => badge(r.severity) }, { label: "Check", mono: true, key: "kind" }, { label: "Account", render: (r) => h("a", { href: `#/users/${encodeURIComponent(r.uid)}` }, r.userEmail || r.uid) },
          { label: "Record", mono: true, render: (r) => r.target || "" }, { label: "Detail", wrap: true, key: "detail" },
        ], result.findings, { empty: "No findings." })), h("div", { class: "note" }, `Checked at ${when(result.builtAt)}.`));
    },

    async reports(view) {
      view.append(head("Reports & export", "CSV files built from the live records for the selected period. Each export is recorded in the audit log.", rangePicker(render)));
      const reports = [
        ["users", "Users", "Every account with business, plan (start, end, autopay), bills and payments (all time; filters from the Users page apply there)."],
        ...(canDo("payments") ? [["subscriptions", "Subscriptions", "Every account with a plan or free trial: start and end date, days left, autopay, renewal amount and payments (now; the period does not matter)."]] : []),
        ...(canDo(["payments", "bi.revenue"]) ? [["analysis", "Analysis (daily profit)", "One row per day: API credits used and their cost, money received, and profit."]] : []),
        ["ewbs", "E-way bills", "Bills generated in the period, with value, status and credits charged."],
        ["einvoices", "E-invoices", "Every e-invoice made or tried in the period, with IRN, state and what the portal said (test ones are marked)."],
        ["catalogues", "Products & catalogues", "Every user with products, a catalogue link or orders, and how many (now; the period does not matter)."],
        ["orders", "Customer orders", "Orders received through catalogue links in the period, with customer and items."],
        ["payments", "Payments", "Plan payments and older credit purchases created or paid in the period, with the days each plan payment covers."],
        ["ledger", "Old credit ledger", "Every credit movement in the period: bought, granted, adjusted, consumed."],
        ["api-calls", "API calls", "Every provider request in the period with outcome and timing."],
        ...(canDo("audit") ? [["audit", "Admin audit log", "Every admin action in the period."]] : []),
      ];
      view.append(h("div", { class: "grid three" }, reports.map(([id, title, about]) => h("div", { class: "card" }, h("h2", {}, title), h("p", { class: "note", style: "margin-top:0" }, about),
        h("button", { class: "btn primary", onclick: async (e) => { e.target.disabled = true; try { await download(`/export/${id}?${rangeQuery()}`, `${id}.csv`); } catch (error) { toast(error.message); } finally { e.target.disabled = false; } } }, "Download CSV")))));
    },

    async audit(view) {
      const state = { action: "", page: 1, ...(pages.audit.state || {}) };
      pages.audit.state = state;
      view.append(head("Audit log", "Append-only record of admin sign-ins, views of customer accounts, changes and exports.", rangePicker(render)));
      const list = h("div", {}, loading());
      view.append(h("div", { class: "filters" }, select("Action", state.action, [["", "All actions"], ["admin.plan", "Plans given"], ["admin.credits", "Credit adjustments"], ["admin.user", "User views & suspensions"], ["admin.payment", "Payment re-checks"], ["admin.role", "Role changes"], ["admin.export", "Exports"], ["admin.session", "Sign-ins"], ["admin.access_denied", "Denied access"], ["admin.permission_denied", "Denied actions"]], (v) => { state.action = v; state.page = 1; load(); })), list);
      async function load() {
        put(list, loading());
        try {
          const result = await api(`/audit?${rangeQuery()}&${filterQuery(state)}&page=${state.page}`);
          put(list, auditTable(result.items), pager(result, (p) => { state.page = p; load(); }));
        } catch (error) { put(list, errorBox(error, load)); }
      }
      await load();
    },

    async settings(view) {
      view.append(head("Settings & health", "How the server is configured right now. Secrets are never shown; change settings in functions/.env and deploy."));
      const body = h("div", {}, loading());
      view.append(body);
      const [health, subs, metrics] = await Promise.all([api("/health"), api("/plans"), canDo("admins") ? api("/metrics/status").catch(() => ({ ready: false })) : Promise.resolve(null)]);
      const yes = (value, label = "Configured") => badge(value ? "ok" : "unknown", value ? label : "Not set");
      if (metrics) {
        const status = h("p", { class: "note", style: "margin:0" }, metrics.ready ? "On: the Overview and Users pages read the counters and the user index (a few hundred small documents, whatever the number of accounts)." : "Off: the panel still reads every account for each view. Build the counters once to switch.");
        const run = h("button", { class: `btn ${metrics.ready ? "" : "primary"}`, onclick: async () => {
          if (!(await confirmDialog({ title: "Build the counters now?", body: "Reads every account once, a page at a time (keep this tab open). Afterwards the Overview and Users pages stop reading every account.", confirm: "Build" }))) return;
          run.disabled = true;
          let next; let done = 0; let first = true;
          try {
            do {
              const result = await api("/metrics/rebuild", { body: { after: next, reset: first } });
              first = false; next = result.next; done += result.processed;
              status.textContent = `Working… ${num(done)} accounts done`;
            } while (next);
            status.textContent = `Done: ${num(done)} accounts. The Overview and Users pages now use the counters.`;
            toast("Counters built");
          } catch (error) { status.textContent = `Stopped: ${error.message}. Run it again to start over.`; run.disabled = false; }
        } }, metrics.ready ? "Rebuild counters" : "Build counters");
        // At the top of the page, so it is easy to find.
        body.before(h("div", { class: "card", style: "margin-bottom:16px" }, h("h2", {}, "Low-cost admin panel"), status, h("div", { class: "filters", style: "margin:10px 0 0" }, run)));
      }
      put(body, h("div", { class: "grid two" },
        h("div", { class: "card" }, h("h2", {}, "Services"), h("dl", { class: "kv" },
          h("dt", {}, "Environment"), h("dd", {}, health.environment), h("dt", {}, "Sign-in"), h("dd", {}, health.authMode), h("dt", {}, "Database"), h("dd", {}, `${health.store} · `, badge("ok", "reachable")),
          h("dt", {}, "E-way bill provider"), h("dd", {}, health.ewbProvider ? [health.ewbProvider.label, " ", health.ewbProvider.sandbox ? badge("warn", "test mode") : badge("ok", "live")] : [badge("bad", "not configured"), " ", health.ewbProviderSetting === "gstinapi" ? (health.gstinapi.configured ? "" : "GSTINAPI_KEY is empty") : `EWB_PROVIDER is ${health.ewbProviderSetting}. Set EWB_PROVIDER=gstinapi in functions/.env and deploy.`]),
          h("dt", {}, "GSTIN lookups"), h("dd", {}, yes(health.gstinapi.configured)), h("dt", {}, "Razorpay"), h("dd", {}, yes(health.razorpay.configured), " webhook secret ", yes(health.razorpay.webhookSecret, "set")),
          h("dt", {}, "Distance lookup"), h("dd", {}, yes(health.distanceLookup)), h("dt", {}, "Google Play plans"), h("dd", {}, yes(health.playBilling, "On")))),
        h("div", { class: "card" }, h("h2", {}, "Last activity"), h("dl", { class: "kv" },
          h("dt", {}, "Last API call"), h("dd", {}, health.lastApiCall ? [when(health.lastApiCall.at), " ", badge(health.lastApiCall.outcome), " ", health.lastApiCall.operation] : "none yet"),
          h("dt", {}, "Last bill generated"), h("dd", {}, health.lastSuccessfulGenerate ? when(health.lastSuccessfulGenerate.at) : "none in 30 days"),
          h("dt", {}, "Last payment event"), h("dd", {}, health.lastWebhook ? [when(health.lastWebhook.at), " ", health.lastWebhook.event] : "none yet"),
          h("dt", {}, "Provider credits"), h("dd", {}, health.quota ? `${num(health.quota.creditsRemaining)} (reported ${when(health.quota.reportedAt)})` : "not reported yet"),
          h("dt", {}, "Dashboard data"), h("dd", {}, `built ${when(health.snapshotBuiltAt)}, refreshed every minute`))),
        h("div", { class: "card" }, h("h2", {}, "Old credits"), h("dl", { class: "kv" }, h("dt", {}, "1 credit"), h("dd", {}, inr(health.pricing.creditPricePaise)), h("dt", {}, "Packs"), h("dd", {}, health.pricing.packs.join(", ")),
          h("dt", {}, "Costs"), h("dd", {}, Object.entries(health.creditCosts).map(([action, cost]) => `${action} ${cost}`).join(" · ")))),
        h("div", { class: "card", style: "grid-column:1/-1" }, h("h2", {}, "Subscription plans"), h("p", { class: "note", style: "margin-top:0" }, `${subs.sold ? "On sale in Google Play." : "Google Play payments are off on this server."} E-way bills, e-invoices and orders are for each month (for the whole free trial). Google charges the prices set in Play Console: change them there and in lib/plans.ts together.`),
          table([
            { label: "Plan", render: (p) => h("span", { style: "font-weight:600" }, p.name) },
            ...Object.entries(PERIODS).map(([id, label]) => ({ label, num: true, render: (p) => (p.prices ? inr(p.prices[id]) : id === "month" ? "free" : "—") })),
            ...[["ewb", "E-way bills"], ["einvoice", "E-invoices"], ["orders", "Orders"], ["catalogue", "Catalogue products"], ["invoices", "Invoices"], ["parties", "Parties"], ["products", "Products"]].map(([key, label]) => ({ label, num: true, render: (p) => (p.limits[key] === null ? "no limit" : num(p.limits[key])) })),
            { label: "Stock", render: (p) => (p.limits.stock ? "yes" : "no") },
          ], [subs.trial, ...subs.plans])),
        await appVersionCard()));

      // Android app updates: apps older than the latest version are told once that an update is out (never forced).
      async function appVersionCard() {
        const { setting, storeUrl } = await api("/app-version");
        const edit = async () => {
          const values = await formDialog({
            title: "Android app updates",
            intro: "Use the version code from the Play Console (not the version name), and set it only once that version is live on the Play Store. Apps older than it show an alert once: Update or Later. Updating is never forced.",
            fields: [
              { name: "latestVersionCode", label: "Latest version code on the Play Store", type: "number", required: false, min: 0, value: String(setting.latestVersionCode || "") },
              { name: "message", label: "Message in the update alert (optional)", required: false, value: setting.message || "" },
            ],
            submit: "Save",
          });
          if (!values) return;
          try {
            await api("/app-version", { body: { minVersionCode: 0, latestVersionCode: Number(values.latestVersionCode) || 0, message: values.message || "" } });
            toast("Saved: apps pick it up within a minute.");
            render();
          } catch (error) { toast(error.message); }
        };
        return h("div", { class: "card" }, h("h2", {}, "Android app updates"), h("dl", { class: "kv" },
          h("dt", {}, "Latest version"), h("dd", {}, setting.latestVersionCode ? `version code ${setting.latestVersionCode} (older apps get an update alert)` : "Not set (no update alert)"),
          h("dt", {}, "Message"), h("dd", {}, setting.message || "Default"),
          h("dt", {}, "Play Store"), h("dd", {}, h("a", { href: storeUrl, target: "_blank", rel: "noopener" }, "Open listing")),
          h("dt", {}, "Last changed"), h("dd", {}, setting.updatedAt ? `${when(setting.updatedAt)}${setting.updatedBy ? ` by ${setting.updatedBy}` : ""}` : "never")),
          canDo("admins") ? h("button", { class: "btn primary", onclick: edit }, "Change") : h("p", { class: "note" }, "Only a super admin can change this."));
      }
    },

    /* ---------- Growth: onboarding emails (server: lib/nurture.ts) ---------- */

    async email(view) {
      const state = biState("email", { tab: 0, campaign: "", status: "", q: "", page: 1, upage: 1 });
      const manage = canDo("email.manage");
      view.append(head("Email", "Onboarding emails from meet.akabari@ewayeasy.in: the welcome right after sign-up, API login help as soon as the portal refuses someone's API login, the plan-limit email as soon as a plan's e-way bills or e-invoices are used up, the rest between 9 and 11 AM: also before and after a free trial or a plan ends, and when a renewal payment fails. Unsubscribed people get nothing more.", rangePicker(render)));
      const body = h("div", {}, loading());
      view.append(body);
      const d = await api(`/email/overview?${rangeQuery()}`);
      const s = d.settings;
      const k = d.kpis;
      const approvedCount = Object.values(s.campaigns).filter(Boolean).length;
      const failed = (error) => { if (error.code !== "reauth_cancelled") toast(error.message); };

      const save = async (patch, done) => {
        try { await api("/email/settings", { body: patch }); toast(done); render(); } catch (error) { failed(error); }
      };
      const toggleSending = async () => {
        const ok = s.enabled
          ? await confirmDialog({ title: "Stop all onboarding emails?", body: "Nothing more is sent until you turn it on again. Nobody's progress is lost.", confirm: "Stop sending", danger: true })
          : await confirmDialog({ title: "Start sending onboarding emails?", body: `${approvedCount} of ${d.campaigns.length} emails are approved. New sign-ups get the welcome right away; the others go out between 9 and 11 AM, at most ${num(s.dailyCap)} a day.`, confirm: "Start sending" });
        if (ok) save({ enabled: !s.enabled }, s.enabled ? "Sending stopped" : "Sending started");
      };
      const editCap = async () => {
        const values = await formDialog({ title: "Daily limit", intro: "The most onboarding emails a day. Welcome and plan-limit emails are never held back, but they count. Start low while the mailbox builds its reputation, then raise it slowly.", fields: [{ name: "cap", label: "Emails per day", type: "number", min: 0, max: 500, value: String(s.dailyCap) }], submit: "Save" });
        if (values) save({ dailyCap: Number(values.cap) }, "Daily limit saved");
      };
      const approve = async (c) => {
        if (!c.approved && !(await confirmDialog({ title: `Approve “${c.name}”?`, body: `Subject: ${c.subject} · Who gets it: ${c.when}`, confirm: "Approve" }))) return;
        save({ campaigns: { [c.id]: !c.approved } }, c.approved ? `${c.name}: paused` : `${c.name}: approved`);
      };
      const test = async (c) => {
        try { const result = await api("/email/test", { body: { campaign: c.id } }); toast(`Test sent to ${result.to}`); } catch (error) { failed(error); }
      };
      const preview = async (c) => {
        let email;
        try { email = await api(`/email/preview/${encodeURIComponent(c.id)}`); } catch (error) { return toast(error.message); }
        // Sandboxed: the email's HTML cannot run scripts or reach this page.
        const frame = h("iframe", { class: "email-frame", sandbox: "", title: `Preview: ${c.name}`, srcdoc: email.html });
        const widths = h("div", { class: "seg", role: "group", "aria-label": "Preview width" });
        [["Phone", "390px"], ["Desktop", "100%"]].forEach(([label, width], index) => widths.append(h("button", { type: "button", "aria-pressed": index === 0 ? "true" : "false", onclick: (e) => {
          frame.style.width = width;
          [...widths.children].forEach((b) => b.setAttribute("aria-pressed", b === e.currentTarget ? "true" : "false"));
        } }, label)));
        frame.style.width = "390px";
        put(dialog, h("form", { method: "dialog", class: "email-preview" },
          h("h2", {}, email.subject), h("p", { class: "note", style: "margin:0" }, `Inbox preview: ${email.preheader}`), widths, frame,
          h("div", { class: "actions" }, manage ? h("button", { class: "btn", type: "button", onclick: () => test(c) }, "Send me a test") : null, h("button", { class: "btn primary", value: "close" }, "Close"))));
        dialog.onclose = null;
        dialog.showModal();
      };

      const statusCard = h("div", { class: "card" }, h("h2", {}, "Sending"),
        h("dl", { class: "kv" },
          h("dt", {}, "Status"), h("dd", {}, s.enabled ? badge("ok", "On") : badge("unknown", "Off: nothing is sent")),
          h("dt", {}, "Mailbox"), h("dd", {}, d.smtp.configured ? [badge("ok", "Connected"), " ", d.smtp.sender] : [badge("error", "Not connected"), " SMTP_PASSWORD is not set yet"]),
          h("dt", {}, "Today"), h("dd", {}, `${num(d.today.sent)} of ${num(d.today.cap)} sent`),
          h("dt", {}, "Schedule"), h("dd", {}, `${d.schedule.window}, every 15 minutes`),
          h("dt", {}, "Approved emails"), h("dd", {}, `${approvedCount} of ${d.campaigns.length}`),
          h("dt", {}, "Last changed"), h("dd", {}, s.updatedAt ? `${when(s.updatedAt)}${s.updatedBy ? ` by ${s.updatedBy}` : ""}` : "never")),
        manage ? h("div", { class: "filters", style: "margin:12px 0 0" },
          h("button", { class: `btn ${s.enabled ? "danger" : "primary"}`, onclick: toggleSending }, s.enabled ? "Stop sending" : "Start sending"),
          h("button", { class: "btn", onclick: editCap }, `Daily limit: ${num(s.dailyCap)}`)) : h("p", { class: "note" }, "Only a super admin can change these."));

      const campaignTable = table([
        { label: "Email (subject)", wrap: true, render: (c) => h("div", {}, h("div", { style: "font-weight:600" }, c.subject), h("div", { class: "note", style: "margin:0" }, `${c.name} · ${c.when}`)) },
        { label: "Approved", render: (c) => (manage ? h("button", { class: `btn small ${c.approved ? "" : "primary"}`, onclick: () => approve(c) }, c.approved ? "✓ Approved · pause" : "Approve") : badge(c.approved ? "ok" : "unknown", c.approved ? "approved" : "not approved")) },
        { label: "Sent", num: true, render: (c) => num(c.sent) },
        { label: "Opened", num: true, render: (c) => `${num(c.opened)} (${pct(c.openRate)})` },
        { label: "Clicked", num: true, render: (c) => `${num(c.clicked)} (${pct(c.clickRate)})` },
        { label: "Unsubscribed", num: true, render: (c) => num(c.unsubscribed) },
        { label: "Failed", num: true, render: (c) => num(c.failed) },
        { label: "", render: (c) => h("button", { class: "btn small", onclick: () => preview(c) }, "Preview") },
      ], d.campaigns);

      // Tabs: who got what, unsubscribes, results, who is next.
      const STATUS = [["", "All"], ["opened", "Opened"], ["unopened", "Not opened"], ["clicked", "Clicked"], ["unsubscribed", "Unsubscribed"], ["failed", "Failed"]];
      const tabNames = ["Who got what", "Unsubscribed", "What emails led to", "Who gets emails next"];
      const tabBar = h("div", { class: "tabs", role: "tablist" });
      const panel = h("div", { role: "tabpanel" });
      const showTab = async (index) => {
        state.tab = index;
        [...tabBar.children].forEach((button, i) => button.setAttribute("aria-selected", i === index ? "true" : "false"));
        put(panel, h("div", { class: "spinner", style: "margin:24px auto" }));
        try {
          if (index === 0) await sendsTab();
          else if (index === 1) await unsubscribesTab();
          else if (index === 2) await resultsTab();
          else await queueTab();
        } catch (error) { put(panel, errorBox(error, () => showTab(index))); }
      };
      tabNames.forEach((label, index) => tabBar.append(h("button", { role: "tab", type: "button", onclick: () => showTab(index) }, label)));

      async function sendsTab() {
        const query = `${rangeQuery()}&page=${state.page}&campaign=${encodeURIComponent(state.campaign)}&status=${encodeURIComponent(state.status)}&q=${encodeURIComponent(state.q)}`;
        const result = await api(`/email/sends?${query}`);
        const search = h("input", { class: "input", type: "search", placeholder: "Search name, email or GSTIN", value: state.q, "aria-label": "Search", onchange: (e) => { state.q = e.target.value; state.page = 1; showTab(0); } });
        put(panel,
          h("div", { class: "filters" },
            select("Email", state.campaign, [["", "All emails"], ...d.campaigns.map((c) => [c.id, c.name])], (value) => { state.campaign = value; state.page = 1; showTab(0); }),
            select("Status", state.status, STATUS, (value) => { state.status = value; state.page = 1; showTab(0); }),
            search),
          table([
            { label: "Sent", render: (r) => when(r.at) },
            { label: "Person", wrap: true, render: (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.name || "—"), h("div", { class: "note", style: "margin:0" }, r.email || "—")) },
            // API login help rows also say which GSTIN was refused and what the login most likely got wrong.
            { label: "Email", wrap: true, render: (r) => (r.gstin || r.reasonText ? h("div", {}, r.campaignName, h("div", { class: "note", style: "margin:0" }, [r.gstin ? `GSTIN ${r.gstin}` : "", r.reasonText || ""].filter(Boolean).join(" · "))) : r.campaignName) },
            { label: "Status", wrap: true, render: (r) => (r.status === "failed" ? [badge("failed"), " ", h("span", { class: "note" }, r.error || "")] : badge("sent")) },
            { label: "Opened", render: (r) => (r.firstOpenAt ? [badge("opened"), " ", when(r.firstOpenAt)] : "—") },
            { label: "Clicks", num: true, render: (r) => num(r.clicks) },
            { label: "Unsubscribed", render: (r) => (r.unsubscribed ? badge("unsubscribed", "yes") : "") },
          ], result.items, { onRow: canDo("users") ? (r) => go(`users/${encodeURIComponent(r.workspaceId)}`) : null, empty: "No emails sent in this period." }),
          pager(result, (page) => { state.page = page; showTab(0); }));
      }

      async function unsubscribesTab() {
        const result = await api(`/email/unsubscribes?page=${state.upage}`);
        put(panel,
          h("p", { class: "note" }, "Everyone who unsubscribed (all time). They get no onboarding emails; login codes and receipts still arrive."),
          table([
            { label: "When", render: (r) => when(r.at) },
            { label: "Email", render: (r) => r.email || "—" },
            { label: "From", wrap: true, render: (r) => r.via || "—" },
            { label: "Emails received", num: true, render: (r) => num(r.emailsReceived) },
          ], result.items, { onRow: canDo("users") ? (r) => go(`users/${encodeURIComponent(r.workspaceId)}`) : null, empty: "Nobody has unsubscribed." }),
          pager(result, (page) => { state.upage = page; showTab(1); }));
      }

      async function resultsTab() {
        const result = await api(`/email/results?${rangeQuery()}`);
        put(panel,
          h("p", { class: "note" }, `For emails sent in ${rangeText()}: how many people did what the email asked, any time after getting it.${result.capped ? ` Counted for the first ${num(result.people)} people.` : ""}`),
          table([
            { label: "Email", wrap: true, render: (c) => h("div", {}, h("div", { style: "font-weight:600" }, c.name), h("div", { class: "note", style: "margin:0" }, c.subject)) },
            { label: "Goal", wrap: true, key: "goal" },
            { label: "Sent", num: true, render: (c) => num(c.sent) },
            { label: "Reached goal", num: true, render: (c) => `${num(c.reached)} (${pct(c.rate)})` },
            { label: "…of them clicked the email", num: true, render: (c) => num(c.reachedAfterClick) },
          ], result.campaigns));
      }

      async function queueTab() {
        put(panel, h("p", { class: "note" }, "Checks every account once to see who is due for which email (as if all emails were approved)."),
          h("button", { class: "btn primary", onclick: async () => {
            put(panel, h("div", { class: "spinner", style: "margin:24px auto" }));
            try {
              const q = await api("/email/queue");
              put(panel,
                h("div", { class: "grid kpis" }, d.campaigns.filter((c) => c.id in q.byCampaign).map((c) => tile(c.name, num(q.byCampaign[c.id] || 0), c.approved ? "approved" : "not approved yet"))),
                h("p", { class: "note" }, `${num(q.total)} people are due now. At ${num(s.dailyCap)} a day, the schedule works through them most urgent first.`),
                table([
                  { label: "Person", wrap: true, render: (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.name || "—"), h("div", { class: "note", style: "margin:0" }, r.email || "—")) },
                  { label: "Next email", render: (r) => [r.campaignName, " ", r.approved ? "" : badge("unknown", "not approved")] },
                  { label: "Signed up", render: (r) => day(r.signedUp) },
                ], q.next, { empty: "Nobody is due for an email right now." }));
            } catch (error) { put(panel, errorBox(error, () => showTab(3))); }
          } }, "Check who is due"));
      }

      put(body,
        h("div", { class: "grid kpis" },
          tile("Sent", num(k.sent), rangeText()),
          tile("Opened", num(k.opened), `${pct(k.openRate)} of sent`),
          tile("Clicked", num(k.clicked), `${pct(k.clickRate)} of sent`),
          tile("Unsubscribed", num(k.unsubscribed), "in this period"),
          tile("Failed", num(k.failed), "not delivered; tried again later"),
          tile("Sent today", `${num(d.today.sent)} / ${num(d.today.cap)}`, "daily limit")),
        h("div", { class: "grid two section" }, statusCard,
          h("div", { class: "card" }, h("h2", {}, "How to read this"), h("ul", { class: "note", style: "margin:0;padding-left:18px" },
            h("li", {}, "Opened: the email's images loaded, or a link was clicked. Some mail apps block images, so real opens are higher."),
            h("li", {}, "Clicked: a button or link in the email was used."),
            h("li", {}, "Failed: not delivered. Usually our mail server dropped the connection (\"socket disconnected\", \"Connection closed unexpectedly\"); that send was already tried twice, and a later run tries again (API login help: the next refused login). Only a refused address (unknown user, mailbox unavailable) counts: after 3 of those in a row it gets no more emails."),
            h("li", {}, "API login help: sent the moment the portal refuses an API login someone tries to save (web or app), with how to create it correctly. At most once a day and 3 times per GSTIN, never once that login is verified. Pick it under Who got what → Email to see each GSTIN and the likely mistake."),
            h("li", {}, "Bounces that arrive later come to the mailbox as emails. Check meet.akabari@ewayeasy.in for them and for replies.")))),
        h("div", { class: "grid three section" },
          dayChart("Sent per day", d.days.map((x) => ({ day: x.day, value: x.sent }))),
          dayChart("Opened per day", d.days.map((x) => ({ day: x.day, value: x.opened }))),
          dayChart("Unsubscribed per day", d.days.map((x) => ({ day: x.day, value: x.unsubscribed })))),
        h("div", { class: "card section" }, h("h2", {}, "Emails"), h("p", { class: "note", style: "margin-top:0" }, "Each email is named by its subject line. Nothing goes out until sending is on and the email is approved."), campaignTable),
        h("div", { class: "card section" }, tabBar, panel));
      showTab(state.tab);
    },

    async admins(view) {
      view.append(head("Admins & roles", "Roles are stored on the Firebase account and checked by the server on every call.", h("button", { class: "btn primary", onclick: grant }, "Add or change admin")));
      const body = h("div", {}, loading());
      view.append(body);
      const data = await api("/admins");
      put(body, 
        h("div", { class: "card" }, h("h2", {}, "Admins"), table([{ label: "Email", render: (r) => r.email }, { label: "Role", render: (r) => r.role }, { label: "Source", render: (r) => r.source }, { label: "", render: (r) => (r.source === "role" ? h("button", { class: "btn small danger", onclick: (e) => { e.stopPropagation(); remove(r.email); } }, "Remove") : "") }],
          [...data.bootstrap.map((email) => ({ email, role: "super", source: "SUPER_ADMIN_EMAILS" })), ...data.admins.map((admin) => ({ ...admin, source: "role" }))])),
        h("div", { class: "card section" }, h("h2", {}, "What each role can do"), table([{ label: "Role", key: "label" }, { label: "Permissions", wrap: true, render: (r) => r.permissions.join(", ") }], data.roles)));
      async function grant() {
        const values = await formDialog({ title: "Add or change an admin", intro: "The person must already have a verified EwayEasy account. They need to sign in again to use the panel.", submit: "Save role", fields: [{ name: "email", label: "Account email", type: "email" }, { name: "role", label: "Role", options: data.roles.map((role) => [role.role, role.label]) }] });
        if (!values) return;
        try { await api("/admins", { body: { email: values.email, role: values.role } }); toast("Role saved"); render(); } catch (error) { toast(error.message); }
      }
      async function remove(email) {
        if (!(await confirmDialog({ title: `Remove admin access for ${email}?`, body: "They are signed out of the panel within a minute.", confirm: "Remove", danger: true }))) return;
        try { await api("/admins", { body: { email, role: null } }); toast("Admin access removed"); render(); } catch (error) { toast(error.message); }
      }
    },
  };

  /* ---------- Detail pages ---------- */

  async function userDetail(view, uid, openTab) {
    view.append(h("p", {}, h("a", { href: "#/users" }, "← All users")));
    const body = h("div", {}, loading());
    view.append(body);
    const d = await api(`/users/${encodeURIComponent(uid)}?fresh=1`);
    const u = d.user;
    const suspended = u.suspended || u.disabled;
    const actions = h("div", { class: "filters", style: "margin:0" },
      canDo("support") ? h("button", { class: "btn", onclick: () => go(`support/${encodeURIComponent(uid)}`) }, "Send message") : null,
      canDo("credits.adjust") ? h("button", { class: "btn primary", onclick: givePlan }, "Give a plan") : null,
      canDo("users.suspend") ? h("button", { class: `btn ${suspended ? "" : "danger"}`, onclick: suspend }, suspended ? "Reactivate account" : "Suspend account") : null);
    const tabs = [
      ["Profile", () => h("div", { class: "grid two" },
        h("div", { class: "card" }, h("h2", {}, "Account"), h("dl", { class: "kv" }, h("dt", {}, "User ID"), h("dd", { class: "mono" }, u.uid), h("dt", {}, "Email"), h("dd", {}, u.email || "—", " ", badge(u.emailVerified ? "verified" : "unverified")),
          h("dt", {}, "Registered"), h("dd", {}, when(u.createdAt)), h("dt", {}, "Last sign-in"), h("dd", {}, when(u.lastSignInAt)), h("dt", {}, "Status"), h("dd", {}, badge(suspended ? "suspended" : "active", suspended ? "suspended" : "active")),
          h("dt", {}, "Admin role"), h("dd", {}, u.adminRole || "none"),
          h("dt", {}, "Uses"), h("dd", {}, usesText(u, d.clientsSeen)))),
        h("div", { class: "card" }, h("h2", {}, "Business"), d.business ? h("dl", { class: "kv" }, h("dt", {}, "Name"), h("dd", {}, d.business.name || "—"), h("dt", {}, "GSTIN"), h("dd", { class: "mono" }, d.business.gstin || "—"),
          h("dt", {}, "Business type"), h("dd", {}, u.businessType || "Not chosen"), h("dt", {}, "Business category"), h("dd", {}, u.businessCategory || "Not chosen"),
          h("dt", {}, "State"), h("dd", {}, d.business.state || "—"), h("dt", {}, "Address"), h("dd", {}, [d.business.address, d.business.pincode].filter(Boolean).join(" ") || "—"), h("dt", {}, "Phone"), h("dd", {}, d.business.phone || "—"),
          h("dt", {}, "Portal logins"), h("dd", {}, d.portalLogins.length ? d.portalLogins.map((login) => `${login.gstin} (saved ${day(login.updatedAt)})`).join(", ") : "none")) : h("p", { class: "note" }, u.businessName ? `${u.businessName}` : "Business details are not available to your role, or not set up yet.")),
        h("div", { class: "card" }, h("h2", {}, "Plan"), d.plan ? h("dl", { class: "kv" }, h("dt", {}, "Plan"), h("dd", {}, d.plan.plan.name, d.plan.period ? `, ${PERIODS[d.plan.period]}` : "", " ", planStateBadge(d.plan.state)),
          h("dt", {}, "Start date"), h("dd", {}, day(d.plan.startedAt)),
          h("dt", {}, d.plan.state === "ended" ? "Ended on" : d.plan.renews ? "Renews on" : "Ends on"), h("dd", {}, day(d.plan.endsAt), d.plan.state === "ended" ? "" : ` (${num(Math.max(0, Math.ceil((Date.parse(d.plan.endsAt) - Date.now()) / 86_400_000)))} days left)`),
          d.plan.source === "play" ? [h("dt", {}, "Autopay"), h("dd", {}, autopayBadge("play", d.plan.renews), d.plan.renews && d.plan.period && d.plan.plan.prices ? ` next ${inr(d.plan.plan.prices[d.plan.period])}` : "", d.plan.play ? h("div", { class: "note", style: "margin:0" }, `as Google said on ${when(d.plan.play.checkedAt)}`) : null)] : null,
          d.plan.paymentProblem ? [h("dt", {}, "Payment"), h("dd", {}, h("span", { class: "badge bad" }, "Google Play could not charge the renewal"))] : null,
          h("dt", {}, "Paid through"), h("dd", {}, PLAN_SOURCES[d.plan.source] || "Free trial", d.plan.play && d.plan.play.test ? " (test purchase, no money)" : ""),
          d.plan.payments && d.plan.payments.length ? [h("dt", {}, "Paid for plans"), h("dd", {}, `${inr(d.plan.payments.reduce((sum, p) => sum + p.amountPaise, 0))} in ${num(d.plan.payments.length)} payment${d.plan.payments.length === 1 ? "" : "s"}, last on ${day(d.plan.payments[0].paidAt)}`)] : null,
          d.plan.play && d.plan.play.orderId ? [h("dt", {}, "Google Play order"), h("dd", { class: "mono" }, d.plan.play.orderId)] : null,
          h("dt", {}, d.plan.plan.id === "trial" ? "Used in the trial" : "Used this month"), h("dd", {}, [["ewb", "e-way bills"], ["einvoice", "e-invoices"], ["orders", "orders"]].map(([key, label]) => (d.plan.plan.limits[key] === 0 ? null : `${num(d.plan.usage[key])}${d.plan.plan.limits[key] === null ? "" : ` of ${num(d.plan.plan.limits[key])}`} ${label}`)).filter(Boolean).join(" · ") || "no bills or orders in this plan"),
          d.plan.plan.id !== "trial" ? [h("dt", {}, "Free trial was"), h("dd", {}, `${day(d.plan.trial.startedAt)} – ${day(d.plan.trial.endsAt)}`)] : null,
          d.plan.oldCredits ? [h("dt", {}, "Bought credits left"), h("dd", {}, num(d.plan.oldCredits))] : null) : h("p", { class: "note" }, "No plan yet: this account has not opened an app with plans, and pays with credits.")))],
      ["Usage", () => h("div", {}, h("div", { class: "grid kpis" }, tile("Sales invoices", num(u.invoiceCount), `${num(u.invoicesLast30)} in last 30 days · last ${day(u.lastInvoiceAt)}`), tile("Purchase bills", num(u.purchaseCount), `${num(u.draftCount)} drafts`), tile("Bills generated", num(u.ewbTotal), `${num(u.ewbActive)} active · ${num(u.ewbCancelled)} cancelled`), tile("Submissions rejected", num(d.attempts.rejected)), tile("Outcome unknown", num(d.attempts.unknown)), tile("Still pending", num(d.attempts.pending)),
        d.api ? tile("API calls (90 days)", num(d.api.total), `${num(d.api.failed)} failed`) : null, tile("Last activity", day(u.lastActivityAt))),
        d.api ? h("div", { class: "card section" }, h("h2", {}, "API calls by operation (90 days)"), table([{ label: "Operation", key: "name", mono: true }, { label: "Requests", num: true, key: "total" }, { label: "Failed", num: true, key: "failed" }, { label: "Avg time", num: true, render: (r) => ms(r.avgMs) }], d.api.byOperation, { empty: "No API calls." })) : null)],
      d.loginAttempts ? ["E-way bill logins", () => h("div", { class: "card" }, h("p", { class: "note" }, "The portal answers every wrong login with code 108 and never names the field. \"What was wrong\" appears once a later login for the same GSTIN works."), table(loginColumns(false), d.loginAttempts, { empty: "No portal login checks yet." }))] : null,
      d.einvoiceTries ? ["E-invoice logins", () => h("div", {},
        h("div", { class: "card" }, h("h2", {}, "Login now"), table(einvoiceLoginColumns(false), d.einvoiceLogins, { empty: "No e-invoice login yet." })),
        h("div", { class: "card section" }, h("h2", {}, "Every try"), table(einvoiceTryColumns(false), d.einvoiceTries, { empty: "No e-invoice login tries yet." })))] : null,
      d.wallet ? ["Old credits", () => h("div", {}, h("div", { class: "filters" }, h("p", { class: "note", style: "margin:0;flex:1 1 260px" }, "Credits from before subscription plans. With a plan, bought credits pay (5 for each bill) only when the plan has no room or is over. An entry of 0 credits was part of the plan."), canDo("credits.adjust") ? h("button", { class: "btn", onclick: adjust }, "Adjust credits") : null), h("div", { class: "grid kpis" }, tile("Balance", num(d.wallet.balance)), tile("Bought", num(u.purchasedCredits)), tile("Welcome", num(u.grantedCredits)), tile("Adjusted", num(u.adjustedCredits)), tile("Consumed", num(u.consumedCredits)), tile("Held now", num(u.heldCredits))),
        h("div", { class: "section" }, table([{ label: "Time", render: (r) => when(r.at) }, { label: "Type", key: "kind" }, { label: "Credits", num: true, render: (r) => (r.credits > 0 ? `+${r.credits}` : r.credits) }, { label: "State", render: (r) => badge(r.status) }, { label: "Bill / purchase", mono: true, render: (r) => r.ewbNumber || r.targetId || "" }, { label: "Note", wrap: true, render: (r) => [r.note, r.actor ? ` · by ${r.actor}` : ""].join("") }, { label: "Entry ID", mono: true, key: "id" }], d.wallet.ledger, { empty: "No credit movements." })))] : null,
      d.purchases ? ["Payments", () => table([{ label: "Paid", render: (r) => when(r.paidAt) }, { label: "For", render: boughtCell }, { label: "Amount", num: true, render: amountCell }, { label: "Status", render: (r) => badge(r.status) }, { label: "Invoice", mono: true, render: (r) => r.invoiceNumber || "—" }, { label: "Order / payment ID", mono: true, render: (r) => r.paymentId || r.id }, { label: "Gateway", render: (r) => PLAN_SOURCES[r.provider] || r.provider }], d.purchases, { onRow: (r) => go(`payments/${uid}/${r.id}`), empty: "No payments." })] : null,
      d.purchases ? ["Invoices", () => {
        const box = h("div", {}, loading());
        api(`/users/${encodeURIComponent(uid)}/invoices`).then((result) => put(box, table([
          { label: "Invoice no.", mono: true, key: "number" },
          { label: "Paid", render: (r) => when(r.paidAt) },
          { label: "For", render: boughtCell },
          { label: "Amount", num: true, render: amountCell },
          { label: "Payment ID", mono: true, render: (r) => r.paymentId || (r.provider === "sandbox" ? "test" : "—") },
          { label: "Emailed", render: (r) => (r.emailedAt ? `${r.emailedTo || ""} · ${day(r.emailedAt)}` : "—") },
          { label: "", render: (r) => h("div", { class: "filters", style: "margin:0;gap:6px;flex-wrap:nowrap" },
            h("button", { class: "btn small", onclick: (e) => { e.stopPropagation(); openInvoice(uid, r.purchaseId, false); } }, "View"),
            h("button", { class: "btn small primary", onclick: (e) => { e.stopPropagation(); openInvoice(uid, r.purchaseId, true); } }, "Download PDF")) },
        ], result.invoices, { empty: "No paid purchases, so no invoices yet." }))).catch((error) => put(box, errorBox(error)));
        return h("div", {}, h("p", { class: "note", style: "margin-top:0" }, "An invoice for every payment: each plan, each renewal, and older credit purchases, with the amount really paid. Download PDF opens the print dialog: choose “Save as PDF”."), box);
      }] : null,
      ["E-way bills", () => table([{ label: "E-way bill", mono: true, key: "ewbNumber" }, { label: "Invoice", render: (r) => r.invoiceNumber }, { label: "Generated", render: (r) => when(r.generatedAt) }, { label: "Value", num: true, render: (r) => inr(r.totalPaise) }, { label: "Credits", num: true, key: "creditsCharged" }, { label: "Status", render: (r) => badge(r.status) }], d.ewbs, { onRow: (r) => go(`ewbs/${uid}/${r.id}`), empty: "No e-way bills." })],
      d.einvoices ? ["E-invoices", () => table(einvoiceColumns(false), d.einvoices, { onRow: (r) => go(`einvoices/${encodeURIComponent(uid)}/${encodeURIComponent(r.id)}`), empty: "No e-invoices." })] : null,
      ["Products & orders", () => {
        const box = h("div", {}, loading());
        api(`/users/${encodeURIComponent(uid)}/shop`).then((s) => put(box, shopPanel(uid, s))).catch((error) => put(box, errorBox(error)));
        return box;
      }, "shop"],
      d.audit ? ["Audit", () => h("div", {}, h("div", { class: "card" }, h("h2", {}, "Admin actions on this account"), auditTable(d.audit.admin)), h("div", { class: "card section" }, h("h2", {}, "Account events"), table([{ label: "Time", render: (r) => when(r.at) }, { label: "Action", mono: true, key: "action" }, { label: "Target", mono: true, key: "targetId" }, { label: "Outcome", key: "outcome" }], d.audit.workspace, { empty: "No events." })))] : null,
    ].filter(Boolean);
    const tabBar = h("div", { class: "tabs", role: "tablist" });
    const panel = h("div", { role: "tabpanel" });
    // Opened from another page at one of the tabs (users/<uid>/shop).
    const first = Math.max(0, tabs.findIndex((tab) => openTab && tab[2] === openTab));
    tabs.forEach(([label, make], index) => tabBar.append(h("button", { role: "tab", "aria-selected": index === first ? "true" : "false", onclick: (e) => { for (const button of tabBar.children) button.setAttribute("aria-selected", "false"); e.target.setAttribute("aria-selected", "true"); put(panel, make()); } }, label)));
    put(panel, tabs[first][1]());
    put(body, h("div", { class: "page-head" }, h("div", {}, h("h1", {}, u.name || u.email || u.uid), h("p", {}, [u.email, u.businessName, d.plan ? `${d.plan.plan.name} ${d.plan.state === "ended" ? "ended" : d.plan.renews ? "renews" : "until"} ${day(d.plan.endsAt)}` : ""].filter(Boolean).join(" · "))), actions), tabBar, panel);

    async function givePlan() {
      const values = await formDialog({ title: "Give a plan", intro: "Starts now, without a payment, and replaces the plan the account has. The customer is notified, and the change is in the audit log.", submit: "Give the plan", fields: [
        { name: "planId", label: "Plan", options: [["basic", "Basic"], ["basic_plus", "Basic+"], ["standard", "Standard"], ["pro", "Pro"], ["enterprise", "Enterprise"]] },
        { name: "period", label: "For", options: [["month", "1 month"], ["half", "6 months"], ["year", "1 year"]] },
        { name: "until", label: "Last day, if it is another one", type: "date", required: false },
        { name: "reason", label: "Reason (for the audit log)", minlength: 5, placeholder: "e.g. Paid by bank transfer" },
      ] });
      if (!values) return;
      try {
        const result = await api(`/users/${encodeURIComponent(uid)}/plan`, { body: { planId: values.planId, period: values.period, reason: values.reason, ...(values.until ? { until: values.until } : {}) } });
        toast(`Done. ${result.plan.plan.name} until ${day(result.plan.endsAt)}.`);
        render();
      } catch (error) { if (error.code !== "reauth_cancelled") toast(error.message); }
    }
    async function adjust() {
      const values = await formDialog({ title: "Adjust credits", intro: `Current balance: ${num(u.balance)}. Use a negative number to remove credits. The change is recorded in the customer's ledger and the audit log.`, submit: "Apply", fields: [{ name: "credits", label: "Credits (+ to add, − to remove)", type: "number", min: -100000, max: 100000 }, { name: "reason", label: "Reason (shown in the ledger)", minlength: 5, placeholder: "e.g. Goodwill for failed bill on 12 Oct" }] });
      if (!values) return;
      const credits = Math.trunc(Number(values.credits));
      if (!credits) return toast("Enter a non-zero whole number.");
      if (!(await confirmDialog({ title: `${credits > 0 ? "Add" : "Remove"} ${num(Math.abs(credits))} credits?`, body: `${u.email || u.uid} · balance ${num(u.balance)} → ${num(u.balance + credits)}`, confirm: "Confirm", danger: credits < 0 }))) return;
      const reference = crypto.randomUUID().replace(/-/g, "");
      try {
        const result = await api(`/users/${encodeURIComponent(uid)}/credits`, { body: { credits, reason: values.reason, reference } });
        toast(`Done. New balance ${num(result.balance)}.`);
        render();
      } catch (error) { if (error.code !== "reauth_cancelled") toast(error.message); }
    }
    async function suspend() {
      const values = await formDialog({ title: suspended ? "Reactivate this account?" : "Suspend this account?", intro: suspended ? "They can sign in and use the app again." : "They are signed out and the API refuses their requests within a minute. Their data is kept.", danger: !suspended, submit: suspended ? "Reactivate" : "Suspend", fields: [{ name: "reason", label: "Reason (for the audit log)", minlength: 5 }] });
      if (!values) return;
      try { await api(`/users/${encodeURIComponent(uid)}/suspension`, { body: { suspended: !suspended, reason: values.reason } }); toast(suspended ? "Account reactivated" : "Account suspended"); render(); } catch (error) { if (error.code !== "reauth_cancelled") toast(error.message); }
    }
  }

  async function supportThread(view, uid) {
    view.append(h("p", {}, h("a", { href: "#/support" }, "← All messages")));
    const body = h("div", {}, loading());
    view.append(body);
    let t;
    try { t = (await api(`/support/${encodeURIComponent(uid)}`)).thread; } catch (error) { return put(body, errorBox(error, render)); }
    const draw = () => {
      const left = Math.max(0, (t.dailyLimit ?? 10) - (t.sentToday ?? 0));
      const log = t.messages.length ? null : h("div", { class: "empty" }, "No messages yet. Write the first message below; the user gets a notification and sees it in the app chat.");
      const chat = h("div", { class: "chat" }, t.messages.map((m) => h("div", { class: `bubble ${m.from}` },
        h("div", { class: "who" }, m.from === "user" ? (t.name || t.email || "User") : m.from === "bot" ? "Assistant (automatic)" : `Support · ${m.adminEmail || ""}`),
        h("div", { class: "text" }, m.text), h("div", { class: "at" }, when(m.at)))));
      const input = h("textarea", { class: "input", rows: 4, maxlength: 4000, placeholder: "Write your reply. The user gets a notification and sees it in the chat.", "aria-label": "Reply" });
      const sendBtn = h("button", { class: "btn primary", onclick: async () => {
        const text = input.value.trim();
        if (!text) return toast("Write a reply first.");
        sendBtn.disabled = true;
        try { t = (await api(`/support/${encodeURIComponent(uid)}/reply`, { body: { text } })).thread; toast("Message sent. The user was notified."); draw(); } catch (error) { toast(error.message); sendBtn.disabled = false; }
      } }, "Send reply");
      const statusBtn = !t.messages.length ? null : t.status === "closed"
        ? h("button", { class: "btn", onclick: (e) => setStatus("open", e.currentTarget) }, "Reopen")
        : h("button", { class: "btn", onclick: (e) => setStatus("closed", e.currentTarget) }, "Mark as resolved");
      put(body,
        h("div", { class: "page-head" }, h("div", {}, h("h1", {}, t.name || t.businessName || t.email || uid), h("p", {}, [t.email, t.businessName, t.gstin, t.topicLabel].filter(Boolean).join(" · "))),
          h("div", { class: "filters", style: "margin:0" }, badge(t.status === "open" ? "pending" : t.status === "replied" ? "active" : "cancelled", t.status === "open" ? "waiting for reply" : t.status), statusBtn, canDo("users") ? h("a", { class: "btn", href: `#/users/${encodeURIComponent(uid)}` }, "Open user") : null)),
        h("div", { class: "card" }, log || chat),
        h("div", { class: "card section" }, h("h2", {}, t.messages.length ? "Reply" : "Message"),
          left ? input : h("div", { class: "notice warn" }, `${t.dailyLimit ?? 10} messages already sent to this user today. You can write again tomorrow.`),
          h("div", { class: "filters", style: "margin:10px 0 0;align-items:center" }, left ? sendBtn : null, h("span", { class: "note", style: "margin:0" }, `${t.sentToday ?? 0} of ${t.dailyLimit ?? 10} messages sent today`))));
      chat.scrollTop = chat.scrollHeight;
    };
    async function setStatus(status, button) {
      if (button) button.disabled = true;
      try { t =(await api(`/support/${encodeURIComponent(uid)}/status`, { body: { status } })).thread; toast(status === "closed" ? "Marked as resolved" : "Reopened"); draw(); } catch (error) { toast(error.message); if (button) button.disabled = false; }
    }
    draw();
  }

  /** Opens a billing invoice in a new tab; with `print`, the print dialog opens so it can be saved as PDF. */
  async function openInvoice(uid, id, print) {
    const win = window.open("", "_blank");
    if (!win) return toast("Allow pop-ups for this site to open the invoice.");
    win.document.write("<p style='font-family:sans-serif;padding:24px'>Loading invoice…</p>");
    try {
      const d = await api(`/users/${encodeURIComponent(uid)}/invoices/${encodeURIComponent(id)}`);
      if (win.closed) return;
      win.document.open();
      win.document.write(d.html);
      win.document.title = `Invoice ${d.invoice.number}`;
      win.document.close();
      if (print) {
        // After the logo has loaded (or at most 2 s), so it is in the PDF.
        let printed = false;
        const go = () => { if (printed || win.closed) return; printed = true; win.focus(); win.print(); };
        win.addEventListener("load", () => setTimeout(go, 200));
        setTimeout(go, 2000);
      }
    } catch (error) {
      if (!win.closed) win.close();
      toast(error.message);
    }
  }

  /** A user's products, catalogue links and orders (a tab of the user's page). */
  function shopPanel(uid, { shop, products, orders }) {
    if (!shop) return h("p", { class: "note" }, "This account has no data yet.");
    const shown = products.slice(0, 200);
    return h("div", {},
      tiles(["Products", num(shop.products), shop.variants ? `${num(shop.variants)} variants` : null], shop.services ? ["Services", num(shop.services)] : null, ["Ticked for the catalogue", num(shop.inCatalogue), shop.catalogueLimit === null ? "no plan limit" : `the plan shows up to ${num(shop.catalogueLimit)}`], ["Orders received", num(shop.orders), `${num(shop.ordersNew)} new · ${num(shop.ordersConverted)} made into documents`], ["Order value", inr(shop.ordersPaise), "with GST, rejected left out"]),
      h("div", { class: "card section" }, h("h2", {}, "Catalogue links"), table([
        { label: "Firm", mono: true, render: (r) => r.firmGstin || "main firm" }, { label: "Made", render: (r) => when(r.createdAt) }, { label: "Changed", render: (r) => when(r.updatedAt) }, { label: "Rates shown", render: (r) => (r.rates ? "yes" : "no") },
        { label: "Who can order", render: (r) => (r.orders === "anyone" ? "Anyone" : "Saved parties") }, { label: "Now", render: () => h("span", { class: `badge ${shop.linkOpen ? "good" : "warn"}` }, shop.linkOpen ? "Open" : "Closed by plan") },
      ], shop.links, { empty: "No catalogue link. (A catalogue PDF is made on the phone and is not known here.)" })),
      h("div", { class: "card section" }, h("h2", {}, "Orders"), table(orderColumns(false), orders, { onRow: (r) => go(`orders/${encodeURIComponent(uid)}/${encodeURIComponent(r.id)}`), empty: "No orders yet." })),
      h("div", { class: "card section" }, h("h2", {}, "Products"), products.length > shown.length ? h("p", { class: "note", style: "margin-top:0" }, `The ${shown.length} changed last, of ${num(products.length)}.`) : null, table([
        { label: "Name", wrap: true, render: (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.name), r.category || r.service ? h("div", { class: "note", style: "margin:0" }, [r.category, r.service ? "service" : ""].filter(Boolean).join(" · ")) : null) },
        { label: "HSN / SAC", mono: true, render: (r) => r.hsn || "—" }, { label: "Rate", num: true, render: (r) => h("div", {}, r.ratePaise ? `${inr(r.ratePaise)} / ${r.unit}` : "—", r.ratePaise ? h("div", { class: "note", style: "margin:0" }, r.rateIncludesTax ? "inclusive GST" : "exclusive GST") : null) }, { label: "GST", num: true, render: (r) => `${r.taxRate}%` },
        { label: "Variants", num: true, render: (r) => (r.variants ? num(r.variants) : "—") }, { label: "Photo", render: (r) => (r.photo ? "yes" : "—") }, { label: "In catalogue", render: (r) => (r.inCatalogue ? "yes" : "no") }, { label: "Changed", render: (r) => day(r.changedAt) },
      ], shown, { empty: "No products yet." })));
  }

  async function orderDetail(view, uid, id) {
    view.append(h("p", {}, h("a", { href: "#/orders" }, "← All customer orders")));
    const { order: o } = await api(`/orders/${encodeURIComponent(uid)}/${encodeURIComponent(id)}`);
    const VIA = { party: "a saved customer", personal: "their own order link", link: "anyone with the link" };
    view.append(h("div", { class: "page-head" }, h("div", {}, h("h1", {}, `Order #${o.number} · ${inr(o.totalPaise)}`), h("p", {}, `Received ${when(o.createdAt)}`)), orderBadge(o)),
      h("div", { class: "grid two" },
        h("div", { class: "card" }, h("h2", {}, "Customer"), h("dl", { class: "kv" }, h("dt", {}, "Firm"), h("dd", {}, o.customerFirm || "—"), h("dt", {}, "Name"), h("dd", {}, o.customerName || "—"), h("dt", {}, "Mobile"), h("dd", {}, o.customerMobile || "—"), h("dt", {}, "GSTIN"), h("dd", { class: "mono" }, o.customerGstin || "—"), h("dt", {}, "Address"), h("dd", {}, o.customerPlace || "—"), h("dt", {}, "Came through"), h("dd", {}, VIA[o.via] || o.via), o.note ? [h("dt", {}, "Note"), h("dd", {}, o.note)] : null)),
        h("div", { class: "card" }, h("h2", {}, "Seller (our user)"), h("dl", { class: "kv" }, h("dt", {}, "Business"), h("dd", {}, h("a", { href: `#/users/${encodeURIComponent(uid)}/shop` }, o.businessName || uid)), h("dt", {}, "Email"), h("dd", {}, o.userEmail || "—"), h("dt", {}, "Firm GSTIN"), h("dd", { class: "mono" }, o.firmGstin || "main firm"), h("dt", {}, "Customer saw rates"), h("dd", {}, o.ratesShown ? "yes" : "no")))),
      h("div", { class: "card section" }, h("h2", {}, "Items"), table([
        { label: "Item", wrap: true, render: (r) => h("div", {}, h("div", { style: "font-weight:600" }, r.name, r.variant ? ` · ${r.variant}` : ""), r.itemCode ? h("div", { class: "note mono", style: "margin:0" }, r.itemCode) : null) }, { label: "HSN", mono: true, render: (r) => r.hsn || "—" },
        { label: "Ordered", num: true, render: (r) => (r.pack ? `${num(r.count)} ${r.pack} (${num(r.quantity)} ${r.unit})` : `${num(r.quantity)} ${r.unit}`) },
        { label: "Rate", num: true, render: (r) => h("div", {}, inr(r.ratePaise), h("div", { class: "note", style: "margin:0" }, r.rateIncludesTax ? "inclusive GST" : "exclusive GST")) }, { label: "GST", num: true, render: (r) => `${r.taxRate}%` }, { label: "Amount", num: true, render: (r) => inr(Math.round(r.quantity * r.ratePaise)) },
      ], o.lines, { empty: "No items." }), h("p", { class: "note" }, `Total with GST: ${inr(o.totalPaise)}, at the rates of the order. The seller's invoice is worked out again.`)));
  }

  async function einvoiceDetail(view, uid, id) {
    view.append(h("p", {}, h("a", { href: "#/einvoices" }, "← All e-invoices")));
    const d = await api(`/einvoices/${encodeURIComponent(uid)}/${encodeURIComponent(id)}`);
    const e = d.einvoice;
    const REASONS = { 1: "Duplicate", 2: "Data entry mistake", 3: "Order cancelled", 4: "Others" };
    view.append(h("div", { class: "page-head" }, h("div", {}, h("h1", {}, `${DOC_TYPES[e.docType] || e.docType} ${e.invoiceNumber}`), h("p", {}, `${inr(e.totalPaise)} · ${e.buyerName}`)), einvBadge(e)),
      e.errorMessage && !["generated", "cancelled"].includes(e.state) ? h("div", { class: "notice bad" }, e.errorMessage, e.errorCode ? ` (${e.errorCode})` : "") : null,
      h("div", { class: "grid two" },
        h("div", { class: "card" }, h("h2", {}, "E-invoice"), h("dl", { class: "kv" }, h("dt", {}, "IRN"), h("dd", { class: "mono" }, e.irn || "—"), h("dt", {}, "Ack. number"), h("dd", { class: "mono" }, e.ackNo || "—"), h("dt", {}, "Ack. date"), h("dd", {}, e.ackDate || "—"), h("dt", {}, "Last changed"), h("dd", {}, when(e.at)),
          h("dt", {}, "E-way bill"), h("dd", {}, e.ewbNumber ? (d.ewbId ? h("a", { class: "mono", href: `#/ewbs/${encodeURIComponent(uid)}/${encodeURIComponent(d.ewbId)}` }, e.ewbNumber) : h("span", { class: "mono" }, e.ewbNumber)) : e.withEwb ? `Not made${e.ewbError ? `: ${e.ewbError}` : ""}` : "Not asked for"),
          e.cancelledAt ? [h("dt", {}, "Cancelled"), h("dd", {}, `${when(e.cancelledAt)}${e.cancelReason ? ` · ${REASONS[e.cancelReason] || e.cancelReason}` : ""}`)] : null)),
        h("div", { class: "card" }, h("h2", {}, "Invoice"), h("dl", { class: "kv" }, h("dt", {}, "User"), h("dd", {}, h("a", { href: `#/users/${encodeURIComponent(uid)}` }, e.businessName || e.userEmail || uid)), h("dt", {}, "Email"), h("dd", {}, e.userEmail || "—"), h("dt", {}, "Seller GSTIN"), h("dd", { class: "mono" }, e.sellerGstin), h("dt", {}, "Buyer"), h("dd", {}, e.buyerName), h("dt", {}, "Buyer GSTIN"), h("dd", { class: "mono" }, e.buyerGstin || "—"), h("dt", {}, "Invoice date"), h("dd", {}, day(e.invoiceDate)), h("dt", {}, "Value"), h("dd", {}, inr(e.totalPaise))))),
      d.ledger ? h("div", { class: "card section" }, h("h2", {}, "Plan and credit entries"), table([{ label: "Time", render: (r) => when(r.at) }, { label: "Type", key: "kind" }, { label: "Credits", num: true, key: "credits" }, { label: "State", render: (r) => badge(r.status) }, { label: "Note", wrap: true, render: (r) => r.note || "" }], d.ledger, { empty: "No entries for this e-invoice." })) : null,
      d.apiCalls ? h("div", { class: "card section" }, h("h2", {}, "Provider calls"), table([{ label: "Time", render: (r) => when(r.at) }, { label: "Operation", mono: true, key: "operation" }, { label: "Outcome", render: (r) => badge(r.outcome) }, { label: "Portal said", wrap: true, render: (r) => r.errorMessage || "" }, { label: "Time taken", num: true, render: (r) => ms(r.durationMs) }, { label: "Try", num: true, key: "attempt" }], d.apiCalls, { empty: "No calls logged." })) : null);
  }

  async function ewbDetail(view, uid, id) {
    view.append(h("p", {}, h("a", { href: "#/ewbs" }, "← All e-way bills")));
    const d = await api(`/ewbs/${encodeURIComponent(uid)}/${encodeURIComponent(id)}`);
    const e = d.ewb;
    view.append(h("div", { class: "page-head" }, h("div", {}, h("h1", { class: "mono" }, e.ewbNumber), h("p", {}, `Invoice ${e.invoiceNumber} · ${e.sellerName} → ${e.buyerName}`)), badge(e.status)),
      h("div", { class: "grid two" },
        h("div", { class: "card" }, h("h2", {}, "Bill"), h("dl", { class: "kv" }, h("dt", {}, "Provider"), h("dd", {}, `${e.provider} · ${e.verificationSource || ""}`), h("dt", {}, "Provider reference"), h("dd", { class: "mono" }, e.providerBillId),
          h("dt", {}, "Generated"), h("dd", {}, when(e.generatedAt)), h("dt", {}, "Valid until"), h("dd", {}, when(e.validUntil)), h("dt", {}, "Route"), h("dd", {}, `${e.fromState} → ${e.toState}, ${e.transport.distanceKm} km by ${e.transport.mode}`),
          h("dt", {}, "Vehicle"), h("dd", {}, e.transport.vehicleNumber || "—"), h("dt", {}, "Value"), h("dd", {}, `${inr(e.totals.taxable)} + ${inr(e.totals.tax)} tax = ${inr(e.totals.total)}`), e.cancelledAt ? [h("dt", {}, "Cancelled"), h("dd", {}, `${when(e.cancelledAt)} · ${e.cancelReason || ""}`)] : null, e.consolidatedInto ? [h("dt", {}, "Consolidated into"), h("dd", { class: "mono" }, e.consolidatedInto)] : null)),
        h("div", { class: "card" }, h("h2", {}, "History"), table([{ label: "Time", render: (r) => when(r.at) }, { label: "Event", key: "action" }, { label: "Detail", wrap: true, key: "detail" }], e.history || []))),
      h("div", { class: "card section" }, h("h2", {}, "Submissions"), table([{ label: "Request", mono: true, render: (r) => r.id.slice(0, 8) }, { label: "Created", render: (r) => when(r.createdAt) }, { label: "Completed", render: (r) => when(r.completedAt) }, { label: "State", render: (r) => badge(r.state) }, { label: "Code", mono: true, render: (r) => r.safeErrorCode || "" }], d.requests, { empty: "No submission records." })),
      d.ledger ? h("div", { class: "card section" }, h("h2", {}, "Credit entries"), table([{ label: "Time", render: (r) => when(r.at) }, { label: "Type", key: "kind" }, { label: "Credits", num: true, key: "credits" }, { label: "State", render: (r) => badge(r.status) }, { label: "Entry", mono: true, key: "id" }], d.ledger, { empty: "No credit entries for this bill." })) : null,
      d.apiCalls ? h("div", { class: "card section" }, h("h2", {}, "Provider calls"), table([{ label: "Time", render: (r) => when(r.at) }, { label: "Operation", mono: true, key: "operation" }, { label: "Outcome", render: (r) => badge(r.outcome) }, { label: "HTTP", num: true, key: "httpStatus" }, { label: "Time taken", num: true, render: (r) => ms(r.durationMs) }, { label: "Try", num: true, key: "attempt" }], d.apiCalls, { empty: "No calls logged (bills from before API logging started have none)." })) : null);
  }

  async function paymentDetail(view, uid, id) {
    view.append(h("p", {}, h("a", { href: "#/payments" }, "← All payments")));
    const d = await api(`/payments/${encodeURIComponent(uid)}/${encodeURIComponent(id)}`);
    const p = d.purchase;
    const credited = d.credits.reduce((sum, entry) => sum + entry.credits, 0);
    const consistent = p.plan ? p.status === "paid" : (p.status === "paid" && credited === p.credits) || (p.status !== "paid" && credited === 0);
    view.append(h("div", { class: "page-head" }, h("div", {}, h("h1", {}, `${inr(p.amountPaise)} · ${boughtText(p)}`), h("p", { class: "mono" }, p.id)),
      h("div", { class: "filters", style: "margin:0" }, badge(p.status), outcomeBadge(d.outcome), canDo("payments.recheck") && p.provider === "razorpay" && p.status !== "paid" ? h("button", { class: "btn primary", onclick: recheck }, "Re-check with Razorpay") : null)),
      h("div", { class: `notice ${consistent ? "" : "bad"}` }, p.plan ? `Paid for the ${p.plan.name} plan (${PERIODS[p.plan.period]})${p.plan.from && p.plan.to ? `, ${day(p.plan.from)} to ${day(p.plan.to)}` : ""}.${p.amountSource === "list" ? " Google did not tell the amount charged, so this is our list price: compare it with the order in Play Console." : " The amount is what Google says the customer paid."}` : consistent ? (p.status === "paid" ? `Reconciled: paid, and ${num(credited)} credits were added once.` : "Not paid, and no credits were added.") : `Mismatch: status ${p.status}, ${num(credited)} credits added for a ${num(p.credits)}-credit purchase.`),
      h("div", { class: "grid two" },
        h("div", { class: "card" }, h("h2", {}, "Order"), h("dl", { class: "kv" }, h("dt", {}, "Customer"), h("dd", {}, h("a", { href: `#/users/${encodeURIComponent(uid)}` }, uid)), h("dt", {}, "Gateway"), h("dd", {}, p.provider), h("dt", {}, "Payment ID"), h("dd", { class: "mono" }, p.paymentId || "—"),
          h("dt", {}, "Amount"), h("dd", {}, `${inr(p.amountPaise)} INR (${p.amountSource === "list" ? "our list price" : "as paid"}; gateway fees not recorded)`), h("dt", {}, "Created"), h("dd", {}, when(p.createdAt)), h("dt", {}, "Paid"), h("dd", {}, when(p.paidAt)), h("dt", {}, "Invoice"), h("dd", {}, p.status === "paid" ? h("span", { class: "filters", style: "margin:0;gap:6px" }, p.invoiceNumber ? h("span", { class: "mono" }, p.invoiceNumber) : null, h("button", { class: "btn small", onclick: () => openInvoice(uid, p.id, false) }, "View"), h("button", { class: "btn small primary", onclick: () => openInvoice(uid, p.id, true) }, "Download PDF")) : "Issued once paid"), h("dt", {}, "Refunds"), h("dd", {}, "Not tracked by the app"))),
        p.plan ? null : h("div", { class: "card" }, h("h2", {}, "Credits added"), table([{ label: "Time", render: (r) => when(r.at) }, { label: "Credits", num: true, key: "credits" }, { label: "Entry", mono: true, key: "id" }], d.credits, { empty: "None." }))),
      p.plan ? "" : h("div", { class: "card section" }, h("h2", {}, "In the app"), table([{ label: "Time", render: (r) => when(r.at) }, { label: "Step", render: (r) => stepBadge(r.step) }, { label: "Credits", num: true, render: (r) => num(r.credits) }, { label: "Note", wrap: true, render: (r) => r.note || "" }, { label: "App", render: (r) => r.appVersion || "—" }], d.appSteps || [], { empty: "No steps reported (app before 1.3.11, or a payment made elsewhere)." })),
      p.plan ? "" : h("div", { class: "card section" }, h("h2", {}, "Webhook deliveries"), table([{ label: "Received", render: (r) => when(r.at) }, { label: "Event", key: "event" }, { label: "Amount paid", num: true, render: (r) => inr(r.amountPaid) }, { label: "Credited", render: (r) => (r.credited ? "yes" : "no (already settled or short)") }], d.events, { empty: "No webhook received for this link." })));
    async function recheck() {
      try { const result = await api(`/payments/${encodeURIComponent(uid)}/${encodeURIComponent(id)}/recheck`, { body: {} }); toast(result.credited ? "Paid: credits added." : `Razorpay says: ${result.gateway.status}. No change.`); render(); } catch (error) { toast(error.message); }
    }
  }

  /* ---------- Small parts ---------- */

  function head(title, about, right) {
    return h("div", { class: "page-head" }, h("div", {}, h("h1", {}, title), about ? h("p", {}, about) : null), right || null);
  }
  function select(label, value, options, onChange) {
    return h("select", { class: "input", "aria-label": label, onchange: (e) => onChange(e.target.value) }, options.map(([v, l]) => h("option", { value: v, selected: v === value }, l)));
  }
  /* Which apps an account uses: badges for the Users list, and a line for the user page. */
  function clientBadges(r) {
    const kinds = r.clients && r.clients.length ? r.clients : ["android"];
    return h("div", { class: "filters", style: "margin:0;gap:4px" },
      kinds.includes("android") ? h("span", { class: "badge client", title: r.androidLastAt ? `Mobile app, last ${when(r.androidLastAt)}` : "Mobile app" }, "📱 Mobile") : null,
      kinds.includes("web") ? h("span", { class: "badge client info", title: r.webLastAt ? `Website, last ${when(r.webLastAt)}` : "Website" }, "🖥 Website") : null);
  }
  function usesText(u, seen) {
    const kinds = u.clients && u.clients.length ? u.clients : ["android"];
    const last = (at) => (at ? ` (last ${when(at)})` : "");
    const parts = [];
    if (kinds.includes("android")) parts.push(`Mobile app${last(seen?.android?.lastAt ?? u.androidLastAt)}`);
    if (kinds.includes("web")) parts.push(`Website${last(seen?.web?.lastAt ?? u.webLastAt)}`);
    const signup = u.signupLegacy !== false && u.signupClient !== "web" ? "mobile (before website launch)" : u.signupClient === "web" ? "website" : "mobile app";
    return `${parts.join(", ")} · signed up on ${signup}`;
  }
  function filterQuery(state) {
    return Object.entries(state).filter(([key, value]) => key !== "page" && value !== "" && value !== undefined).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&");
  }
  function quotaTile(quota) {
    return quota ? tile("gstinapi.in credits left", num(quota.creditsRemaining), `as reported ${when(quota.reportedAt)}`) : tile("gstinapi.in credits left", "Not reported", "shown after the provider reports it");
  }
  function notesFor(o) {
    const notes = [];
    if (o.api?.capped) notes.push("API totals cover the latest 20,000 calls in this period.");
    if (o.credits?.ledgerTrimmed) notes.push("Some wallets keep only their last 1,000 credit entries, so older movements are missing from credit totals.");
    return notes.length ? h("div", { class: "notice warn" }, notes.join(" ")) : h("div", { class: "note", style: "margin:-8px 0 12px" }, `${rangeText()} · data as of ${when(o.builtAt)}`);
  }
  /* Intelligence parts: KPI tile with the change against the previous period, footer, funnel and bars. */
  const biStates = {};
  /** Per-page filter choices (kept while the panel is open). */
  function biState(page, defaults) { return (biStates[page] ??= { ...defaults }); }
  function deltaTile(label, value, kpi, sub, format) {
    let text = null;
    let tone = "";
    if (kpi && kpi.change !== null && kpi.change !== undefined) {
      const sign = kpi.change > 0 ? "▲" : kpi.change < 0 ? "▼" : "";
      const amount = format === "points" ? `${Math.abs(kpi.change * 100).toFixed(1)} pts` : kpi.pct !== null && kpi.pct !== undefined ? `${Math.abs(kpi.pct * 100).toFixed(0)}%` : typeof format === "function" ? format(Math.abs(kpi.change)) : num(Math.abs(kpi.change));
      text = `${sign} ${amount} vs previous`.trim();
      tone = kpi.change > 0 ? "good" : kpi.change < 0 ? "bad" : "";
    } else if (kpi && "previous" in kpi) {
      text = "no previous data";
    }
    return h("div", { class: "tile" }, h("div", { class: "label" }, label), h("div", { class: "value" }, value),
      text ? h("div", { class: `delta ${tone}` }, text) : null, sub ? h("div", { class: "sub" }, sub) : null);
  }
  function biFooter(d) {
    const time = d.builtAt ? new Date(d.builtAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }) : "—";
    return h("div", { class: "bi-footer section" }, h("div", {}, `As of ${time} · source: ${d.source || "—"} · limitations:`),
      h("ul", {}, (d.limitations || []).map((text) => h("li", {}, text))));
  }
  function hoursText(hours) { return hours < 48 ? `${hours.toFixed(1)} h` : `${(hours / 24).toFixed(1)} days`; }
  /** Horizontal bars: label, bar, value (and a small note under the label). */
  function hbars(items, format) {
    const max = Math.max(1, ...items.map((item) => item.value));
    return h("div", { class: "hbars" }, items.map((item) => h("div", { class: "hbar" },
      h("div", { class: "hbar-label" }, item.label, item.sub ? h("span", { class: "note", style: "margin:0" }, ` · ${item.sub}`) : null),
      h("div", { class: "hbar-track", role: "img", "aria-label": `${item.label}: ${format ? format(item.value) : num(item.value)}` }, h("div", { class: "hbar-fill", style: `width:${(item.value / max) * 100}%` })),
      h("div", { class: "hbar-value" }, format ? format(item.value) : num(item.value)))));
  }
  /** Funnel as horizontal bars, each with its % of the step before and how many dropped off. */
  function funnelChart(steps) {
    const first = Math.max(1, steps[0]?.count || 0);
    return h("div", { class: "hbars" }, steps.map((step, index) => h("div", { class: "hbar" },
      h("div", { class: "hbar-label" }, step.label, index ? h("span", { class: "note", style: "margin:0" }, ` · ${pct(step.fromPrevious)} of previous · −${num(step.dropOff)}`) : null),
      h("div", { class: "hbar-track", role: "img", "aria-label": `${step.label}: ${num(step.count)}` }, h("div", { class: "hbar-fill", style: `width:${(step.count / first) * 100}%` })),
      h("div", { class: "hbar-value" }, num(step.count)))));
  }
  function auditTable(items) {
    return table([{ label: "Time", render: (r) => when(r.at) }, { label: "Admin", render: (r) => r.adminEmail || "—" }, { label: "Action", mono: true, key: "action" }, { label: "Target", mono: true, render: (r) => r.target || "" }, { label: "Outcome", key: "outcome" }, { label: "Reason", wrap: true, render: (r) => r.reason || "" }], items, { empty: "No admin activity." });
  }

  /* ---------- Shell, routing, sign-in ---------- */

  function go(path) { location.hash = `#/${path}`; }

  function route() {
    const [id = "overview", ...params] = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
    return { id, params };
  }

  async function render() {
    if (!me) return;
    const { id, params } = route();
    const allowed = NAV.filter((item) => item.id && navAllowed(item));
    // Without a route, open the usual Overview (Intelligence pages are first in the menu, not the default).
    const current = allowed.find((item) => item.id === id) || allowed.find((item) => item.id === "overview") || allowed[0];
    const shell = h("div", { class: "shell" });
    const nav = h("nav", { class: "nav", "aria-label": "Admin sections" }, NAV.filter(navAllowed).map((item) => item.id
      ? h("a", { href: `#/${item.id}`, "aria-current": item.id === current?.id ? "page" : null, onclick: () => shell.classList.remove("nav-open") }, item.label)
      : h("div", { class: "group" }, item.group)));
    const view = h("main", { class: "content", id: "main" });
    shell.append(
      h("aside", { class: "sidebar" }, h("div", { class: "brand" }, h("div", { class: "brand-mark" }, "EW"), "EwayEasy Admin"), nav),
      h("div", { class: "main" },
        h("header", { class: "topbar" }, h("button", { class: "btn menu-btn", "aria-label": "Open menu", onclick: () => shell.classList.toggle("nav-open") }, "☰"),
          h("strong", {}, current?.label || ""),
          h("div", { class: "who" }, h("span", {}, `${me.email} · ${me.roleLabel}`), h("button", { class: "btn small", onclick: () => render() }, "Refresh"), h("button", { class: "btn small", onclick: () => auth.signOut() }, "Sign out"))),
        view));
    put(app, shell);
    if (!current) { view.append(h("div", { class: "notice" }, "Your role has no sections.")); return; }
    try {
      await pages[current.id](view, current.id === id ? params : []);
    } catch (error) {
      if (error.code === "not_admin") { me = null; return showDenied(); }
      view.append(errorBox(error, render));
    }
  }

  function showLogin(message) {
    const email = h("input", { class: "input", type: "email", required: true, autocomplete: "username", placeholder: "you@company.com", "aria-label": "Email" });
    const password = h("input", { class: "input", type: "password", required: true, autocomplete: "current-password", placeholder: "Password", "aria-label": "Password" });
    const error = h("div", { class: "notice bad", hidden: !message }, message || "");
    const fail = (e) => { error.hidden = false; error.textContent = /popup|cancel/i.test(e.code || "") ? "Sign-in was cancelled." : e.message || "Sign-in failed."; };
    put(app, h("div", { class: "center-screen" }, h("div", { class: "card login" },
      h("div", { class: "brand" }, h("div", { class: "brand-mark" }, "EW"), "EwayEasy Admin"),
      h("p", { style: "margin:0;color:var(--text-2)" }, "Sign in with an admin account. Access is checked by the server."), error,
      h("button", { class: "btn primary", style: "width:100%;justify-content:center;margin-top:12px", onclick: () => auth.signInWithPopup(new firebase.auth.GoogleAuthProvider()).catch(fail) }, "Continue with Google"),
      h("div", { class: "divider" }, "or"),
      h("form", { onsubmit: (e) => { e.preventDefault(); auth.signInWithEmailAndPassword(email.value.trim(), password.value).catch(fail); } }, email, password,
        h("button", { class: "btn", type: "submit", style: "justify-content:center" }, "Sign in with email"),
        h("button", { class: "btn small", type: "button", style: "justify-content:center", onclick: () => { if (!email.value) return fail({ message: "Enter your email first." }); auth.sendPasswordResetEmail(email.value.trim()).then(() => { error.hidden = false; error.className = "notice"; error.textContent = "If the account exists, a reset link was sent."; }).catch(fail); } }, "Forgot password")))));
  }

  function showDenied() {
    put(app, h("div", { class: "center-screen" }, h("div", { class: "card login" }, h("h1", {}, "No admin access"),
      h("p", { style: "color:var(--text-2)" }, `${auth.currentUser?.email || "This account"} is signed in but has no admin role. Ask a super admin to add you, then sign in again.`),
      h("button", { class: "btn primary", onclick: () => auth.signOut() }, "Sign out"))));
  }

  async function start() {
    let config;
    try {
      const response = await fetch("/__/firebase/init.json");
      if (!response.ok) throw new Error(String(response.status));
      config = await response.json();
    } catch {
      put(app, h("div", { class: "center-screen" }, h("div", { class: "card login" }, h("h1", {}, "Setup needed"),
        h("p", {}, "Open the panel from your Firebase Hosting site (https://<project>.web.app/admin/). The Firebase project needs a Web app registered (Firebase console → Project settings → Your apps → Add app → Web)."))));
      return;
    }
    firebase.initializeApp(config);
    auth = firebase.auth();
    // Sessions end when the browser closes; tokens refresh hourly and are checked by the server.
    await auth.setPersistence(firebase.auth.Auth.Persistence.SESSION).catch(() => undefined);
    auth.onAuthStateChanged(async (user) => {
      me = null;
      if (!user) return showLogin();
      put(app, h("div", { class: "center-screen" }, h("div", { class: "spinner", "aria-label": "Checking access" })));
      try {
        me = await api("/me");
        render();
      } catch (error) {
        if (error.code === "not_admin") return showDenied();
        if (error.code === "email_unverified") return showLogin("Verify your email address first.");
        showLogin(error.message);
      }
    });
    window.addEventListener("hashchange", () => render());
    // Signed-in admins are signed out after 30 minutes without activity.
    let idle;
    const touch = () => { clearTimeout(idle); idle = setTimeout(() => { if (auth.currentUser) { auth.signOut(); toast("Signed out after 30 minutes without activity."); } }, 30 * 60_000); };
    for (const event of ["click", "keydown", "pointermove"]) document.addEventListener(event, touch, { passive: true });
    touch();
  }

  start();
})();
