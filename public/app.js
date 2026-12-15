/* SJSU FSAE part number registry -- frontend. No build step on purpose: this
   has to stay editable by whoever inherits it in three years. */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let STATE = { user: null, car: null, systems: {}, blocks: [], counts: {} };

/* ---------------------------------------------------------------------------
   Inline SVG icons. No emoji as icons, no icon-font CDN -- one less thing to
   break, and they inherit currentColor so they work in both themes.
   --------------------------------------------------------------------------- */
const svg = (d, o = {}) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${o.w || 2}"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  question: svg('<path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4"/><path d="M12 17h.01"/>', { w: 2.4 }),
  error:    svg('<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>'),
  warn:     svg('<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>'),
  info:     svg('<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>'),
  check:    svg('<path d="M20 6 9 17l-5-5"/>'),
  copy:     svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>'),
  chevron:  svg('<path d="m9 6 6 6-6 6"/>'),
  empty:    svg('<path d="M3 7 12 3l9 4v10l-9 4-9-4z"/><path d="m3 7 9 4 9-4M12 11v10"/>', { w: 1.6 }),
  search:   svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  signout:  svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>'),
  download: svg('<path d="M12 3v12m0 0 4-4m-4 4-4-4M4 19h16"/>'),
  rows:     svg('<path d="M3 6h18M3 12h18M3 18h18"/>'),
  clock:    svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  command:  svg('<path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3"/>'),
  plus:     svg('<path d="M12 5v14M5 12h14"/>'),
  link:     svg('<path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1"/>'),
  edit:     svg('<path d="M4 20h4L20 8a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m14 6 4 4"/>'),
  trash:    svg('<path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/><path d="M6 7v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7"/><path d="M10 11v6M14 11v6"/>'),
  ban:      svg('<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>'),
  stamp:    svg('<path d="M5 21h14"/><path d="M8 17h8v-2a4 4 0 0 0-2-3.5A3 3 0 0 1 12.5 8l.3-2A2.8 2.8 0 0 0 10 3a2.8 2.8 0 0 0-2.8 3l.3 2A3 3 0 0 1 6 11.5 4 4 0 0 0 4 15v2z"/>'),
  bump:     svg('<path d="M12 20V6"/><path d="m6 12 6-6 6 6"/>'),
  save:     svg('<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>'),
  history:  svg('<path d="M3 12a9 9 0 1 0 3-6.7M3 4v4h4"/><path d="M12 8v4.5l3 1.8"/>'),
  user:     svg('<circle cx="12" cy="8" r="3.5"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>'),
};

let LAST_NUMBER = null;   // the most recent number this tab issued, for the palette

/* ---------------------------------------------------------------------------
   Hover explanations.

   Opens on hover, on keyboard focus, AND on click/tap. Hover alone is a
   Severity-High accessibility failure -- it strands every touch user and every
   keyboard user. Delegated from document so tooltips added by later renders
   work without re-binding.
   --------------------------------------------------------------------------- */
let tipEl = null, tipOwner = null, tipPinned = false, tipHideTimer = null;

function ensureTipEl() {
  if (!tipEl) {
    tipEl = document.createElement("div");
    tipEl.className = "tip";
    tipEl.id = "tip-bubble";
    tipEl.setAttribute("role", "tooltip");
    document.body.appendChild(tipEl);
  }
  return tipEl;
}

function showTip(trigger, pin = false) {
  clearTimeout(tipHideTimer);
  const text = trigger.dataset.tip;
  if (!text) return;
  const el = ensureTipEl();
  el.innerHTML = text;                       // authored by us, not user input
  el.style.visibility = "hidden";
  el.classList.add("show");

  const r = trigger.getBoundingClientRect();
  const b = el.getBoundingClientRect();
  const pad = 8;
  let left = r.left + r.width / 2 - b.width / 2;
  left = Math.max(pad, Math.min(left, window.innerWidth - b.width - pad));
  let top = r.bottom + 8;
  if (top + b.height > window.innerHeight - pad) top = r.top - b.height - 8;

  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(Math.max(pad, top))}px`;
  el.style.visibility = "visible";

  if (tipOwner && tipOwner !== trigger) clearOwner();
  trigger.setAttribute("aria-expanded", "true");
  trigger.setAttribute("aria-describedby", "tip-bubble");
  tipOwner = trigger;
  if (pin) tipPinned = true;
}

function clearOwner() {
  if (!tipOwner) return;
  tipOwner.setAttribute("aria-expanded", "false");
  tipOwner.removeAttribute("aria-describedby");
  tipOwner = null;
}

function hideTip(immediate) {
  const go = () => { if (tipEl) tipEl.classList.remove("show"); clearOwner(); tipPinned = false; };
  clearTimeout(tipHideTimer);
  immediate ? go() : (tipHideTimer = setTimeout(go, 90));
}

function initTooltips() {
  new MutationObserver((muts) => {
    for (const m of muts) if (m.addedNodes.length) { paintTipIcons(); break; }
  }).observe(document.body, { childList: true, subtree: true });

  const trig = (e) => e.target.closest(".info[data-tip]");

  // Hover: transient preview. Never fights a pinned tooltip.
  document.addEventListener("pointerover", (e) => {
    const t = trig(e);
    if (t && !tipPinned) showTip(t);
  });
  document.addEventListener("pointerout", (e) => {
    if (!tipPinned && trig(e) && trig(e) === tipOwner) hideTip();
  });

  // Keyboard.
  document.addEventListener("focusin", (e) => { const t = trig(e); if (t) showTip(t); });
  document.addEventListener("focusout", (e) => { if (!tipPinned && trig(e) === tipOwner) hideTip(true); });

  // Click / tap pins it open.
  //
  // On touch, `pointerover` fires immediately before `click`, so a plain
  // show/hide toggle here would open and instantly close the tooltip -- which
  // is exactly the case tapping needs to work for. Pinning makes the two
  // events agree: hover previews, click pins, a second click unpins.
  document.addEventListener("click", (e) => {
    const t = trig(e);
    if (!t) { if (tipOwner) hideTip(true); return; }
    // These sit inside <label>; a bare click would toggle the field.
    e.preventDefault();
    e.stopPropagation();
    if (tipPinned && tipOwner === t) hideTip(true);
    else showTip(t, true);
  });

  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && tipOwner) hideTip(true); });
  window.addEventListener("scroll", () => tipOwner && hideTip(true), true);
  window.addEventListener("resize", () => tipOwner && hideTip(true));
}

/** Put the "?" glyph inside every tooltip trigger, including new ones. */
function paintTipIcons(root = document) {
  root.querySelectorAll(".info[data-tip]:empty").forEach((el) => {
    el.innerHTML = ICON.question;
    el.setAttribute("aria-expanded", "false");
  });
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { "content-type": "application/json" },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { error: text || res.statusText }; }
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { data, status: res.status });
  return data;
}

const MSG_ICON = { error: "error", warn: "warn", info: "info" };
// `msg-${kind}`, not a bare `${kind}` -- "info" as a standalone class collides
// with the button.info tooltip trigger and collapsed the whole banner.
const msg = (kind, html) =>
  `<div class="msg msg-${kind}" role="${kind === "error" ? "alert" : "status"}">` +
  `${ICON[MSG_ICON[kind] || "info"]}<div>${html}</div></div>`;

/* ---------------------------------------------------------------------------
   Toasts.

   For confirmations that must not move the page under a cursor that is about
   to click something -- "copied", "exported". Anything the user must act on
   still gets an inline .msg banner instead, because a toast that has already
   faded is not an error message.

   #toasts is itself the aria-live region, so it exists in the accessibility
   tree before a message is put into it; announcing only works that way round.
   --------------------------------------------------------------------------- */
const TOAST_ICON = { ok: "check", error: "error", info: "info" };

function toast(html, kind = "info", ms = 3200) {
  const wrap = $("#toasts");
  if (!wrap) return;
  const el = document.createElement("div");
  el.className = `toast toast-${kind}`;
  el.innerHTML = `${ICON[TOAST_ICON[kind] || "info"]}<div>${html}</div>`;
  wrap.appendChild(el);

  const kill = () => {
    if (!el.isConnected) return;
    el.classList.add("leaving");
    el.addEventListener("animationend", () => el.remove(), { once: true });
    // Under prefers-reduced-motion the animation is ~0ms and may not fire an
    // animationend at all; this makes removal unconditional either way.
    setTimeout(() => el.remove(), 500);
  };
  const timer = setTimeout(kill, ms);
  el.addEventListener("click", () => { clearTimeout(timer); kill(); });
}

/** Put a number on the clipboard. The whole point of the registry is getting a
    number into a CAD filename, and re-typing one is how digits get swapped. */
async function copyNumber(n) {
  try {
    await navigator.clipboard.writeText(n);
    toast(`Copied <b>${esc(n)}</b>`, "ok");
    return true;
  } catch {
    toast("Could not copy — the browser blocked clipboard access.", "error");
    return false;
  }
}

/** A part number rendered as a one-click copy button. */
const numBtn = (n) =>
  `<button type="button" class="copy-num" data-copy="${esc(n)}" title="Copy ${esc(n)}">` +
  `${esc(n)}${ICON.copy}</button>`;

document.addEventListener("click", (e) => {
  const b = e.target.closest(".copy-num[data-copy]");
  if (b) copyNumber(b.dataset.copy);
});

// ---------------------------------------------------------------- navigation
function show(view) {
  // Fall back to Generate rather than leaving every section hidden when the
  // URL carries a hash that no longer names a tab.
  const btn = $(`#tabs button[data-view="${view}"]`) || $(`#tabs button[data-view="generate"]`);
  view = btn.dataset.view;
  // Going to a page means you are done with the record. The command palette
  // can navigate from on top of an open drawer, which otherwise left the
  // drawer sitting over a page it has nothing to do with.
  closeDrawer({ keepHash: true });
  $$(".view").forEach((v) => (v.hidden = v.id !== `view-${view}`));
  $$("#tabs button").forEach((b) =>
    b.setAttribute("aria-current", b === btn ? "page" : "false"));
  $("#pageTitle").textContent = btn.dataset.title;
  $("#crumb").textContent = btn.dataset.crumb;
  // Not while a record is open: the drawer owns the URL until it closes.
  if (!location.hash.startsWith(`#${RECORD_HASH}`)) location.hash = view;
  if (view === "browse") loadTree();
  if (view === "admin") loadAdmin();
  if (view === "vendor") loadVendorParts();
  if (view === "reference") renderReference();
  // Generate keeps a live listing of the group being added to. It is the one
  // view whose DOM survives a tab switch without being rebuilt, so a record
  // edited or deleted from Browse used to sit there with its old description
  // until the block dropdown was touched. updatePreview() re-reads the group.
  if (view === "generate" && STATE.car) updatePreview();
}
$("#tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-view]");
  if (b) show(b.dataset.view);
});

/* The hash is the router, and it addresses two things: a tab, and a record.

   `#record/18-SU-010301` opens that record's drawer. That exists because the
   entire point of the registry is getting a number to a teammate, and before
   this the only way to send one was "search for bellcrank" -- there was no URL
   for a part. Now every number is a link that can be pasted into Discord.

   The guards matter more than they look:
   - openRecord writes the hash, and this listener reads it, so without the
     `drawerBase !== base` check the two would call each other forever.
   - show() also writes the hash on every tab change; the same guard stops the
     listener re-running loadTree()/loadAdmin() for the tab it just caused. */
const RECORD_HASH = "record/";

function routeFromHash() {
  const h = (location.hash || "#generate").slice(1);

  if (h.startsWith(RECORD_HASH)) {
    const base = decodeURIComponent(h.slice(RECORD_HASH.length)).toUpperCase();
    if (base && drawerBase !== base) openRecord(base);
    return;
  }
  // Backing out of a record closes the drawer rather than leaving it stranded
  // over a page the URL says we are no longer on.
  if (drawerBase || VENDOR) closeDrawer({ keepHash: true });

  const btn = $(`#tabs button[data-view="${h}"]`);
  if (btn && btn.getAttribute("aria-current") !== "page") show(h);
}
window.addEventListener("hashchange", routeFromHash);

/** The view the drawer should fall back to when it closes. */
const currentView = () => $("#tabs button[aria-current='page']")?.dataset.view || "generate";

// ------------------------------------------------------------------ bootstrap
async function boot() {
  try {
    STATE = await api("/api/bootstrap");
  } catch (e) {
    // The Worker gates the document itself now (src/index.js#serveDocument), so
    // this page is only ever delivered to a signed-in browser. Reaching a 401
    // here therefore means the session expired while the tab sat open --
    // reloading gets the server-rendered sign-in page. The sessionStorage flag
    // makes that a single bounce rather than a reload loop if anything else
    // ever returns 401.
    if (e.status === 401 && !sessionStorage.getItem("fsae.reauth")) {
      sessionStorage.setItem("fsae.reauth", "1");
      location.replace("/");
      return;
    }
    document.body.innerHTML =
      `<main class="page">${msg("error",
        `<b>Could not load the registry.</b><br>${esc(e.message)}`)}</main>`;
    return;
  }
  sessionStorage.removeItem("fsae.reauth");

  const u = STATE.user;
  const initials = (u.name || u.email).split(/[\s._@-]+/).filter(Boolean)
    .slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  $("#carName").textContent = STATE.car.name;
  $("#whoami").innerHTML = `
    <span class="avatar" aria-hidden="true">${esc(initials)}</span>
    <span class="usercard-text">
      <span class="usercard-name">${esc(u.name || u.email.split("@")[0])}</span>
      <span class="usercard-role ${u.role === "admin" ? "admin" : ""}">${esc(u.role)}</span>
    </span>
    <a class="signout" href="/auth/logout" aria-label="Sign out" title="Sign out">${ICON.signout}</a>`;

  const c = STATE.counts || {};
  if (c.active_records) $("#countRecords").textContent = c.active_records;
  if (c.vendor_records) $("#countVendor").textContent = c.vendor_records;

  initTooltips();
  paintTipIcons();
  fillSystems();
  wireGenerate();
  wireSearch();
  wireVendorForm();
  wireOmni();
  wireConfirm();
  wireDrawer();
  wireRowOpening();
  wireOnboarding();
  renderStats();
  // A pasted #record/... link lands on the tab behind it, then opens the
  // drawer -- so closing it leaves somebody on a working page, not a blank one.
  const hash = (location.hash || "#generate").slice(1);
  show(hash.startsWith(RECORD_HASH) ? "browse" : hash);
  if (hash.startsWith(RECORD_HASH)) routeFromHash();

  // Last, so the app behind it is fully wired and works the moment it closes.
  if (!STATE.user.onboarded_at) startOnboarding();
}

/* Mirrors canIssueIn() in src/auth.js. The Worker is what refuses; this only
   decides which subsystems are worth offering in the first place. */
function canIssueHere(sys) {
  const u = STATE.user;
  if (!sys) return false;
  if (u.role === "admin" || u.role === "lead") return true;
  if (sys.open_to_all) return true;
  return (u.subsystems || []).includes(sys.code);
}

const systemName = (code) => STATE.systems[code]?.name || code;
/** What somebody can be "on": every subsystem that is not open to all anyway. */
const subteams = () => Object.values(STATE.systems).filter((s) => !s.open_to_all);
const sharedNames = () =>
  Object.values(STATE.systems).filter((s) => s.open_to_all).map((s) => s.name).join(" and ");
const needsSubteam = () =>
  STATE.user.role === "member" && !(STATE.user.subsystems || []).length;

function fillSystems() {
  const sel = $("#f-system");
  const keep = sel.value;
  const allowed = Object.values(STATE.systems).filter(canIssueHere);
  sel.innerHTML = allowed
    .map((s) => `<option value="${esc(s.code)}">${esc(s.code)} — ${esc(s.name)}</option>`).join("");
  // Land on the member's own subteam, not whichever subsystem sorts first.
  const pick = [keep, ...(STATE.user.subsystems || [])].find((c) => allowed.some((s) => s.code === c));
  if (pick) sel.value = pick;
  renderSystemNote();
  renderSubteamPrompt();
  onSystemChange();
}

function renderSystemNote() {
  const mine = (STATE.user.subsystems || []).map(systemName);
  // Leads and admins are offered everything, so there is nothing to explain.
  $("#systemNote").textContent = STATE.user.role === "member" && mine.length
    ? `Your subteam: ${mine.join(", ")}. Need a number anywhere else? Ask a lead.`
    : "";
}

/**
 * "Which subteam are you on?", for members who finished the intro before
 * subteams existed. New members answer it inside the intro instead.
 *
 * A card on Generate rather than another modal: reads are never blocked, and
 * somebody at a lathe looking a number up should not have to answer anything.
 * It only stands between them and generating, which is where it matters.
 */
function renderSubteamPrompt() {
  const el = $("#subteamPrompt");
  if (!needsSubteam()) { el.innerHTML = ""; return; }
  el.innerHTML = `<form class="card card-pad subteam-card" id="subteamForm">
      <h2 class="mt-0">Which subteam are you on?</h2>
      <p class="sub">Each subteam generates its own numbers, so nobody on aero can accidentally make a
        powertrain one. You can generate in yours, plus ${esc(sharedNames())}, which every subteam
        shares. Pick carefully — after this only an admin can change it.</p>
      <div class="subteam-pick">
        <label class="visually-hidden" for="subteamPick">Your subteam</label>
        <select id="subteamPick">
          <option value="">Choose your subteam…</option>
          ${subteams().map((s) =>
            `<option value="${esc(s.code)}">${esc(s.name)} — ${esc(s.code)}</option>`).join("")}
        </select>
        <button class="btn" type="submit">Save</button>
      </div>
      <div id="subteamResult"></div>
    </form>`;
  $("#subteamForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = $("#subteamPick").value;
    if (!code) { $("#subteamResult").innerHTML = msg("warn", "Choose your subteam first."); return; }
    try {
      const r = await api("/api/me/subteam", { method: "POST", body: { system: code } });
      STATE.user.subsystems = r.subsystems;
      toast(`You're on <b>${esc(systemName(code))}</b>`, "ok");
      fillSystems();
    } catch (err) { $("#subteamResult").innerHTML = msg("error", esc(err.message)); }
  });
}

// ------------------------------------------------------------------- generate
function blocksFor(system) {
  return STATE.blocks.filter((b) => b.system === system && b.car === STATE.car.code);
}

function onSystemChange() {
  const sys = $("#f-system").value;
  const blocks = blocksFor(sys);
  $("#f-block").innerHTML = blocks.length
    ? blocks.map((b) => `<option value="${esc(b.block)}">${esc(b.block)} — ${esc(b.name)}</option>`).join("")
    : `<option value="">— no blocks yet —</option>`;
  onBlockChange();
}

/**
 * The assembly slot is just two digits in the number -- it does NOT require
 * anyone to have created an assembly record first. SR-17 numbered 489 parts
 * across 77 groups with no assembly record at all, so demanding one would block
 * most real work. The dropdown therefore lists every group already in use, plus
 * an option to start the next one.
 */
async function onBlockChange(keepAssy) {
  const sys = $("#f-system").value, block = $("#f-block").value;
  const sel = $("#f-assy");
  if (!block) { sel.innerHTML = `<option value="">—</option>`; return updatePreview(); }
  sel.innerHTML = `<option value="">loading…</option>`;
  try {
    const { records } = await api(`/api/records?car=${STATE.car.code}&system=${sys}&block=${block}`);
    const groups = new Map();
    for (const r of records) {
      if (!/^\d{2}$/.test(r.assy)) continue;
      const g = groups.get(r.assy) || { assy: r.assy, label: null, parts: 0 };
      if (r.kind === "assembly") g.label = r.description;
      if (r.kind === "part") g.parts++;
      groups.set(r.assy, g);
    }
    const list = [...groups.values()].sort((a, b) => a.assy.localeCompare(b.assy));
    const highest = list.length ? Math.max(...list.map((g) => +g.assy)) : -1;
    const next = pad2(highest + 1);

    const opts = list.map((g) => {
      const bits = [g.label || "no assembly record"];
      if (g.parts) bits.push(`${g.parts} part${g.parts === 1 ? "" : "s"}`);
      return `<option value="${esc(g.assy)}">${esc(g.assy)} — ${esc(bits.join(" · "))}</option>`;
    });
    if (highest < 99) {
      opts.push(`<option value="__new__" data-next="${next}">` +
                `+ Start a new group — ${next}</option>`);
    }
    sel.innerHTML = opts.join("");
    // Keep the user where they were after issuing, so a run of parts in one
    // group does not silently jump to a new group each time.
    if (keepAssy && [...sel.options].some((o) => o.value === keepAssy)) sel.value = keepAssy;
    else if (!list.length) sel.value = "__new__";
  } catch {
    sel.innerHTML = `<option value="">— could not load —</option>`;
  }
  updatePreview();
}

const pad2 = (n) => String(n).padStart(2, "0");

/** Resolve the assembly dropdown, including the "start a new group" option. */
function currentAssy() {
  const opt = $("#f-assy").selectedOptions[0];
  if (!opt) return "";
  return opt.value === "__new__" ? (opt.dataset.next || "") : opt.value;
}

function currentKind() { return $("#f-kind").value; }

/* One number or a run of them. Bulk is parts only: assemblies get created a
   handful at a time, and the branching to support both would double this for
   a case nobody has. */
let genMode = "one";
const isBulk = () => genMode === "many";

function setGenMode(mode) {
  genMode = mode;
  $$("#genMode button").forEach((b) =>
    b.setAttribute("aria-pressed", b.dataset.mode === mode ? "true" : "false"));
  syncFormShape();
}

function bulkLines() {
  return $("#f-bulk").value.split(/\r?\n/).map((d) => d.trim()).filter(Boolean);
}

function syncFormShape() {
  const kind = isBulk() ? "part" : currentKind();
  if (isBulk() && $("#f-kind").value !== "part") $("#f-kind").value = "part";

  $("#f-kind").disabled = isBulk();
  $("#wrap-desc").classList.toggle("no-display", isBulk());
  $("#wrap-bulk").classList.toggle("no-display", !isBulk());
  $("#f-desc").required = !isBulk();
  $("#wrap-master").style.display = isBulk() ? "none" : "";
  $("#btnIssue").innerHTML = isBulk() ? `${ICON.rows}Generate numbers` : `${ICON.plus}Generate number`;

  // The assembly dropdown is only meaningful for a part, but "make this the
  // master" applies to assemblies too -- that is how a block master (slot 00)
  // gets created.
  $("#wrap-assy").style.visibility = kind === "part" ? "visible" : "hidden";
  $("#masterLabel").textContent = kind === "assembly"
    ? "Master assembly of this block"
    : "Master drawing for this assembly";
  updateBulkCount();
  updatePreview();
}

function updateBulkCount() {
  const el = $("#bulkCount");
  if (!el) return;
  const n = bulkLines().length;
  el.textContent = !isBulk() ? ""
    : n === 0 ? "Nothing pasted yet."
    : `${n} part${n === 1 ? "" : "s"} — issued in one write, in this order.`;
  el.classList.toggle("over", n > 50);
  if (n > 50) el.textContent = `${n} lines — the most in one run is 50.`;
}

let previewToken = 0;
async function updatePreview() {
  const token = ++previewToken;
  const stale = () => token !== previewToken;
  const kind = currentKind();
  const sys = $("#f-system").value;
  const sysDef = STATE.systems[sys];
  const car = STATE.car.code;
  const block = $("#f-block").value, assy = currentAssy();
  const numEl = $("#previewNum"), noteEl = $("#previewNote");
  if (!sysDef) return;

  if (!block) {
    numEl.textContent = "—";
    noteEl.textContent = `No blocks exist for ${sys} yet. An admin or ${sys} lead can add one on the Admin page.`;
    return renderGroupContents(null);
  }

  const scope = kind === "assembly"
    ? { car, system: sys, block, kind: "assembly" }
    : { car, system: sys, block, assy, kind: "part" };

  if (kind === "part" && !assy) {
    numEl.textContent = "—";
    noteEl.textContent = "Pick an assembly group, or start a new one.";
    return renderGroupContents(null);
  }

  try {
    const q = new URLSearchParams({ car, system: sys, block, kind: scope.kind });
    if (scope.assy) q.set("assy", scope.assy);
    const { records } = await api(`/api/records?${q}`);
    if (stale()) return;
    const slotField = kind === "assembly" ? "assy" : "part";
    const used = records.map((r) => r[slotField]).filter((s) => /^\d{2}$/.test(s));
    const highest = used.length ? Math.max(...used.map(Number)) : 0;

    // A group has exactly one master. If slot 00 is taken the API will refuse,
    // so say so here rather than previewing a number that cannot be issued.
    const masterTaken = used.includes("00");
    const cb = $("#f-master");
    cb.disabled = masterTaken;
    if (masterTaken && cb.checked) cb.checked = false;
    $("#masterLabel").style.opacity = masterTaken ? ".5" : "";
    if (masterTaken) {
      const m = records.find((r) => r[slotField] === "00");
      $("#masterLabel").title = `Already exists: ${m ? m.description : "slot 00"}`;
    } else {
      $("#masterLabel").title = "";
    }

    const next = cb.checked ? 0 : highest + 1;

    // Bulk previews the whole run, because "where does this land" is a
    // different question when it is forty numbers.
    if (isBulk()) {
      const n = bulkLines().length;
      const first = highest + 1;
      const last = highest + Math.max(n, 1);
      if (!n) {
        numEl.innerHTML = `${car}-${sys}-${block}${assy}<span class="dim">nn-1A</span>`;
        noteEl.textContent = "Paste some descriptions and the run appears here.";
      } else if (last > 99) {
        numEl.textContent = "not enough room";
        noteEl.textContent = `${n} more would run past slot 99, and numbers are never reused. ` +
          `Start a new assembly group, or split the run.`;
      } else {
        numEl.innerHTML = `${car}-${sys}-${block}${assy}<b>${pad2(first)}</b>` +
          (n > 1 ? `<span class="dim"> … </span>${car}-${sys}-${block}${assy}<b>${pad2(last)}</b>` : "") +
          `<span class="dim">-1A</span>`;
        noteEl.textContent = `${n} number${n === 1 ? "" : "s"}, issued in one write. ` +
          `If a teammate takes a slot while you paste, the whole run shifts up together.`;
      }
      return renderGroupContents(records, kind, block, assy);
    }

    if (next > 99) {
      numEl.textContent = "group full";
      noteEl.textContent = `Slot 99 is used. Numbers are never reused — this needs a new ${kind === "assembly" ? "block" : "assembly"}.`;
    } else {
      const slot = String(next).padStart(2, "0");
      const body = kind === "assembly"
        ? `${car}-${sys}-${esc(sysDef.assembly_prefix)}${block}<b>${slot}</b>`
        : `${car}-${sys}-${block}${assy}<b>${slot}</b>`;
      numEl.innerHTML = `${body}<span class="dim">-1A</span>`;
      noteEl.textContent = cb.checked
        ? "Slot 00 — the master of this group. Only one can exist."
        : (masterTaken
            ? "Confirmed at submit — if someone beats you to it you get the next one. (This group already has a master.)"
            : "Confirmed at submit — if someone beats you to it you get the next one.");
    }
    renderGroupContents(records, kind, block, assy);
  } catch {
    if (stale()) return;
    numEl.textContent = "—";
    noteEl.textContent = "Could not reach the server.";
  }
}

function renderGroupContents(records, kind, block, assy) {
  const el = $("#groupContents");
  if (!records || !records.length) { el.innerHTML = ""; return; }
  el.innerHTML = `<h2>Already in this group</h2>` + recordTable(records);
}

function emptyState(text, hint) {
  return `<div class="empty">${ICON.empty}<div>${esc(text)}` +
    (hint ? `<br><span class="sub2">${hint}</span>` : "") + `</div></div>`;
}

/**
 * The registry table, used by Browse, Search, the Generate group listing, and
 * the drawer's own child list.
 *
 * Two things every row carries:
 *
 *   data-base    -- clicking anywhere that is not itself a control opens the
 *                   record drawer. `.row-open` on the description is the
 *                   keyboard-reachable version of the same thing; a bare
 *                   clickable <tr> is not focusable and cannot be pressed.
 *   data-label   -- the column heading, repeated onto the cell. Below 700px
 *                   `.stack` turns each row into a card and the CSS prints
 *                   these as inline labels, because a six-column table on a
 *                   phone is a horizontal scrollbar with a table behind it.
 *
 * Cells are emitted with no whitespace inside them so an empty one really is
 * :empty, which is what lets the stacked layout drop it label and all.
 */
function recordTable(records) {
  if (!records.length) return emptyState("Nothing here yet.");
  return `<div class="tablewrap stack"><table>
    <thead><tr><th>Number</th><th class="wrap">Description</th><th>Status</th>
      <th>Material</th><th>Process</th><th>Owner</th>
      <th class="shrink"><span class="visually-hidden">Open</span></th></tr></thead>
    <tbody>${records.map((r) => `<tr data-base="${esc(r.base)}">
      <td class="num lead">${numBtn(r.number)}</td>
      <td class="wrap lead"><button type="button" class="row-open" data-open="${esc(r.base)}"
        >${esc(r.description)}</button></td>
      <td data-label="Status"><span class="pill ${esc(r.status)}">${esc(r.status)}</span>${
        r.released ? ` <span class="pill released">rel</span>` : ""}</td>
      <td data-label="Material">${esc(r.material || "")}</td>
      <td data-label="Process">${esc(r.process || "")}</td>
      <td data-label="Owner">${esc((r.owner_email || "").split("@")[0])}</td>
      <td class="rowact" aria-hidden="true">${ICON.chevron}</td>
    </tr>`).join("")}</tbody></table></div>`;
}

/**
 * Opening a row, from anywhere in the app.
 *
 * Delegated from `document` once, so tables rendered later need no wiring and
 * cannot double-bind. The first guard is what keeps this from fighting the
 * copy-number button, the checkboxes, and the admin row controls that all live
 * inside these same rows.
 */
function wireRowOpening() {
  document.addEventListener("click", (e) => {
    const opener = e.target.closest("[data-open], [data-vopen]");
    if (opener) {
      if (opener.dataset.open) openRecord(opener.dataset.open);
      else openVendorPart(opener.dataset.vopen);
      return;
    }
    // Anything that is already a control keeps its own click.
    if (e.target.closest("button, a, input, select, textarea, label")) return;
    const row = e.target.closest("tr[data-base], tr[data-vendor]");
    if (!row) return;
    if (row.dataset.base) openRecord(row.dataset.base);
    else openVendorPart(row.dataset.vendor);
  });
}

function wireGenerate() {
  $("#genMode").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-mode]");
    if (b) setGenMode(b.dataset.mode);
  });
  $("#f-bulk").addEventListener("input", () => { updateBulkCount(); updatePreview(); });
  wireSimilarCheck();
  $("#f-kind").addEventListener("change", syncFormShape);
  $("#f-system").addEventListener("change", onSystemChange);
  $("#f-block").addEventListener("change", onBlockChange);
  $("#f-assy").addEventListener("change", updatePreview);
  $("#f-master").addEventListener("change", updatePreview);
  $("#btnReset").addEventListener("click", () => { $("#genForm").reset(); syncFormShape(); onSystemChange(); });

  $("#genForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#btnIssue");
    const btnHtml = btn.innerHTML;   // holds the icon; textContent would drop it
    btn.disabled = true; btn.textContent = "Generating…";
    if (isBulk()) {
      try { await submitBulk(); }
      finally { btn.disabled = false; btn.innerHTML = btnHtml; }
      return;
    }
    const body = {
      kind: currentKind(),
      system: $("#f-system").value,
      block: $("#f-block").value,
      assy: currentAssy(),
      master: $("#f-master").checked,
      description: $("#f-desc").value.trim(),
      material: $("#f-material").value.trim(),
      process: $("#f-process").value,
      vendor: $("#f-vendor").value.trim(),
      qty_per_car: $("#f-qty").value,
      legacy_ref: $("#f-legacy").value.trim(),
      in_cad: $("#f-incad").checked,
      drawing_done: $("#f-drawing").checked,
      in_cost_report: $("#f-cost").checked,
      notes: $("#f-notes").value.trim(),
    };
    try {
      const { record, attempts } = await api("/api/records", { method: "POST", body });
      $("#issueResult").innerHTML = `<div class="result">
        <div class="rlabel">${ICON.check}Your number</div>
        <div class="num">${esc(record.number)}</div>
        <div class="desc">${esc(record.description)}</div>
        <div class="row mt-4">
          <button class="btn sm" id="btnCopy">${ICON.copy}Copy number</button>
          <span class="text-sm text-muted flex-1 min-220">
            Use it as your CAD filename. Revisions: <code>-1A → -2A</code> before release,
            <code>-3A → -3B</code> after.${attempts > 1
              ? ` <b>${attempts - 1} other member(s) took a number in the same group while you typed — you got the next one.</b>`
              : ""}
          </span>
        </div></div>`;
      LAST_NUMBER = record.number;
      bumpCount("active_records");
      toast(`Issued <b>${esc(record.number)}</b>`, "ok");
      $("#btnCopy").addEventListener("click", async (ev) => {
        const btn = ev.currentTarget;
        if (!(await copyNumber(record.number))) return;
        btn.innerHTML = `${ICON.check}Copied`;
        setTimeout(() => (btn.innerHTML = `${ICON.copy}Copy number`), 1600);
      });
      $("#f-desc").value = ""; $("#f-notes").value = ""; $("#f-legacy").value = "";
      window.scrollTo({ top: 0, behavior: "smooth" });
      // Always rebuild the group list: a new part can create a new group, and
      // the "+ Start a new group" option must advance to the next free number.
      await onBlockChange(body.kind === "part" ? record.assy : undefined);
    } catch (err) {
      $("#issueResult").innerHTML = msg("error", `<b>Not generated.</b><br>${esc(err.message)}`);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } finally {
      btn.disabled = false; btn.innerHTML = btnHtml;
    }
  });
  syncFormShape();
}

/**
 * Issue the pasted run.
 *
 * The result is a list, not a banner, and every number in it is a copy
 * button -- because the next thing that happens to forty fresh numbers is
 * that they get typed into forty CAD filenames, and typing them by hand is
 * how two digits swap places.
 */
async function submitBulk() {
  const lines = bulkLines();
  if (!lines.length) {
    $("#issueResult").innerHTML = msg("warn", "Paste at least one description, one per line.");
    return;
  }
  const body = {
    system: $("#f-system").value,
    block: $("#f-block").value,
    assy: currentAssy(),
    descriptions: lines,
    material: $("#f-material").value.trim(),
    process: $("#f-process").value,
    vendor: $("#f-vendor").value.trim(),
    qty_per_car: $("#f-qty").value,
    in_cad: $("#f-incad").checked,
    drawing_done: $("#f-drawing").checked,
    in_cost_report: $("#f-cost").checked,
    notes: $("#f-notes").value.trim(),
  };
  try {
    const { records, count } = await api("/api/records/bulk", { method: "POST", body });
    const all = records.map((r) => r.number).join("\n");
    $("#issueResult").innerHTML = `<div class="result">
      <div class="rlabel">${ICON.check}${count} number${count === 1 ? "" : "s"} issued</div>
      <div class="bulk-list">${records.map((r) => `<div class="bulk-row">
        ${numBtn(r.number)}<span class="bulk-desc">${esc(r.description)}</span></div>`).join("")}</div>
      <div class="row mt-4">
        <button class="btn sm" id="btnCopyAll">${ICON.copy}Copy all ${count} numbers</button>
        <span class="text-sm text-muted flex-1 min-220">
          In the order you pasted them. They are already in the registry —
          nothing else to press.</span>
      </div></div>`;
    LAST_NUMBER = records[records.length - 1]?.number || LAST_NUMBER;
    bumpCount("active_records", count);
    toast(`Issued <b>${count}</b> numbers`, "ok");
    $("#btnCopyAll").addEventListener("click", async (ev) => {
      const b = ev.currentTarget;
      try {
        await navigator.clipboard.writeText(all);
        toast(`Copied ${count} numbers`, "ok");
        b.innerHTML = `${ICON.check}Copied`;
        setTimeout(() => (b.innerHTML = `${ICON.copy}Copy all ${count} numbers`), 1600);
      } catch { toast("Could not copy — the browser blocked clipboard access.", "error"); }
    });
    $("#f-bulk").value = ""; $("#f-notes").value = "";
    updateBulkCount();
    window.scrollTo({ top: 0, behavior: "smooth" });
    await onBlockChange(body.assy);
  } catch (err) {
    $("#issueResult").innerHTML = msg("error", `<b>Nothing was issued.</b><br>${esc(err.message)}`);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

/* ---------------------------------------------------------------------------
   "Does this already exist?", while the description is still being typed.

   This is the training's rule two, enforced instead of taught. SR-17 put the
   same number on two different parts thirteen times, every one of them
   because nobody searched first. Asking someone to remember to search is a
   plan; showing them the six existing bellcrank plates as they type
   "bellcrank plate" is a control.

   Deliberately a warning and never a block -- two parts genuinely can have
   near-identical names, and an app that refuses to issue a number because it
   pattern-matched a string would be worse than the problem.
   --------------------------------------------------------------------------- */
function wireSimilarCheck() {
  let timer, seq = 0;
  const run = async (q) => {
    const el = $("#similarWarn");
    if (q.trim().length < 4) { el.innerHTML = ""; return; }
    const mine = ++seq;
    try {
      const { records, legacy } = await api(`/api/similar?q=${encodeURIComponent(q)}&limit=4`);
      if (mine !== seq) return;                       // a newer keystroke won
      const hits = [
        ...records.map((r) => ({ n: r.number, d: r.description, tag: `SR-${r.car}` })),
        ...legacy.map((r) => ({ n: r.as_written || r.number, d: r.description, tag: "SR-17 and earlier" })),
      ].slice(0, 5);
      el.innerHTML = !hits.length ? "" : `<div class="similar">
        <div class="similar-head">${ICON.warn}
          <b>${hits.length} part${hits.length === 1 ? "" : "s"} already look like this.</b>
          Check before you issue a new number — a duplicate cannot be taken back.</div>
        ${hits.map((h) => `<div class="similar-row">
          ${numBtn(h.n)}<span class="similar-desc">${esc(h.d)}</span>
          <span class="similar-tag">${esc(h.tag)}</span></div>`).join("")}</div>`;
    } catch { /* the warning is advisory; a failed lookup must not block issuing */ }
  };
  $("#f-desc").addEventListener("input", (e) => {
    clearTimeout(timer);
    const q = e.target.value;
    timer = setTimeout(() => run(q), 260);
  });
}

// --------------------------------------------------------------------- browse
/* A fresh season starts with ~50 empty blocks. Showing them all buries the few
   that have anything in them, so they are hidden until asked for. */
const showEmpty = () => localStorage.getItem("fsae.showEmpty") === "1";

/* The `.stat` tiles existed in the stylesheet but nothing ever rendered them.
   The numbers come from /api/bootstrap, which already counted all four. */
function renderStats() {
  const el = $("#browseStats");
  if (!el || !STATE.car) return;
  const c = STATE.counts || {};
  const tiles = [
    ["Numbers issued", c.active_records || 0, `${STATE.car.name} · active`],
    ["Blocks defined", (STATE.blocks || []).length, "across every subsystem"],
    ["Historical numbers", c.legacy_records || 0, "SR-17 and earlier, searchable"],
    ["Vendor parts", c.vendor_records || 0, "bought, keeping their own number"],
  ];
  el.innerHTML = tiles.map(([label, value, note]) => `<div class="stat">
      <div class="stat-label">${esc(label)}</div>
      <div class="stat-value">${esc(String(value))}</div>
      <div class="stat-note">${esc(note)}</div>
    </div>`).join("");
}

/** Keep the tiles and the sidebar pill honest after a number is issued,
    without spending a second round trip on /api/bootstrap. */
function bumpCount(key, by = 1) {
  STATE.counts = STATE.counts || {};
  STATE.counts[key] = Math.max(0, (STATE.counts[key] || 0) + by);
  // Blank at zero, not "0": `.nav-count:empty` is what hides the pill, and a
  // grey 0 beside Browse reads as a broken count rather than an empty one.
  const pill = key === "active_records" ? $("#countRecords")
             : key === "vendor_records" ? $("#countVendor") : null;
  if (pill) pill.textContent = STATE.counts[key] || "";
  renderStats();
}

async function loadTree() {
  renderStats();
  const el = $("#tree");
  el.innerHTML = `<div class="spinner">Loading…</div>`;
  try {
    const { tree, car_master } = await api("/api/tree");
    const all = showEmpty();
    const counted = tree.map((s) => ({
      ...s,
      blocks: s.blocks.map((b) => ({
        ...b,
        n: b.assemblies.reduce((m, a) => m + a.parts.length + (a.assembly ? 1 : 0), 0),
      })),
    }));
    // The automatic masters are not counted: every subsystem has one from the
    // moment the car exists, so counting them would make an empty subsystem
    // look used and keep all of them on screen.
    const shown = counted
      .map((s) => ({ ...s, total: s.blocks.reduce((n, b) => n + b.n, 0) }))
      .filter((s) => all || s.total > 0);

    // The top of the car's tree, above every subsystem. It has no subsystem of
    // its own (its code is 00), so it would otherwise appear nowhere.
    const root = car_master ? `<div class="tree-root">
        <span class="tree-root-label">Car master</span>
        ${numBtn(car_master.number)}
        <span class="tree-root-desc">${esc(car_master.description)}</span>
      </div>` : "";

    if (!shown.length) {
      el.innerHTML = root + emptyState(
        "No numbers issued yet for " + esc(STATE.car.name) + ".",
        `Head to <b>Generate</b> and make the first one.` +
        (counted.length ? ` Or tick <b>Show empty blocks</b> to see the ${counted.length} subsystems waiting.` : ""));
      return;
    }

    el.innerHTML = root + shown.map((s) => {
      const total = s.total;
      const blocks = all ? s.blocks : s.blocks.filter((b) => b.n > 0);
      const hiddenN = s.blocks.length - blocks.length;
      return `<details ${total ? "open" : ""}>
        <summary>${ICON.chevron.replace("<svg", '<svg class="chev"')}
          <span class="code">${esc(s.system.code)}</span> ${esc(s.system.name)}
          <span class="count">${total} number${total === 1 ? "" : "s"}</span></summary>
        <div class="inner">
          ${s.master ? `<div class="asy"><div class="head">${numBtn(s.master.number)} — ${esc(s.master.description)}
            <span class="pill auto">automatic</span></div></div>` : ""}
          ${blocks.map((b) => {
            const n = b.n;
            return `<details class="blk" ${n ? "open" : ""}><summary>
              ${ICON.chevron.replace("<svg", '<svg class="chev"')}
              <span class="code">${esc(b.block)}</span> ${esc(b.name)}
              <span class="count">${n}</span></summary>
              <div class="inner">${
                b.assemblies.length ? b.assemblies.map((a) => `
                  <div class="asy">
                    <div class="head">${a.assembly
                      ? numBtn(a.assembly.number) + " — " + esc(a.assembly.description)
                      : "assembly " + esc(a.assy) + " (no assembly record)"}</div>
                    ${a.parts.length ? recordTable(a.parts)
                      : `<div class="empty inline">${ICON.empty}No parts yet.</div>`}
                  </div>`).join("")
                : `<div class="empty inline">${ICON.empty}Nothing issued in this block yet.</div>`}</div>
            </details>`;
          }).join("") || `<div class="empty inline">${ICON.empty}No blocks defined.</div>`}
          ${hiddenN ? `<p class="text-xs text-faint mt-2 mb-0">
            ${hiddenN} empty block${hiddenN === 1 ? "" : "s"} hidden.</p>` : ""}
        </div></details>`;
    }).join("");
    const skipped = counted.length - shown.length;
    if (skipped > 0) {
      el.insertAdjacentHTML("beforeend",
        `<p class="text-sm text-faint mt-4">
          ${skipped} subsystem${skipped === 1 ? "" : "s"} with no numbers yet ${skipped === 1 ? "is" : "are"} hidden.
          Tick <b>Show empty blocks</b> to see them.</p>`);
    }
  } catch (e) { el.innerHTML = msg("error", esc(e.message)); }
}
const emptyToggle = $("#showEmpty");
if (emptyToggle) {
  emptyToggle.checked = showEmpty();
  emptyToggle.addEventListener("change", (e) => {
    localStorage.setItem("fsae.showEmpty", e.target.checked ? "1" : "0");
    loadTree();
  });
}
$("#btnExpandAll").addEventListener("click", () => $$("#tree details").forEach((d) => (d.open = true)));
$("#btnCollapseAll").addEventListener("click", () => $$("#tree details").forEach((d) => (d.open = false)));

// --------------------------------------------------------------------- search
/* An empty search page used to be a lone box on an acre of grey. These are the
   searches that actually get typed, so they are offered as one tap each. */
const SEARCH_EXAMPLES = ["bellcrank", "upright", "tophat", "wing", "McMaster", "SR17", "17-SU"];

function renderSearchIntro() {
  $("#searchIntro").innerHTML = `<div class="empty boxed">
      ${ICON.search}
      <div>Search by description, by number, or by any fragment of one.
        <br><span class="sub2">Three registries at once — ${esc(STATE.car.name)},
        every historical number, and vendor parts. Name a car (<b>SR17</b>) or pick one
        to see just that car.</span></div>
      <div class="chips mt-3">${SEARCH_EXAMPLES.map((q) =>
        `<button type="button" class="chip" data-q="${esc(q)}">${esc(q)}</button>`).join("")}</div>
    </div>`;
}

function wireSearch() {
  let t;
  const box = $("#searchBox");
  const clear = $("#searchClear");
  const car = $("#searchCar");
  car.innerHTML = `<option value="">All cars</option>` + (STATE.cars || [])
    .map((c) => `<option value="${esc(c.code)}">${esc(c.name)}</option>`).join("");

  const onQuery = (q, immediate) => {
    clearTimeout(t);
    clear.classList.toggle("no-display", !q);
    // A picked car is a complete search on its own: "everything on SR-17".
    if (q.length < 2 && !car.value) {
      searchSeq++;                     // whatever is still in flight is moot
      $("#searchResults").innerHTML = "";
      $("#searchResults").classList.remove("dimmed");
      renderSearchIntro();
      return;
    }
    $("#searchIntro").innerHTML = "";
    // Say straight away that the page is about to change. Otherwise the old
    // results sit there looking current until the new ones land, which reads
    // as "search did nothing".
    $("#searchResults").classList.add("dimmed");
    t = setTimeout(() => runSearch(q.length < 2 ? "" : q), immediate ? 0 : 220);
  };

  box.addEventListener("input", (e) => onQuery(e.target.value.trim()));
  car.addEventListener("change", () => onQuery(box.value.trim(), true));
  // Clearing means starting over, the car included.
  clear.addEventListener("click", () => { box.value = ""; car.value = ""; onQuery(""); box.focus(); });

  // Example chips fill the box and run straight away.
  $("#searchIntro").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip[data-q]");
    if (!chip) return;
    box.value = chip.dataset.q;
    onQuery(chip.dataset.q, true);
    box.focus();
  });

  // Escape clears rather than closing anything -- there is nothing to close.
  box.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && box.value) { e.stopPropagation(); box.value = ""; onQuery(""); }
  });

  renderSearchIntro();
}

/** Focus the Search page's own box, wherever the user currently is. */
function focusSearch(prefill) {
  show("search");
  const box = $("#searchBox");
  if (prefill !== undefined) {
    box.value = prefill;
    box.dispatchEvent(new Event("input", { bubbles: true }));
  }
  box.focus();
  box.select();
}

/* Every search bumps this, and a response only paints if it is still the
   latest. Without it a slow reply to "be" could land after the reply to
   "bellcrank" and replace the right results with the wrong ones. */
let searchSeq = 0;

async function runSearch(q) {
  const mine = ++searchSeq;
  const el = $("#searchResults");
  const car = $("#searchCar");
  if (!el.innerHTML.trim()) el.innerHTML = `<div class="spinner">Searching…</div>`;
  el.classList.add("dimmed");
  el.setAttribute("aria-busy", "true");
  try {
    const params = new URLSearchParams({ q });
    if (car.value) params.set("car", car.value);
    const res = await api(`/api/search?${params}`);
    if (mine !== searchSeq) return;
    const { records, legacy, vendor } = res;
    // "SR17" typed in the box is a car filter too; show it where the filter lives.
    if (res.car && car.value !== res.car && [...car.options].some((o) => o.value === res.car)) {
      car.value = res.car;
    }
    const carName = res.car ? `SR-${res.car}` : "";
    const total = records.length + legacy.length + vendor.length;
    const words = splitWords(q);
    const regCars = [...new Set(records.map((r) => r.car))];
    const regLabel = regCars.length === 1 ? `SR-${regCars[0]}` : "the registry";
    const capped = [records, legacy, vendor].some((list) => res.limit && list.length >= res.limit);
    el.innerHTML = `
      <div class="result-summary">
        <span>${words
          ? `<b>${total}</b> match${total === 1 ? "" : "es"} for “${esc(words)}”${carName ? ` on ${esc(carName)}` : ""}`
          : `<b>${total}</b> number${total === 1 ? "" : "s"} on ${esc(carName)}`}</span>
        <span class="text-faint">${records.length} in ${esc(regLabel)} ·
          ${legacy.length} historical · ${vendor.length} vendor</span>
      </div>
      ${capped ? msg("info", `Showing the first ${res.limit} of each. Add a word to narrow it down.`) : ""}
      ${total === 0 ? emptyState(words ? `Nothing matches “${words}”${carName ? ` on ${carName}` : ""}.`
                                       : `Nothing is numbered on ${carName} yet.`,
          words ? "Try a shorter fragment — searching <b>crank</b> finds <b>bellcrank</b>." : "") : ""}
      ${records.length ? `<h2>${esc(regLabel)} — ${records.length}</h2>${recordTable(records)}` : ""}
      ${legacy.length ? `<h2>Historical (SR-17 and earlier) — ${legacy.length}</h2>
        <div class="tablewrap stack"><table>
          <thead><tr><th>Number</th><th class="wrap">Description</th><th>Car</th><th>Kind</th><th class="wrap">Note</th></tr></thead>
          <tbody>${legacy.map((r) => `<tr>
            <td class="num lead">${numBtn(r.as_written || r.number)}</td>
            <td class="wrap lead">${esc(r.description)}</td>
            <td data-label="Car">${esc(r.car ? "SR-" + r.car : "")}</td>
            <td data-label="Kind">${esc(r.kind)}</td>
            <td class="wrap" data-label="Note">${r.collision_note
              ? `<span class="pill void">reused</span> ${esc(r.collision_note)}` : ""}</td>
          </tr>`).join("")}</tbody></table></div>` : ""}
      ${vendor.length ? `<h2>Vendor parts — ${vendor.length}</h2>
        <div class="tablewrap stack"><table>
          <thead><tr><th>Number</th><th class="wrap">Description</th><th>Vendor</th><th>Used on</th>
            <th class="shrink"><span class="visually-hidden">Open</span></th></tr></thead>
          <tbody>${vendor.map((r) => `<tr data-vendor="${esc(r.number)}">
            <td class="num lead">${numBtn(r.number)}</td>
            <td class="wrap lead"><button type="button" class="row-open" data-vopen="${esc(r.number)}"
              >${esc(r.description)}</button></td>
            <td data-label="Vendor">${esc(r.acronym)}</td>
            <td data-label="Used on">${esc([r.car && `SR-${r.car}`, r.system].filter(Boolean).join(" · "))}</td>
            <td class="rowact" aria-hidden="true">${ICON.chevron}</td></tr>`).join("")}
          </tbody></table></div>` : ""}`;
  } catch (e) {
    if (mine !== searchSeq) return;
    el.innerHTML = msg("error", esc(e.message));
  } finally {
    if (mine === searchSeq) { el.classList.remove("dimmed"); el.removeAttribute("aria-busy"); }
  }
}

/** What was typed, minus the car -- the server's splitCarQuery(), for display. */
const splitWords = (q) =>
  String(q || "").replace(/(?<![a-z0-9])sr[\s-]?\d{2}(?!\d)/i, " ").replace(/\s+/g, " ").trim();

// -------------------------------------------------------------- vendor parts
/* Refetched every time the Vendor tab is shown, not once at boot. A vendor
   added on the Admin page has to be selectable here without a page reload --
   otherwise "add it on the Admin page first" sends people somewhere that
   appears not to have worked. */
async function fillVendorOptions() {
  const sel = $("#v-acronym");
  const keep = sel.value;
  const { vendors } = await api("/api/vendors");
  sel.innerHTML = vendors
    .map((v) => `<option value="${esc(v.acronym)}">${esc(v.acronym)} — ${esc(v.name)}</option>`).join("");
  if (keep && [...sel.options].some((o) => o.value === keep)) sel.value = keep;
}

/** Every live subsystem, not just the ones you can number in: a bolt bought
    for somebody else's subsystem is still worth recording against it. */
function fillVendorSystems() {
  const sel = $("#v-system");
  const keep = sel.value;
  sel.innerHTML = `<option value="">—</option>` + Object.values(STATE.systems)
    .map((s) => `<option value="${esc(s.code)}">${esc(s.code)} — ${esc(s.name)}</option>`).join("");
  const mine = (STATE.user.subsystems || [])[0];
  sel.value = [keep, mine].find((c) => c && STATE.systems[c]) || "";
}

async function wireVendorForm() {
  fillVendorSystems();
  await fillVendorOptions();
  const pv = () => {
    const mod = $("#v-modified").checked ? "SR-" : "";
    $("#v-preview").textContent = `${mod}${$("#v-acronym").value}-${$("#v-pn").value || "…"}`;
  };
  ["#v-acronym", "#v-pn", "#v-modified"].forEach((s) =>
    $(s).addEventListener("input", pv));
  $("#v-modified").addEventListener("change", pv);
  pv();

  $("#vendorForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const { vendor_part } = await api("/api/vendor-parts", {
        method: "POST",
        body: {
          acronym: $("#v-acronym").value, vendor_pn: $("#v-pn").value.trim(),
          description: $("#v-desc").value.trim(), modified: $("#v-modified").checked,
          system: $("#v-system").value,
        },
      });
      $("#vendorResult").innerHTML =
        `<div class="result"><div class="rlabel">Registered</div>
          <div class="num">${esc(vendor_part.number)}</div>
          <div class="desc">${esc(vendor_part.description)}</div></div>`;
      $("#v-pn").value = ""; $("#v-desc").value = ""; pv();
      bumpCount("vendor_records");
      toast(`Registered <b>${esc(vendor_part.number)}</b>`, "ok");
      loadVendorParts();
    } catch (err) {
      $("#vendorResult").innerHTML = msg("error", esc(err.message));
    }
  });
}

async function loadVendorParts() {
  fillVendorOptions().catch(() => {});   // advisory; the list below still renders
  try {
    const { vendor_parts } = await api("/api/vendor-parts");
    $("#vendorList").innerHTML = vendor_parts.length
      ? `<div class="tablewrap stack"><table>
          <thead><tr><th>Number</th><th class="wrap">Description</th><th>Vendor</th>
            <th>Used on</th><th>Qty</th><th>Modified</th><th>Added by</th>
            <th class="shrink"><span class="visually-hidden">Open</span></th></tr></thead>
          <tbody>${vendor_parts.map((r) => `<tr data-vendor="${esc(r.number)}">
            <td class="num lead">${numBtn(r.number)}</td>
            <td class="wrap lead"><button type="button" class="row-open" data-vopen="${esc(r.number)}"
              >${esc(r.description)}</button></td>
            <td data-label="Vendor">${esc(r.acronym)}</td>
            <td data-label="Used on">${esc([r.car && `SR-${r.car}`, r.system].filter(Boolean).join(" · "))}</td>
            <td data-label="Qty per car">${esc(r.qty_per_car ?? "")}</td>
            <td data-label="Modified">${r.modified ? "yes" : ""}</td>
            <td data-label="Added by">${esc((r.owner_email || "").split("@")[0])}</td>
            <td class="rowact" aria-hidden="true">${ICON.chevron}</td></tr>`).join("")}
          </tbody></table></div>`
      : emptyState("No vendor parts registered yet.",
          "Bought parts keep the vendor's own number — add the first one above.");
  } catch (e) { $("#vendorList").innerHTML = msg("error", esc(e.message)); }
}

// ---------------------------------------------------------------------- admin

/* Mirrors canEditSystem() in src/auth.js. The server still decides; this only
   decides which controls are worth rendering. */
const canEditSystemHere = (system) =>
  STATE.user.role === "admin" ||
  (STATE.user.role === "lead" && (STATE.user.subsystems || []).includes(String(system).toUpperCase()));

const AUDIT_PILL = { void: "void", delete: "void", update: "released", admin: "invited" };

/**
 * A long reference table, folded away on a phone.
 *
 * Stacking a table into cards trades sideways scrolling for downward
 * scrolling, and on the Admin page that trade goes badly: 53 blocks plus 100
 * audit entries is a seven-thousand-pixel page, and the two things an admin
 * actually came to do — add a block, change a role — are buried at the top of
 * it. Wide screens still get everything open, because there the table is
 * compact enough to skim.
 */
const narrow = () => window.matchMedia("(max-width: 700px)").matches;

const fold = (label, body) => `<details class="fold" ${narrow() ? "" : "open"}>
    <summary>${ICON.chevron.replace("<svg", '<svg class="chev"')}<span>${esc(label)}</span></summary>
    <div class="fold-body">${body}</div>
  </details>`;

async function loadAdmin() {
  const el = $("#adminBody");
  const isAdmin = STATE.user.role === "admin";
  const isLead = STATE.user.role === "lead";
  const anyLead = isAdmin || isLead;
  if (!isAdmin && !isLead) {
    el.innerHTML = msg("info",
      `You are signed in as a <b>member</b>, which is enough to generate part numbers.
       Anyone with an @${esc(STATE.allowed_domain || "sjsu.edu")} account has the same access.
       Adding blocks and changing roles needs a lead or admin.`);
    return;
  }
  el.innerHTML = `<div class="spinner">Loading…</div>`;
  try {
    const [{ members }, { audit }, { tree }, { deleted }, { vendors }] = await Promise.all([
      api("/api/members"), api("/api/audit?limit=100"),
      api("/api/tree"), api("/api/deleted?limit=100"), api("/api/vendors"),
    ]);
    // How many numbers each block holds. A block that holds any cannot be
    // deleted -- 18-EV-0103xx reads "block 01" whether or not a row still says
    // what block 01 was, so dropping it would orphan every number in it.
    const vendorUse = {};
    const blockUse = {};
    for (const sys of tree) {
      for (const b of sys.blocks) {
        blockUse[`${sys.system.code}/${b.block}`] =
          b.assemblies.reduce((n, a) => n + a.parts.length + (a.assembly ? 1 : 0), 0);
      }
    }
    for (const vp of (await api("/api/vendor-parts")).vendor_parts) {
      vendorUse[vp.acronym] = (vendorUse[vp.acronym] || 0) + 1;
    }
    el.innerHTML = `
${isAdmin ? `<div class="card">
        <h2 class="mt-0">Access</h2>
        ${msg("info", `<b>Anyone with an @${esc(STATE.allowed_domain || "sjsu.edu")} Google account can sign in right now.</b><br>
          No invite needed — a new team member just opens the link and signs in. They are enrolled
          automatically as a <b>member</b> and pick their subteam during the intro, which is where
          they can then generate numbers.`)}

        <h3 class="mt-6">Pre-assign a role — optional</h3>
        <p class="sub">You never need to add anyone here to give them access. Use it only to make
          someone a <b>lead</b> or <b>admin</b> before their first sign-in. Paste one address or
          many (commas, spaces, or new lines).</p>
        <form id="inviteForm">
          <label for="i-emails">Email addresses</label>
          <textarea id="i-emails" placeholder="jane.doe@sjsu.edu, john.smith@sjsu.edu"></textarea>
          <div class="row mt-3">
            <div class="field"><label for="i-role">Role</label>
              <select id="i-role"><option value="member">member</option>
                <option value="lead">lead</option><option value="admin">admin</option></select></div>
            <div class="field"><label for="i-subs">Subteam <span class="hint">optional</span></label>
              <input type="text" id="i-subs" class="mono w-140" placeholder="SU"></div>
            <span class="spacer"></span>
            <button class="btn end-align" type="submit">Save role</button>
          </div>
        </form>
        <div id="inviteResult"></div>
      </div>` : ""}

      <div class="card">
        <h2 class="mt-0">People</h2>
        ${isAdmin ? `<p class="sub">Everyone who has signed in, plus anyone given a role ahead of time.
          <b>Subteam</b> is where a member can generate numbers. They pick it once, during the intro;
          after that only an admin can change it here. For a lead it is the subteams they lead.
          Use the codes, e.g. <code>SU</code> or <code>AA,FR</code>.
          <b>Remove</b> blocks someone who has left the team and ends their live sessions
          immediately; their audit trail is kept.</p>` : ""}
        <div class="tablewrap stack"><table>
          <thead><tr><th>Email</th>
            <th>Status <button type="button" class="info" aria-label="What is this?" data-tip="<b>invited</b> &mdash; added, has not signed in yet.<br><b>active</b> &mdash; has signed in.<br><b>disabled</b> &mdash; blocked; their live sessions were ended immediately. Their audit trail is kept."></button></th>
            <th>Role <button type="button" class="info" aria-label="What is this?" data-tip="<b>member</b> generates numbers in their own subteam (plus Jigs &amp; Tooling and Miscellaneous) and edits their own records.<br><b>lead</b> can generate in any subsystem, and adds blocks and voids numbers in the subteams they lead.<br><b>admin</b> can do everything, including managing this roster."></button></th>
            <th>Subteam <button type="button" class="info" aria-label="What is this?" data-tip="For a <b>member</b>: the subteam they can generate numbers in, e.g. <code>SU</code>.<br><br>For a <b>lead</b>: the subteams they lead, comma-separated, e.g. <code>AA,FR</code>.<br><br>Codes are listed on the Reference tab."></button></th>
            <th>Trained <button type="button" class="info" aria-label="What is this?" data-tip="Whether they have finished the first-run intro. Until they do, the app refuses to issue them a part number.<br><br><b>Re-run</b> puts somebody back through it — useful if they were clicking Next without reading."></button></th>
            <th>Last seen</th>${isAdmin ? "<th></th>" : ""}</tr></thead>
          <tbody>${members.map((m) => `<tr data-email="${esc(m.email)}">
            <td class="lead">${esc(m.email)}</td>
            <td data-label="Status"><span class="pill ${m.status === "active" ? "active" : m.status === "disabled" ? "void" : "superseded"}">${esc(m.status || "active")}</span></td>
            <td data-label="Role">${isAdmin ? `<select class="m-role" aria-label="Role">${["member", "lead", "admin"].map((r) =>
              `<option ${r === m.role ? "selected" : ""}>${r}</option>`).join("")}</select>` : esc(m.role)}</td>
            <td data-label="Subteam">${isAdmin ? `<input type="text" class="m-subs mono w-120" aria-label="Subteam for ${esc(m.email)}" value="${esc(m.subsystems || "")}" placeholder="SU">` : esc(m.subsystems || "")}</td>
            <td data-label="Trained">${m.onboarded_at
              ? `<span class="pill active">done</span>`
              : `<span class="pill invited">not yet</span>`}</td>
            <td class="tiny faint" data-label="Last seen">${esc(m.last_seen || (m.invited_at ? "invited " + m.invited_at : ""))}</td>
            ${isAdmin ? `<td><div class="row tight nowrap">
              <button class="btn ghost sm m-save">Save</button>
              ${m.onboarded_at ? `<button class="btn ghost sm m-retrain">Re-run intro</button>` : ""}
              <button class="btn ghost sm m-toggle">${m.status === "disabled" ? "Restore" : "Remove"}</button>
            </div></td>` : ""}
          </tr>`).join("")}</tbody></table></div>
        <div id="memberResult"></div>
      </div>

      <div class="card">
        <h2 class="mt-0">Add a block</h2>
        <p class="sub">A block is an area of a subsystem — “Front Wing”, “Cooling”. The number is assigned in order.</p>
        <form id="blockForm" class="grid three">
          <div><label for="b-system">Subsystem</label><select id="b-system">${
            Object.values(STATE.systems).map((s) =>
              `<option value="${esc(s.code)}">${esc(s.code)} — ${esc(s.name)}</option>`).join("")}</select></div>
          <div><label for="b-name">Block name
            <button type="button" class="info" aria-label="What is this?" data-tip="Name the area of the car this covers &mdash; &ldquo;Rear Wing&rdquo;, &ldquo;Cooling&rdquo;. The two-digit block number is assigned in order automatically."></button>
          </label><input type="text" id="b-name" placeholder="Rear Wing" required></div>
          <div class="end-align"><button class="btn" type="submit">Add block</button></div>
        </form>
        <div id="blockResult"></div>
      </div>

      <div class="card">
        <h2 class="mt-0">Vendors</h2>
        <p class="sub">The acronym at the front of every bought part's number —
          <code>MMC-94900A029</code>. It is the vendor's identity in the registry, so it is set
          once and never edited; the name beside it can change freely. Anyone registering a part
          from a vendor that is not on this list was previously stuck.</p>
        <form id="vendorAddForm" class="grid three">
          <div><label for="ven-acronym">Acronym</label>
            <input type="text" id="ven-acronym" class="mono" maxlength="8" placeholder="IGUS" required></div>
          <div><label for="ven-name">Vendor name</label>
            <input type="text" id="ven-name" placeholder="igus Inc." required></div>
          <div class="end-align"><button class="btn" type="submit">Add vendor</button></div>
        </form>
        <div id="vendorAddResult"></div>
        ${fold(`${vendors.length} vendors`, `<div class="tablewrap stack"><table>
          <thead><tr><th>Acronym</th><th class="wrap">Name</th><th>Parts</th><th></th></tr></thead>
          <tbody>${vendors.map((v) => `<tr data-acronym="${esc(v.acronym)}">
            <td class="num lead">${esc(v.acronym)}</td>
            <td class="wrap" data-label="Name"><input type="text" class="ven-rename" aria-label="Name for ${esc(v.acronym)}" value="${esc(v.name)}"></td>
            <td data-label="Parts">${vendorUse[v.acronym] || `<span class="faint">none</span>`}</td>
            <td><div class="row tight nowrap">
              <button type="button" class="btn ghost sm ven-save">Save</button>
              <button type="button" class="btn ghost sm ven-del" ${vendorUse[v.acronym] ? "disabled" : ""}
                title="${vendorUse[v.acronym] ? `On ${vendorUse[v.acronym]} registered part(s)` : "Delete this unused vendor"}"
                >${ICON.trash}</button>
            </div></td>
          </tr>`).join("")}</tbody></table></div>`)}
        <div id="vendorRowResult"></div>
      </div>

      <div class="card">
        <h2 class="mt-0">Backups</h2>
        <p class="sub">A snapshot is written to Cloudflare KV every night at 09:00 UTC, and the
          last ${esc(String(8))} are kept. That protects against a bad write; it does not protect
          against losing the account. <b>Download one now and again</b> — it is the only copy that
          lives somewhere Cloudflare does not.</p>
        <p class="sub mb-0">Historical numbers are deliberately left out: all 613 rows regenerate
          from <code>migrations/0003_seed_legacy.sql</code>, which is in git.</p>
        <div class="row mt-4">
          <a class="btn ghost" href="/api/backup.json" download>${ICON.download}Download a full backup</a>
          <button type="button" class="btn ghost" id="btnHousekeeping">${ICON.clock}Run tonight's job now</button>
        </div>
        <div id="housekeepingResult"></div>
      </div>

      <div class="card">
        <h2 class="mt-0">Block map</h2>
        <p class="sub">Rename a block whenever you like — the numbers already issued under it do not
          change. A block can only be <b>deleted</b> while it is empty: once numbers exist,
          <code>${STATE.car.code}-XX-01nnnn</code> means &ldquo;block 01&rdquo; forever, and removing
          the row that says what block 01 was leaves those numbers unexplainable.</p>
        ${fold(`${STATE.blocks.filter((b) => b.car === STATE.car.code).length} blocks`,
        `<div class="tablewrap stack"><table>
          <thead><tr><th>Subsystem</th><th>Block</th><th class="wrap">Name</th><th>Numbers</th>
            <th>Assembly numbers</th><th>Part numbers</th>${anyLead ? "<th></th>" : ""}</tr></thead>
          <tbody>${STATE.blocks.filter((b) => b.car === STATE.car.code).map((b) => {
            const s = STATE.systems[b.system] || {};
            const used = blockUse[`${b.system}/${b.block}`] || 0;
            const mine = canEditSystemHere(b.system);
            return `<tr data-block="${esc(b.block)}" data-system="${esc(b.system)}">
              <td class="lead">${esc(b.system)}</td>
              <td class="num lead" data-label="Block">${esc(b.block)}</td>
              <td class="wrap" data-label="Name">${mine
                ? `<input type="text" class="b-name" aria-label="Block name for ${esc(b.system)} ${esc(b.block)}" value="${esc(b.name)}">`
                : esc(b.name)}</td>
              <td data-label="Numbers">${used || `<span class="faint">empty</span>`}</td>
              <td class="num" data-label="Assembly numbers">${STATE.car.code}-${esc(b.system)}-${esc(s.assembly_prefix)}${esc(b.block)}<span class="faint">nn</span></td>
              <td class="num" data-label="Part numbers">${STATE.car.code}-${esc(b.system)}-${esc(b.block)}<span class="faint">nnnn</span></td>
              ${anyLead ? `<td>${mine ? `<div class="row tight nowrap">
                <button type="button" class="btn ghost sm b-save">Save</button>
                <button type="button" class="btn ghost sm b-del" ${used ? "disabled" : ""}
                  title="${used ? `Holds ${used} number${used === 1 ? "" : "s"}` : "Delete this empty block"}"
                  >${ICON.trash}</button>
              </div>` : ""}</td>` : ""}</tr>`;
          }).join("")}</tbody></table></div>`)}
        <div id="blockMapResult"></div>
      </div>

      <div class="card">
        <h2 class="mt-0">Deleted numbers</h2>
        <p class="sub">Records that were removed from the registry. Their numbers are
          <b>still burned</b> — the generator skips them forever, which is why the sequence has
          gaps. This is the only place left that says what they used to be.</p>
        ${deleted.length ? fold(`${deleted.length} deleted`, `<div class="tablewrap stack"><table>
          <thead><tr><th>Number</th><th class="wrap">Was</th><th>Deleted by</th><th>When</th><th class="wrap">Reason</th></tr></thead>
          <tbody>${deleted.map((d) => `<tr>
            <td class="num lead">${numBtn(d.number)}</td>
            <td class="wrap lead">${esc(d.description)}</td>
            <td data-label="Deleted by">${esc((d.deleted_by || "").split("@")[0])}</td>
            <td class="tiny" data-label="When">${esc(d.deleted_at)}</td>
            <td class="wrap tiny faint" data-label="Reason">${esc(d.reason || "")}</td>
          </tr>`).join("")}</tbody></table></div>`)
        : emptyState("Nothing has been deleted.", "Numbers that were issued by mistake end up here.")}
      </div>

      <div class="card">
        <h2 class="mt-0">Audit trail</h2>
        <p class="sub">Every number issued, edited, revised, released, voided, or deleted — and by whom.</p>
        ${fold(`${audit.length} entries`, `<div class="tablewrap stack"><table>
          <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th class="wrap">Detail</th></tr></thead>
          <tbody>${audit.map((a) => `<tr>
            <td class="tiny lead">${esc(a.at)}</td>
            <td class="lead">${esc((a.actor || "").split("@")[0])}</td>
            <td data-label="Action"><span class="pill ${AUDIT_PILL[a.action] || "active"}">${esc(a.action)}</span></td>
            <td class="num" data-label="Target">${esc(a.target || "")}</td>
            <td class="wrap tiny faint" data-label="Detail">${esc((a.detail || "").slice(0, 160))}</td>
          </tr>`).join("")}</tbody></table></div>`)}
      </div>`;

    $("#blockForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const r = await api("/api/blocks", {
          method: "POST",
          body: { system: $("#b-system").value, name: $("#b-name").value.trim() },
        });
        STATE = await api("/api/bootstrap");
        $("#blockResult").innerHTML = msg("info",
          `Added block <b>${esc(r.block.block)}</b> — ${esc(r.block.name)} to ${esc(r.block.system)}.`);
        $("#b-name").value = "";
        fillSystems(); loadAdmin();
      } catch (err) { $("#blockResult").innerHTML = msg("error", esc(err.message)); }
    });

    $("#btnHousekeeping").addEventListener("click", async (e) => {
      const b = e.currentTarget;
      const html = b.innerHTML;
      b.disabled = true; b.textContent = "Running…";
      try {
        const r = await api("/api/housekeeping", { method: "POST", body: {} });
        $("#housekeepingResult").innerHTML = msg("info",
          `${esc(r.note)}<br>Pruned <b>${r.pruned_sessions}</b> expired session(s) and
           <b>${r.pruned_audit}</b> audit row(s).`);
      } catch (err) {
        $("#housekeepingResult").innerHTML = msg("error", esc(err.message));
      } finally { b.disabled = false; b.innerHTML = html; }
    });

    $("#vendorAddForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const { vendor } = await api("/api/vendors", {
          method: "POST",
          body: { acronym: $("#ven-acronym").value, name: $("#ven-name").value },
        });
        $("#vendorAddResult").innerHTML = msg("info",
          `Added <b>${esc(vendor.acronym)}</b> — ${esc(vendor.name)}. Parts from them now register
           as <code>${esc(vendor.acronym)}-…</code>.`);
        $("#ven-acronym").value = ""; $("#ven-name").value = "";
        loadAdmin();
      } catch (err) { $("#vendorAddResult").innerHTML = msg("error", esc(err.message)); }
    });

    $$(".ven-save").forEach((btn) => btn.addEventListener("click", async (e) => {
      const tr = e.target.closest("tr");
      try {
        await api("/api/vendors", {
          method: "PATCH",
          body: { acronym: tr.dataset.acronym, name: $(".ven-rename", tr).value.trim() },
        });
        $("#vendorRowResult").innerHTML = msg("info", `Renamed ${esc(tr.dataset.acronym)}.`);
      } catch (err) { $("#vendorRowResult").innerHTML = msg("error", esc(err.message)); }
    }));

    $$(".ven-del").forEach((btn) => btn.addEventListener("click", async (e) => {
      const tr = e.target.closest("tr");
      const acronym = tr.dataset.acronym;
      const done = await openConfirm({
        title: "Delete this vendor?",
        tone: "danger", icon: "trash",
        desc: `${acronym} is removed from the list of vendors parts can be registered against.`,
        target: `<span class="mono">${esc(acronym)}</span>` +
                `<span class="modal-target-desc">${esc($(".ven-rename", tr).value)}</span>`,
        warn: `Nothing is registered against it, so no numbers are affected. It can be added
               again at any time.`,
        reason: "none", phrase: CONFIRM_PHRASE, confirmLabel: "Delete vendor",
        run: () => api("/api/vendors", {
          method: "DELETE", body: { acronym, confirm: CONFIRM_PHRASE },
        }),
      });
      if (done) { toast(`Deleted <b>${esc(acronym)}</b>`, "ok"); loadAdmin(); }
    }));

    $$(".m-retrain").forEach((btn) => btn.addEventListener("click", async (e) => {
      const tr = e.target.closest("tr");
      const email = tr.dataset.email;
      const done = await openConfirm({
        title: "Send them through the intro again?",
        tone: "warn", icon: "history",
        desc: "They will see the training the next time they load the app, and cannot issue a number until they finish it.",
        target: `<span class="mono">${esc(email)}</span>`,
        reason: "none", confirmLabel: "Re-run the intro",
        run: () => api("/api/members", { method: "PATCH", body: { email, onboarded: false } }),
      });
      if (done) { toast(`${esc(email)} will retake the intro`, "ok"); loadAdmin(); }
    }));

    $$(".b-save").forEach((btn) => btn.addEventListener("click", async (e) => {
      const tr = e.target.closest("tr");
      const name = $(".b-name", tr).value.trim();
      try {
        await api("/api/blocks", {
          method: "PATCH",
          body: { car: STATE.car.code, system: tr.dataset.system, block: tr.dataset.block, name },
        });
        STATE = await api("/api/bootstrap");
        $("#blockMapResult").innerHTML = msg("info",
          `Renamed block <b>${esc(tr.dataset.block)}</b> to \u201C${esc(name)}\u201D.`);
        fillSystems();
      } catch (err) { $("#blockMapResult").innerHTML = msg("error", esc(err.message)); }
    }));

    $$(".b-del").forEach((btn) => btn.addEventListener("click", async (e) => {
      const tr = e.target.closest("tr");
      const system = tr.dataset.system, block = tr.dataset.block;
      const name = $(".b-name", tr)?.value.trim() || "";
      const done = await openConfirm({
        title: "Delete this block?",
        tone: "danger", icon: "trash",
        desc: `Block ${block} is removed from ${system}. Nothing has been numbered in it.`,
        target: `<span class="mono">${esc(system)} \u00B7 ${esc(block)}</span>` +
                `<span class="modal-target-desc">${esc(name)}</span>`,
        warn: `Block <b>${esc(block)}</b> can be created again later, but it will be a new,
               empty block \u2014 the two-digit slot is not reserved for you in the meantime.`,
        reason: "none",
        phrase: CONFIRM_PHRASE,
        confirmLabel: "Delete block",
        run: () => api("/api/blocks", {
          method: "DELETE",
          body: { car: STATE.car.code, system, block, confirm: CONFIRM_PHRASE },
        }),
      });
      if (done) {
        toast(`Deleted block <b>${esc(block)}</b>`, "ok");
        STATE = await api("/api/bootstrap");
        fillSystems();
        loadAdmin();
      }
    }));

    const inviteForm = $("#inviteForm");
    if (inviteForm) inviteForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const r = await api("/api/members", {
          method: "POST",
          body: { emails: $("#i-emails").value, role: $("#i-role").value, subsystems: $("#i-subs").value },
        });
        const parts = [];
        if (r.added.length) parts.push(`Role set for <b>${r.added.length}</b>: ${esc(r.added.join(", "))}`);
        if (r.already.length) parts.push(`Already listed — change the role in the table below: ${esc(r.already.join(", "))}`);
        $("#inviteResult").innerHTML = msg(r.added.length ? "info" : "warn", parts.join("<br>"));
        $("#i-emails").value = "";
        loadAdmin();
      } catch (err) { $("#inviteResult").innerHTML = msg("error", esc(err.message)); }
    });

    $$(".m-toggle").forEach((btn) => btn.addEventListener("click", async (e) => {
      const tr = e.target.closest("tr");
      const email = tr.dataset.email;
      const removing = e.target.textContent.trim() === "Remove";
      if (removing && !confirm(`Remove ${email} from the roster? They will not be able to sign in.`)) return;
      try {
        await api("/api/members", {
          method: "PATCH",
          body: { email, status: removing ? "disabled" : "invited" },
        });
        loadAdmin();
      } catch (err) { $("#memberResult").innerHTML = msg("error", esc(err.message)); }
    }));

    $$(".m-save").forEach((btn) => btn.addEventListener("click", async (e) => {
      const tr = e.target.closest("tr");
      try {
        await api("/api/members", {
          method: "PATCH",
          body: {
            email: tr.dataset.email,
            role: $(".m-role", tr).value,
            subsystems: $(".m-subs", tr).value,
          },
        });
        $("#memberResult").innerHTML = msg("info", `Saved ${esc(tr.dataset.email)}.`);
        // Your own row decides what the Generate form offers you.
        if (tr.dataset.email === STATE.user.email) {
          STATE = await api("/api/bootstrap");
          fillSystems();
        }
      } catch (err) { $("#memberResult").innerHTML = msg("error", esc(err.message)); }
    }));
  } catch (e) { el.innerHTML = msg("error", esc(e.message)); }
}

// ------------------------------------------------------------------ reference
function renderReference() {
  const el = $("#view-reference");
  const car = STATE.car.code;
  const mod = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl";
  const masterOf = (code) => (STATE.masters || []).find((m) => m.system === code);
  const carMaster = (STATE.masters || []).find((m) => m.kind === "car_master");
  const sysRows = Object.values(STATE.systems).map((s) => {
    const m = masterOf(s.code);
    return `<tr><td class="num">${esc(s.code)}</td><td>${esc(s.name)}</td>
      <td class="num">${esc(s.assembly_prefix)}</td>
      <td class="num">${m ? numBtn(m.number) : `<span class="faint">none</span>`}</td>
      <td>${s.open_to_all ? "Everyone" : "Its subteam"}</td></tr>`;
  }).join("");
  // No <h1> here: the topbar already renders this view's heading, and a second
  // one would break the h1 -> h2 sequence screen readers navigate by.
  $("#pageTitle").textContent = `How ${STATE.car.name} part numbers work`;
  el.innerHTML = `
    <p class="lede">This page replaces the old Part Numbering Convention sheet. It is generated
      from the live configuration, so it cannot drift out of date the way that sheet did.</p>

    <h2>The format</h2>
    <div class="fmt">Part              <b>${car}</b>-<b>EV</b>-<b>01</b><b>03</b><b>01</b>-<b>1A</b>
                  │   │    │  │  │   └── revision
                  │   │    │  │  └────── part 01, inside assembly 03
                  │   │    │  └───────── assembly 03, inside block 01
                  │   │    └──────────── block 01 (Tractive Battery Pack)
                  │   └───────────────── subsystem
                  └───────────────────── car (SR-${car})

Assembly          ${car}-EV-AE0103-1A     block 01, assembly 03
Block master      ${car}-EV-AE0100-1A     assembly 00 masters block 01
Subsystem master  ${car}-EV-MAE${car}-1A      created automatically
Car master        ${car}-00-MASR${car}-1A     created automatically</div>

    <p>Every slot is <b>exactly two digits</b>. 99 blocks per subsystem, 100 assemblies per
      block, 100 parts per assembly. SR-17 used a single digit for the block, ran out, and
      overflowed into <code>11XXXX</code>-style numbers that broke the format. Two digits is
      the fix — <code>AE103</code> simply becomes <code>AE0103</code>.</p>

    <h2>Subsystems</h2>
    <p class="sub">One per subteam. Brakes, steering and wheels are blocks inside Suspension, and
      the drivetrain is a block inside EV Powertrain. The assembly prefix is what marks a number
      as an assembly rather than a part.</p>
    <div class="tablewrap"><table>
      <thead><tr><th>Code</th><th>Subsystem</th><th>Assembly prefix</th><th>Master assembly</th>
        <th>Who can generate</th></tr></thead>
      <tbody>${sysRows}</tbody></table></div>
    <p class="mt-3">Members generate in their own subteam, plus ${esc(sharedNames())}, which every
      subteam shares. Leads and admins can generate anywhere, so if you need a number in another
      subteam, ask a lead. ${carMaster ? `The car master is ${numBtn(carMaster.number)}.` : ""}</p>

    <h2>Revisions</h2>
    <ul>
      <li><b>Before release to manufacturing</b> — the number climbs:
        <code>1A → 2A → 3A</code>. Nothing has been cut yet, so iterate freely.</li>
      <li><b>After release to manufacturing</b> — the letter climbs:
        <code>3A → 3B → 3C</code>. A letter change means parts already exist to the old drawing.</li>
      <li>Press <b>Release</b> in the registry when a drawing goes to the shop. That flips
        which half moves.</li>
    </ul>

    <h2>Rules the system enforces for you</h2>
    <ul>
      <li>A number is <b>never</b> issued twice. The database rejects a duplicate rather than
        trusting the app to check first.</li>
      <li>A number stays <b>burned forever</b> once issued — whether it was voided, deleted, or
        is still in use. It may already be on a drawing or a PO, so gaps in the sequence are
        correct and expected.</li>
      <li>Slot <code>00</code> is the master of its group. Block <code>00</code> is reserved.</li>
      <li>The car master and every subsystem master are <b>created automatically</b>, once per
        car. Nobody generates them, and they cannot be voided or deleted.</li>
      <li>Carryover parts from SR-17 get a fresh <code>${car}-</code> number, with the old one
        recorded in <b>Replaces</b> so the lineage survives.</li>
    </ul>

    <h2>Changing a record after you have made it</h2>
    <p>Click any number in any table — or its description — to open it. Everything except the
      number itself can be edited, by the person who made it, their subsystem lead, or an admin.</p>
    <ul>
      <li><b>Edit</b> — description, material, process, who makes it, quantity, notes. Free to
        change at any time; the number does not move.</li>
      <li><b>Bump revision</b> — the design changed. Before release the number climbs
        (<code>1A → 2A</code>); after release the letter does (<code>3A → 3B</code>).</li>
      <li><b>Release to manufacturing</b> — the drawing has gone to the shop. This is what flips
        which half of the revision moves, and there is no un-release.</li>
      <li><b>Void</b> — the part is cancelled, but the number already escaped onto a drawing, a
        PO or a CAD filename. The record stays, marked void, so anyone who finds that number can
        still look it up.</li>
      <li><b>Delete</b> — the record should never have existed: wrong subsystem, typo'd block,
        issued twice by a double click. The row leaves the registry for good, and you have to
        type the word <code>DELETE</code> to confirm it. <b>The number is still burned.</b>
        Deleting frees nothing — admins can see what was deleted on the Admin page.</li>
    </ul>

    <h2>Vendor and off-the-shelf parts</h2>
    <ul>
      <li>Bought as-is — keep the vendor's number: <code>MMC-94900A029</code></li>
      <li>Bought then modified by us — prefix it: <code>SR-MMC-94900A029</code></li>
      <li>Standard hardware (NAS, AN, MS, McMaster) is always a vendor part, never a part
        number. Only non-standard hardware we design gets one, under Miscellaneous.</li>
      <li>Register them on the Vendor tab with the subsystem that uses them. That is how next
        year's team finds out what was on the car when one breaks and needs reordering.</li>
    </ul>

    <h2>What is already in here</h2>
    <p>${STATE.counts.legacy_records} historical numbers from SR-17 and earlier are loaded and
      searchable. Search before you design — 13 of those numbers were accidentally used for two
      different parts on SR-17, and they are flagged so you can see what went wrong. Type a car,
      like <code>SR17</code>, to see everything numbered on it.</p>

    <h2>Getting around quickly</h2>
    <ul>
      <li><span class="kbd">${mod}</span><span class="kbd">K</span> (or <span class="kbd">/</span>)
        opens the command bar from anywhere — search every registry, jump to a page, or run an
        action such as exporting the CSV. <span class="kbd">↑</span><span class="kbd">↓</span>
        to move, <span class="kbd">↵</span> to pick, <span class="kbd">esc</span> to close.</li>
      <li>Picking a part number in the command bar copies it straight to the clipboard.</li>
      <li>Every number in every table is a button — click it to copy it. Type it into a CAD
        filename by hand and sooner or later two digits swap places.</li>
    </ul>

    <h2>The intro, again</h2>
    <p>The two-minute intro everyone does on their first sign-in. Worth a second pass before
      you issue a batch of numbers, and the fastest way to show a new teammate how this works.</p>
    <p><button type="button" class="btn ghost" id="btnReplayIntro">${ICON.history}Replay the intro</button></p>`;

  const replay = $("#btnReplayIntro");
  if (replay) replay.addEventListener("click", () => startOnboarding(true));
}



/* ===========================================================================
   FIRST-RUN TRAINING

   Shown once per person, not once per browser: the flag lives on the member
   row (migration 0007), so a new laptop or an incognito window does not hand
   somebody a second copy, and clearing site data does not skip it.

   What it teaches is chosen by what SR-17 got wrong, not by what the UI
   contains. Nobody needs a tour of six tabs. They need to know that a number
   is permanent, that searching first is not optional, and that the
   description field is the one people will actually look things up by. The
   check at the end is three questions on exactly those.

   The app is fully wired underneath this overlay. That is fine: the Worker
   refuses POST /api/records until onboarded_at is set, so the training is a
   real gate rather than a dismissible one.
   =========================================================================== */

const ONB_KEY_REPLAY = "fsae.onb.replay";
let onbIndex = 0;
let onbRestoreFocus = null;
let onbReplay = false;                 // true when re-run voluntarily
const onbAnswers = new Map();          // question id -> chosen option index
let onbSubteam = null;                 // the subteam picked on that step, if shown
let onbSteps = [];                     // ONB_STEPS minus any whose `when` is false

/* --- the number, taken apart ---------------------------------------------
   Rendered from data so the legend and the highlighted digits cannot drift
   apart, which is exactly how the old convention sheet went stale. */
const NUMBER_PARTS = [
  { k: "car",  t: "18", label: "Car",       note: "SR-18. Every number carries the car, so two seasons can never collide." },
  { k: "sys",  t: "EV", label: "Subsystem", note: "EV Powertrain. Two letters, one per subteam — SU suspension (brakes, steering and wheels included), AA aero, and so on." },
  { k: "blk",  t: "01", label: "Block",     note: "An area inside the subsystem — “Tractive Battery Pack”. SR-17 used one digit here, ran out, and overflowed into numbers that broke the format." },
  { k: "asy",  t: "03", label: "Assembly",  note: "Which group of parts this belongs to. You do not have to create an assembly record first — the slot is just digits." },
  { k: "prt",  t: "01", label: "Part",      note: "The part itself. 00 is reserved for the group's master drawing." },
  { k: "rev",  t: "1A", label: "Revision",  note: "Number before release to manufacturing, letter after. More on that in a moment." },
];

const numberDiagram = () => `
  <div class="numdiag">
    <div class="numdiag-row" role="group" aria-label="Part number, by segment">
      ${NUMBER_PARTS.map((p, i) => `${i === 1 || i === 2 || i === 5 ? `<span class="numdiag-dash" aria-hidden="true">-</span>` : ""}
        <button type="button" class="numseg" data-seg="${i}" aria-pressed="${i === 0}">
          <span class="numseg-t">${esc(p.t)}</span>
          <span class="numseg-l">${esc(p.label)}</span>
        </button>`).join("")}
    </div>
    <p class="numdiag-note" id="numdiagNote" aria-live="polite">
      <b>${esc(NUMBER_PARTS[0].label)}</b> — ${NUMBER_PARTS[0].note}</p>
  </div>`;

/* --- the check ------------------------------------------------------------
   Three questions, and all three have to be right before the Finish button
   turns on. Wrong answers are explained in place rather than just marked, so
   the check teaches instead of only grading. */
const ONB_QUIZ = [
  {
    id: "burned",
    q: "You issued 18-SU-010305 by mistake this morning. Nothing has been drawn or ordered. You delete it. What happens to the number?",
    options: [
      { t: "It stays burned — 010305 is never issued again, and the gap is correct.", ok: true,
        why: "Right. Void, delete, or still in use — once a number exists it means one thing forever. Gaps in the sequence are expected and are not a bug to tidy up." },
      { t: "It frees up, and the next part in that group gets 010305.",
        why: "No. If numbers came back, the same digits could end up on two different drawings a year apart. The generator skips deleted numbers on purpose." },
      { t: "It is reassigned to the next revision of the same part.",
        why: "No. A revision never changes the number — that is the whole reason the revision lives in a separate suffix." },
    ],
  },
  {
    id: "rev",
    q: "Your bracket's drawing has gone to the shop at rev 1A. A change is needed. What does the revision become?",
    options: [
      { t: "1B — after release, the letter moves.", ok: true,
        why: "Right. A letter change is the signal that parts may already exist to the old drawing, so somebody has to check the shelf before scrapping anything." },
      { t: "2A — the number always moves.",
        why: "Not once it is released. Before release the number climbs (1A → 2A) because nothing has been cut yet; releasing is exactly what flips which half moves." },
      { t: "A new part number.",
        why: "No — a redesign of the same part keeps its number. A new number is for a genuinely different part." },
    ],
  },
  {
    id: "desc",
    q: "Which description earns its place in the registry?",
    options: [
      { t: "Front Bellcrank Pivot Support Plate (Inboard)", ok: true,
        why: "Right. Someone searching “bellcrank” in eight months finds this. That is the only test a description has to pass." },
      { t: "plate v2",
        why: "This is how SR-17 ended up with numbers nobody could identify. In eight months “v2” of what, on which corner?" },
      { t: "SU part 3",
        why: "The number already says it is an SU part. The description has to add what the number cannot." },
    ],
  },
];

const quizBlock = () => `
  <p class="onb-lede">Three questions. They are the three things that cost SR-17 the most,
    and the Finish button turns on once all three are right.</p>
  ${ONB_QUIZ.map((q, qi) => {
    const chosen = onbAnswers.get(q.id);
    const right = chosen !== undefined && q.options[chosen].ok;
    return `<div class="quiz ${right ? "right" : ""}" data-q="${qi}"
                 role="radiogroup" aria-labelledby="quiz-q-${qi}">
      <p class="quiz-q" id="quiz-q-${qi}"><span class="quiz-n" aria-hidden="true">${qi + 1}</span>${esc(q.q)}</p>
      ${q.options.map((o, oi) => {
        const picked = chosen === oi;
        return `<label class="quiz-opt ${picked ? (o.ok ? "ok" : "no") : ""}">
          <input type="radio" name="q-${esc(q.id)}" value="${oi}" ${picked ? "checked" : ""}
                 ${right ? "disabled" : ""}>
          <span>${esc(o.t)}</span>
        </label>`;
      }).join("")}
      ${chosen === undefined ? "" :
        msg(q.options[chosen].ok ? "info" : "warn", esc(q.options[chosen].why))}
    </div>`;
  }).join("")}`;

const quizPassed = () =>
  ONB_QUIZ.every((q) => { const a = onbAnswers.get(q.id); return a !== undefined && q.options[a].ok; });

/* --- the steps ----------------------------------------------------------- */
const ONB_STEPS = [
  {
    nav: "Why this exists",
    eyebrow: "Welcome",
    title: "You are about to be able to mint part numbers",
    body: () => `
      <p class="onb-lede">Two minutes, once. Nobody else has to do it for you and nobody
        sees your answers.</p>
      <p>SR-17 tracked <b>489 part numbers</b> in a spreadsheet. It used a single digit for
        the block, ran out of them mid-season, and overflowed into numbers that no longer
        matched the format. <b>13 numbers ended up on two different parts.</b></p>
      <p>This registry replaces that sheet. The database itself refuses to hand out a number
        twice, so the software cannot repeat SR-17's mistake. What it cannot do for you is
        decide what a part is called or check whether one already exists — and those are the
        two things on the next few screens.</p>
      <div class="onb-stat-row">
        <div class="onb-stat"><b>489</b><span>numbers SR-17 issued by hand</span></div>
        <div class="onb-stat"><b>13</b><span>issued twice by accident</span></div>
        <div class="onb-stat"><b>0</b><span>possible here — the database refuses</span></div>
      </div>`,
  },
  {
    nav: "Reading a number",
    eyebrow: "The format",
    title: "Every number says where the part lives",
    body: () => `
      <p class="onb-lede">Tap a piece to see what it means.</p>
      ${numberDiagram()}
      <p>Every slot is <b>exactly two digits</b>. That is the change from SR-17, which used
        one digit for the block and ran out. Two digits gives 99 blocks per subsystem, 100
        assemblies per block, and 100 parts per assembly.</p>
      <p class="onb-aside">Assemblies and masters wear a prefix so you can tell them apart at a
        glance: <code>18-EV-AE0103-1A</code> is an assembly, <code>18-EV-MAE18-1A</code> is the
        subsystem master. You never make a subsystem or car master — every car gets one of each
        automatically.</p>`,
  },
  {
    nav: "The permanent bit",
    eyebrow: "Rule one",
    title: "A number is forever, even when the part is not",
    body: () => `
      <p class="onb-lede">This is the rule that everything else in the tool is built to
        protect.</p>
      <div class="onb-split">
        <div class="onb-panel">
          <h2>Void</h2>
          <p>The part is cancelled, but the number already escaped — it is on a drawing, a
            purchase order, a CAD filename. The record stays, marked void, so anyone who finds
            that number can still look up what it was.</p>
        </div>
        <div class="onb-panel">
          <h2>Delete</h2>
          <p>The record should never have existed: wrong subsystem, typo'd block, issued twice
            by a double click. The row leaves the registry. You have to type the word
            <code>DELETE</code> to confirm it.</p>
        </div>
      </div>
      ${msg("warn", `<b>Neither one frees the number.</b> The generator skips it forever. So the
        sequence will have gaps in it, and those gaps are correct — do not go looking for a way
        to fill them in.`)}
      <p>The other half of the same rule: <b>search before you design</b>. Search covers this
        car, every SR-17-and-earlier number, and registered vendor parts at once. The thirteen
        collisions on SR-17 all happened because nobody looked first.</p>`,
  },
  {
    nav: "Descriptions",
    eyebrow: "Rule two",
    title: "Write the description someone will search for",
    body: () => `
      <p class="onb-lede">It is the single most useful field in the registry, and the easiest
        one to waste.</p>
      <div class="onb-compare">
        <div class="onb-bad">
          <span class="onb-tag">Useless in a month</span>
          <ul><li>plate v2</li><li>bracket_FINAL</li><li>SU part 3</li><li>Nick's mount</li></ul>
        </div>
        <div class="onb-good">
          <span class="onb-tag">Findable in three years</span>
          <ul>
            <li>Front Bellcrank Pivot Support Plate (Inboard)</li>
            <li>Rear Upright Machined Body</li>
            <li>Accumulator Segment Compression Plate</li>
          </ul>
        </div>
      </div>
      <p>Write what a teammate would type months from now, looking for this exact part.
        You are not naming a file — you are writing the thing that makes the number findable
        after you have graduated.</p>`,
  },
  {
    nav: "Revisions",
    eyebrow: "Changes",
    title: "Before the shop, the number climbs. After, the letter does.",
    body: () => `
      <div class="onb-split">
        <div class="onb-panel">
          <h2>Before release</h2>
          <p class="onb-rev"><code>1A</code> → <code>2A</code> → <code>3A</code></p>
          <p>Nothing has been cut. Iterate as much as you like — the number moving costs
            nobody anything.</p>
        </div>
        <div class="onb-panel accent">
          <h2>After release</h2>
          <p class="onb-rev"><code>3A</code> → <code>3B</code> → <code>3C</code></p>
          <p>A letter means parts may already exist to the old drawing. Somebody has to check
            the shelf before anything is scrapped.</p>
        </div>
      </div>
      <p>Pressing <b>Release to manufacturing</b> when a drawing goes to the shop is what flips
        which half moves. There is no un-release, so press it when it is true.</p>
      <p class="onb-aside">The base number never moves either way. <code>18-EV-010301</code>
        is that part for as long as the car exists.</p>`,
  },
  {
    nav: "Bought parts",
    eyebrow: "Vendor parts",
    title: "We never invent a number for something we bought",
    body: () => `
      <p class="onb-lede">A McMaster bolt already has a number. Ours would only be a second
        name for the same thing.</p>
      <div class="onb-vendor">
        <div><span class="onb-tag">Off the shelf</span><code>MMC-94900A029</code>
          <p>Vendor acronym, then their part number, exactly as they print it.</p></div>
        <div><span class="onb-tag">We modify it</span><code>SR-MMC-94900A029</code>
          <p>The <code>SR-</code> prefix tells the shop it is not straight out of the box.</p></div>
      </div>
      <p>Standard hardware — NAS, AN and MS bolts, nuts and washers — is always bought, so it is
        always a vendor part. Register it on the <b>Vendor</b> tab with the subsystem that uses it,
        so next year's team can see what was on the car and reorder it. Only parts <i>we</i>
        design get an <code>18-</code> number.</p>`,
  },
  {
    // Only for a member who has not said yet. Leads and admins can generate
    // anywhere, and a pre-assigned member already has one.
    nav: "Your subteam",
    eyebrow: "Where you number",
    title: "Which subteam are you on?",
    when: () => needsSubteam(),
    ready: () => Boolean(onbSubteam),
    body: () => `
      <p class="onb-lede">Each subteam generates its own numbers. That is what stops somebody on
        aero accidentally making a powertrain number.</p>
      <div class="onb-subteams" role="radiogroup" aria-label="Your subteam">
        ${subteams().map((s) => `<label class="quiz-opt ${onbSubteam === s.code ? "ok" : ""}">
          <input type="radio" name="onb-subteam" value="${esc(s.code)}" ${onbSubteam === s.code ? "checked" : ""}>
          <span><b>${esc(s.name)}</b> <code>${esc(s.code)}</code></span>
        </label>`).join("")}
      </div>
      <p>You can also generate in <b>${esc(sharedNames())}</b>, which every subteam shares. Need a
        number in another subteam? Ask a lead — leads can generate anywhere.</p>
      <p class="onb-aside">Picked the wrong one? An admin can change it on the Admin page.</p>`,
  },
  {
    nav: "Check",
    eyebrow: "Almost there",
    title: "Three questions",
    quiz: true,
    body: quizBlock,
  },
];

/* --- rendering ------------------------------------------------------------ */
function startOnboarding(replay = false) {
  onbReplay = replay;
  onbIndex = 0;
  if (!replay) { onbAnswers.clear(); onbSubteam = null; }
  // Fixed for the whole run, so the step numbers in the rail cannot shift
  // underneath somebody halfway through. A replay asks nothing new.
  onbSteps = ONB_STEPS.filter((s) => !s.when || (!replay && s.when()));
  onbRestoreFocus = document.activeElement;
  $("#onboarding").hidden = false;
  lockScroll(true);
  renderOnb();
}

/** Next/Finish is live only once this step has what it needs. */
const onbStepReady = (step) =>
  onbReplay || ((!step.quiz || quizPassed()) && (!step.ready || step.ready()));

function renderOnb() {
  const step = onbSteps[onbIndex];
  const last = onbIndex === onbSteps.length - 1;

  $("#onbSteps").innerHTML = onbSteps.map((s, i) => `
    <li class="${i < onbIndex ? "done" : i === onbIndex ? "now" : ""}">
      <span class="onb-step-n" aria-hidden="true">${i < onbIndex ? ICON.check : i + 1}</span>
      <span>${esc(s.nav)}</span>
    </li>`).join("");

  $("#onbEyebrow").textContent = step.eyebrow;
  $("#onbTitle").textContent = step.title;
  $("#onbBody").innerHTML = step.body();
  $("#onbCount").textContent = `${onbIndex + 1} of ${onbSteps.length}`;
  $("#onbBack").disabled = onbIndex === 0;

  const next = $("#onbNext");
  next.innerHTML = last
    ? `${ICON.check}${onbReplay ? "Close" : "Finish — take me in"}`
    : "Next";
  next.disabled = !onbStepReady(step);

  $("#onbScroll").scrollTop = 0;
  // The heading, not the Next button: a screen reader should hear what this
  // step is about before it hears how to leave it.
  $("#onbTitle").setAttribute("tabindex", "-1");
  $("#onbTitle").focus();
}

function wireOnboarding() {
  $("#onbBack").addEventListener("click", () => {
    if (onbIndex > 0) { onbIndex--; renderOnb(); }
  });

  $("#onbNext").addEventListener("click", async () => {
    if (onbIndex < onbSteps.length - 1) { onbIndex++; return renderOnb(); }
    await finishOnboarding();
  });

  // The number diagram: one delegated handler, since the body is rebuilt often.
  $("#onbBody").addEventListener("click", (e) => {
    const seg = e.target.closest(".numseg[data-seg]");
    if (!seg) return;
    const p = NUMBER_PARTS[+seg.dataset.seg];
    $$(".numseg", $("#onbBody")).forEach((b) => b.setAttribute("aria-pressed", b === seg ? "true" : "false"));
    $("#numdiagNote").innerHTML = `<b>${esc(p.label)}</b> — ${esc(p.note)}`;
  });

  $("#onbBody").addEventListener("change", (e) => {
    const pickedTeam = e.target.closest('input[name="onb-subteam"]');
    if (pickedTeam) {
      onbSubteam = pickedTeam.value;
      $("#onbBody").innerHTML = onbSteps[onbIndex].body();
      $(`input[name="onb-subteam"][value="${onbSubteam}"]`, $("#onbBody"))?.focus();
      $("#onbNext").disabled = !onbStepReady(onbSteps[onbIndex]);
      return;
    }
    const input = e.target.closest('.quiz input[type="radio"]');
    if (!input) return;
    const qi = +input.closest(".quiz").dataset.q;
    onbAnswers.set(ONB_QUIZ[qi].id, +input.value);
    // Re-render the step rather than patching it: the explanation, the
    // disabled state and the Finish button all key off the same answer map.
    $("#onbBody").innerHTML = onbSteps[onbIndex].body();
    $("#onbNext").disabled = !onbStepReady(onbSteps[onbIndex]);
    if (quizPassed()) toast("All three right — you're cleared.", "ok");
  });

  // Focus stays inside. There is no Escape and no close button: this is a gate,
  // not a dialog, and the API refuses to issue a number until it is done.
  $("#onboarding").addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const stops = $$("button, input, a[href], [tabindex='-1']", $("#onboarding"))
      .filter((el) => !el.disabled && el.getClientRects().length && el.id !== "onbTitle");
    if (!stops.length) return;
    const i = stops.indexOf(document.activeElement);
    e.preventDefault();
    stops[(i + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
  });
}

async function finishOnboarding() {
  const btn = $("#onbNext");
  btn.disabled = true;
  if (!onbReplay) {
    try {
      const r = await api("/api/onboarding", {
        method: "POST",
        body: { score: ONB_QUIZ.filter((q) => q.options[onbAnswers.get(q.id)]?.ok).length,
                total: ONB_QUIZ.length, subteam: onbSubteam || undefined },
      });
      STATE.user.onboarded_at = r.onboarded_at;
      if (r.subsystems) {
        STATE.user.subsystems = r.subsystems;
        fillSystems();              // the Generate form now offers their subteam
      }
    } catch (e) {
      $("#onbBody").insertAdjacentHTML("beforeend", msg("error",
        `<b>Could not record that you finished.</b><br>${esc(e.message)} — try Finish again.`));
      btn.disabled = false;
      return;
    }
  }
  closeOnboarding();
  if (!onbReplay) toast("You're in. Generate your first number whenever you're ready.", "ok");
}

function closeOnboarding() {
  $("#onboarding").hidden = true;
  lockScroll(false);
  if (onbRestoreFocus && onbRestoreFocus.isConnected) onbRestoreFocus.focus();
  onbRestoreFocus = null;
}

/* ===========================================================================
   CONFIRM DIALOG

   Every destructive action in the app comes through here, so there is one
   place that decides what "are you sure" looks like and one place that has to
   get the focus handling right.

   Three levels of friction, chosen per action:

     reason: "none"      a plain confirm — Release, which is one-way but
                         harmless to the data
     reason: "required"  say why, and it lands in the audit trail — Revise,
                         Void
     phrase: "DELETE"    plus the word typed out in full — Delete, which
                         removes a row

   The dialog performs the request itself rather than resolving and letting the
   caller do it. A server-side refusal ("that number was released, ask an
   admin") then lands INSIDE the dialog, next to the button that caused it,
   with everything the user typed still in the fields. Closing first and
   toasting the error afterwards makes people re-open, re-type, and re-guess.
   =========================================================================== */

const CONFIRM_PHRASE = "DELETE";
let confirmState = null;      // { opts, resolve, restoreFocus }

/* Counted, not a bare class toggle.
   The drawer and the confirm dialog can be open at the same time -- deleting a
   record is exactly that case -- and both want the page behind them to stay
   still. With a plain add/remove, closing the dialog unlocked the body while
   the drawer was still up, and the registry scrolled away underneath it. */
let scrollLocks = 0;
function lockScroll(on) {
  scrollLocks = Math.max(0, scrollLocks + (on ? 1 : -1));
  document.body.classList.toggle("modal-lock", scrollLocks > 0);
}

/**
 * @param {object} o
 * @param {string} o.title
 * @param {string} o.desc            plain text, the consequence in one line
 * @param {string} [o.target]        HTML: what is being acted on
 * @param {string} [o.warn]          HTML: the thing people regret not reading
 * @param {"danger"|"warn"} [o.tone]
 * @param {string} o.confirmLabel
 * @param {string} [o.icon]          key into ICON
 * @param {string|null} [o.phrase]   demand this word typed out
 * @param {"none"|"optional"|"required"} [o.reason]
 * @param {(v:{reason:string}) => Promise<any>} o.run
 * @returns {Promise<any|null>}      whatever `run` resolved to, or null if cancelled
 */
function openConfirm(o) {
  const modal = $("#confirmModal");
  const tone = o.tone || "danger";
  const phrase = o.phrase || null;
  const reason = o.reason || "none";

  $("#confirmIcon").innerHTML = ICON[o.icon || (tone === "danger" ? "warn" : "info")];
  $("#confirmIcon").className = `modal-icon tone-${tone}`;
  $("#confirmTitle").textContent = o.title;
  $("#confirmDesc").textContent = o.desc || "";
  $("#confirmDesc").classList.toggle("no-display", !o.desc);
  $("#confirmTarget").innerHTML = o.target || "";
  $("#confirmTarget").classList.toggle("no-display", !o.target);
  $("#confirmWarn").innerHTML = o.warn ? msg(tone === "danger" ? "warn" : "info", o.warn) : "";
  $("#confirmError").innerHTML = "";

  $("#confirmReasonWrap").classList.toggle("no-display", reason === "none");
  $("#confirmReasonHint").textContent = reason === "required"
    ? "— required, and kept in the audit trail"
    : "— optional, kept in the audit trail";
  $("#confirmReason").value = "";
  $("#confirmReason").placeholder = o.reasonPlaceholder || "Generated by mistake";

  $("#confirmPhraseWrap").classList.toggle("no-display", !phrase);
  $("#confirmPhraseWord").textContent = phrase || "";
  $("#confirmPhrase").value = "";
  $("#confirmPhrase").placeholder = phrase || "";

  const go = $("#confirmGo");
  go.textContent = o.confirmLabel;
  go.className = `btn ${tone === "danger" ? "danger" : ""}`;

  modal.hidden = false;
  lockScroll(true);

  return new Promise((resolve) => {
    confirmState = {
      opts: { ...o, tone, phrase, reason },
      resolve,
      restoreFocus: document.activeElement,
    };
    confirmSyncButton();
    // The reason field first when there is one: it is the field a person came
    // here intending to fill in. The phrase is the gate, not the task.
    (reason !== "none" ? $("#confirmReason") : phrase ? $("#confirmPhrase") : go).focus();
  });
}

/** The confirm button is live only when every gate the caller asked for is met. */
function confirmSyncButton() {
  if (!confirmState) return;
  const { phrase, reason } = confirmState.opts;
  const phraseOk = !phrase ||
    $("#confirmPhrase").value.trim().toUpperCase() === phrase.toUpperCase();
  const reasonOk = reason !== "required" || Boolean($("#confirmReason").value.trim());
  $("#confirmGo").disabled = !(phraseOk && reasonOk);
}

function closeConfirm(value) {
  if (!confirmState) return;
  const { resolve, restoreFocus } = confirmState;
  confirmState = null;
  $("#confirmModal").hidden = true;
  lockScroll(false);
  if (restoreFocus && restoreFocus.isConnected) restoreFocus.focus();
  resolve(value);
}

function wireConfirm() {
  const modal = $("#confirmModal");
  $$("[data-confirm-cancel]").forEach((el) =>
    el.addEventListener("click", () => closeConfirm(null)));
  $("#confirmPhrase").addEventListener("input", confirmSyncButton);
  $("#confirmReason").addEventListener("input", confirmSyncButton);

  $("#confirmForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!confirmState) return;
    const { opts } = confirmState;
    const go = $("#confirmGo");
    const label = go.textContent;
    go.disabled = true;
    go.textContent = "Working…";
    try {
      const out = await opts.run({ reason: $("#confirmReason").value.trim() });
      closeConfirm(out === undefined ? true : out);
    } catch (err) {
      // Stay open. Everything typed is still there, and the reason it failed
      // is now sitting above the button that failed.
      $("#confirmError").innerHTML = msg("error", esc(err.message));
      go.textContent = label;
      confirmSyncButton();
    }
  });

  modal.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeConfirm(null); return; }
    if (e.key !== "Tab") return;
    // Focus stays in the dialog. `alertdialog` promises it, and a Tab that
    // escapes to the page behind a scrim strands keyboard users completely.
    // getClientRects(), not offsetParent: the optional reason and phrase
    // fields are hidden with a class, and a hidden field must not be a stop.
    const stops = $$("button, input, textarea, select, a[href]", modal)
      .filter((el) => !el.disabled && el.getClientRects().length);
    if (!stops.length) return;
    const i = stops.indexOf(document.activeElement);
    e.preventDefault();
    stops[(i + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
  });
}


/* ===========================================================================
   RECORD DRAWER

   One record, opened from a row in any table — Browse, Search, or the group
   listing on Generate. Everything that can happen to a record happens in here,
   which is what stops "edit" and "delete" turning into two more tabs.

   Editing is inline and always visible rather than hidden behind an Edit
   button. There is no read-only mode to toggle out of: if you may change the
   record, the fields are fields; if you may not, they are disabled and the
   drawer says who to ask.
   =========================================================================== */

let drawerRestoreFocus = null;
let drawerBase = null;         // the record currently shown, for refreshes
let DRAWER = null;             // { record, revisions, children } for the actions

/** The same rule the Worker enforces in updateRecord(). Kept in step by hand;
    the server is the one that decides, this only decides what to render. */
function canEditRecord(rec) {
  const u = STATE.user;
  if (!u || !rec) return false;
  if (u.role === "admin") return true;
  if (rec.owner_email && rec.owner_email === u.email) return true;
  return u.role === "lead" && (u.subsystems || []).includes(rec.system);
}

const KIND_LABEL = {
  part: "Part", assembly: "Assembly",
  subsystem_master: "Subsystem master", car_master: "Car master",
};

/** Reads the process list off the Generate form so the two cannot drift. */
const processOptions = (selected) =>
  [...$("#f-process").options]
    .map((o) => `<option value="${esc(o.value)}"${o.value === (selected || "") ? " selected" : ""}>${esc(o.textContent)}</option>`)
    .join("");

function openDrawer(eyebrow, title) {
  const d = $("#drawer");
  if (d.hidden) {
    drawerRestoreFocus = document.activeElement;
    d.hidden = false;
    lockScroll(true);
  }
  $("#drawerEyebrow").textContent = eyebrow;
  $("#drawerTitle").textContent = title;
  $("#drawerBody").innerHTML = `<div class="spinner">Loading…</div>`;
  $("#drawerClose").focus();
}

function closeDrawer({ keepHash = false } = {}) {
  const d = $("#drawer");
  if (d.hidden) return;
  const wasRecord = Boolean(drawerBase);
  d.hidden = true;
  drawerBase = null; DRAWER = null; VENDOR = null;
  lockScroll(false);
  // Put the URL back on the page behind the drawer. Not history.back(): the
  // drawer may have been opened from a pasted link, and there is nothing
  // behind it to go back to.
  if (!keepHash && wasRecord && location.hash.startsWith(`#${RECORD_HASH}`)) {
    location.replace(`#${currentView()}`);
  }
  if (drawerRestoreFocus && drawerRestoreFocus.isConnected) drawerRestoreFocus.focus();
  drawerRestoreFocus = null;
}

async function openRecord(base) {
  drawerBase = base;
  VENDOR = null;
  // Makes the record addressable. replace(), not assign(), when a record is
  // already open: stepping through five parts should not put five entries in
  // the back button.
  const target = `#${RECORD_HASH}${encodeURIComponent(base)}`;
  if (location.hash !== target) {
    if (location.hash.startsWith(`#${RECORD_HASH}`)) location.replace(target);
    else location.hash = target;
  }
  openDrawer("Record", base);
  try {
    const data = await api(`/api/records/${encodeURIComponent(base)}`);
    if (drawerBase !== base) return;          // a faster second click won
    renderRecordDrawer(data);
  } catch (e) {
    $("#drawerBody").innerHTML = msg("error", esc(e.message));
  }
}

/** Re-fetch what is on screen behind the drawer, so a change is visible the
    moment the drawer closes rather than after a manual reload. */
function refreshCurrentView() {
  const view = $("#tabs button[aria-current='page']")?.dataset.view;
  if (view === "browse") loadTree();
  else if (view === "vendor") loadVendorParts();
  else if (view === "admin") loadAdmin();
  else if (view === "generate") onBlockChange($("#f-assy").value);
  else if (view === "search") {
    const q = $("#searchBox").value.trim();
    if (q.length >= 2) runSearch(q);
  }
}

function renderRecordDrawer(data) {
  const { record: r, revisions, children, supersedes, superseded_by } = data;
  DRAWER = data;
  const editable = canEditRecord(r);
  const rev = `${r.rev_num}${r.rev_letter}`;
  // Car and subsystem masters are structural: the registry made them and
  // remakes them, so there is nothing to void or delete (see ensureMasters).
  const automatic = r.kind === "car_master" || r.kind === "subsystem_master";
  $("#drawerEyebrow").textContent = r.kind === "car_master"
    ? `${KIND_LABEL.car_master} · ${STATE.car.name}`
    : `${KIND_LABEL[r.kind] || r.kind} · ${r.system} ${STATE.systems[r.system]?.name || ""}`;
  $("#drawerTitle").textContent = r.number;

  const meta = [
    ["Owner", (r.owner_name || r.owner_email || "—")],
    ["Created", r.created_at || "—"],
    ["Updated", r.updated_at || "—"],
  ];

  $("#drawerBody").innerHTML = `
    <div class="drawer-hero">
      ${numBtn(r.number)}
      <button type="button" class="icon-btn sm" data-act="link"
              title="Copy a link to this record" aria-label="Copy a link to this record">${ICON.link}</button>
      <div class="drawer-pills">
        <span class="pill ${esc(r.status)}">${esc(r.status)}</span>
        <span class="pill ${r.released ? "released" : "superseded"}">${r.released ? "released" : "in design"}</span>
        <span class="pill">rev ${esc(rev)}</span>
      </div>
    </div>

    ${editable ? "" : msg("info",
      `You can read everything here, but <b>${esc(r.owner_email)}</b> owns this record.
       Only they, a ${esc(r.system)} lead, or an admin can change it.`)}

    <form id="recEdit" class="drawer-section" autocomplete="off">
      <h3>Details</h3>
      <div class="field">
        <label for="d-desc">Description</label>
        <input type="text" id="d-desc" maxlength="200" value="${esc(r.description)}" ${editable ? "" : "disabled"}>
      </div>
      <div class="grid two mt-3">
        <div class="field"><label for="d-material">Material</label>
          <input type="text" id="d-material" value="${esc(r.material || "")}" placeholder="4130 sheet, 7075-T6" ${editable ? "" : "disabled"}></div>
        <div class="field"><label for="d-process">Process</label>
          <select id="d-process" ${editable ? "" : "disabled"}>${processOptions(r.process)}</select></div>
      </div>
      <div class="grid two mt-3">
        <div class="field"><label for="d-vendor">Made by</label>
          <input type="text" id="d-vendor" value="${esc(r.vendor || "")}" placeholder="Inhouse Lathe, Bergman" ${editable ? "" : "disabled"}></div>
        <div class="field"><label for="d-qty">Qty per car</label>
          <input type="number" id="d-qty" min="1" step="1" value="${esc(r.qty_per_car ?? "")}" ${editable ? "" : "disabled"}></div>
      </div>
      <div class="field mt-3"><label for="d-legacy">Replaces
          <button type="button" class="info" aria-label="What is this?" data-tip="The older number this redesigns, e.g. <code>17-SU-10000-1A</code>. It keeps the lineage searchable."></button></label>
        <input type="text" id="d-legacy" class="mono" value="${esc(r.legacy_ref || "")}" placeholder="17-SU-10000-1A" ${editable ? "" : "disabled"}></div>
      <div class="checks mt-4">
        <label><input type="checkbox" id="d-incad" ${r.in_cad ? "checked" : ""} ${editable ? "" : "disabled"}> In CAD</label>
        <label><input type="checkbox" id="d-drawing" ${r.drawing_done ? "checked" : ""} ${editable ? "" : "disabled"}> Drawing</label>
        <label><input type="checkbox" id="d-cost" ${r.in_cost_report ? "checked" : ""} ${editable ? "" : "disabled"}> Cost report</label>
      </div>
      <div class="field mt-4"><label for="d-notes">Notes</label>
        <textarea id="d-notes" ${editable ? "" : "disabled"}>${esc(r.notes || "")}</textarea></div>
      ${editable ? `<div class="row end mt-4">
        <button type="button" class="btn ghost" data-act="reset">Discard changes</button>
        <button type="submit" class="btn" id="d-save">${ICON.save}Save changes</button>
      </div>` : ""}
      <div id="d-result"></div>
    </form>

    <div class="drawer-section">
      <h3>Revision</h3>
      <p class="sub">${r.released
        ? `Released at <b>${esc(rev)}</b>. Changes now bump the letter — parts may already exist to the old drawing.`
        : `Not released yet, so changes bump the number: <code>${esc(rev)}</code> → <code>${r.rev_num + 1}A</code>. Iterate freely.`}</p>
      ${editable ? `<div class="row">
        <button type="button" class="btn ghost sm" data-act="revise">${ICON.bump}Bump revision</button>
        ${r.released ? "" : `<button type="button" class="btn ghost sm" data-act="release">${ICON.stamp}Release to manufacturing</button>`}
      </div>` : ""}
      <div class="revlist mt-4">${(revisions || []).map((v) => `
        <div class="revrow">
          <span class="revtag mono">${esc(v.rev)}</span>
          <span class="revwhy">${esc(v.reason || "—")}</span>
          <span class="revwho">${esc((v.actor || "").split("@")[0])} · ${esc(v.created_at)}</span>
        </div>`).join("") || `<p class="sub mb-0">No revision history.</p>`}</div>
    </div>

    <div class="drawer-section">
      <h3>Lineage</h3>
      ${superseded_by ? msg("info",
        `Replaced by ${numBtn(superseded_by.number)} — ${esc(superseded_by.description)}.`) : ""}
      <div class="field">
        <label for="d-supersedes">Supersedes
          <button type="button" class="info" aria-label="What is this?" data-tip="The number in <b>this</b> registry that this part replaces. Setting it marks the old record <b>superseded</b> so nobody builds to it by mistake.<br><br>For a number from an older car, use <b>Replaces</b> above instead."></button>
        </label>
        <div class="row tight">
          <input type="text" id="d-supersedes" class="mono flex-1" placeholder="18-SU-010301"
                 value="${esc(r.supersedes || "")}" ${editable ? "" : "disabled"}>
          ${editable ? `<button type="button" class="btn ghost sm" data-act="supersede">Link</button>` : ""}
        </div>
        ${supersedes ? `<p class="sub mt-2 mb-0">Currently replaces ${numBtn(supersedes.number)} —
          ${esc(supersedes.description)} <span class="pill ${esc(supersedes.status)}">${esc(supersedes.status)}</span></p>` : ""}
        <div id="d-supersede-result"></div>
      </div>
    </div>

    ${children && children.length ? `<div class="drawer-section">
      <h3>Parts in this assembly — ${children.length}</h3>
      ${recordTable(children)}
    </div>` : ""}

    <div class="drawer-section">
      <h3>Where this sits</h3>
      <dl class="kv">${meta.map(([k, v]) =>
        `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}
        <dt>Block</dt><dd>${esc(r.block || "—")} ${esc(blockName(r.system, r.block))}</dd>
        <dt>Assembly</dt><dd>${esc(r.assy || "—")}</dd>
        <dt>Part</dt><dd>${esc(r.part || "—")}</dd>
      </dl>
    </div>

    ${editable && automatic ? `<div class="drawer-section">
      ${msg("info", `This master was created automatically — every car gets one car master and
        one master per subsystem — so it cannot be voided or deleted. Its description, revision
        and release work like any other record's.`)}
    </div>` : ""}

    ${editable && !automatic ? `<div class="drawer-section danger-zone">
      <h3>Danger zone</h3>
      <div class="danger-row">
        <div>
          <b>Void this number</b>
          <p class="sub mb-0">The part is cancelled but the number already escaped — it is on a
            drawing, a PO, a CAD filename. The record stays so anyone who finds the number can
            still look it up.</p>
        </div>
        <button type="button" class="btn ghost sm" data-act="void" ${r.status === "void" ? "disabled" : ""}>
          ${ICON.ban}${r.status === "void" ? "Already void" : "Void"}</button>
      </div>
      <div class="danger-row">
        <div>
          <b>Delete this record</b>
          <p class="sub mb-0">It should never have existed — wrong subsystem, typo'd block, issued
            twice by a double click. The row leaves the registry for good. The
            <b>number stays burned</b> either way and will never be issued again.</p>
        </div>
        <button type="button" class="btn danger sm" data-act="delete">${ICON.trash}Delete</button>
      </div>
    </div>` : ""}`;

  paintTipIcons($("#drawerBody"));
  wireRecordEditForm(r);
}

/* Mirrors nextRevision() in src/numbering.js. Z has no successor -- the server
   refuses, and the dialog must not promise something it will then be told no
   about. */
const nextLetter = (l) => (l === "Z" ? "…" : String.fromCharCode(l.charCodeAt(0) + 1));

const blockName = (system, block) =>
  (STATE.blocks.find((b) => b.system === system && b.block === block && b.car === STATE.car.code)
    || {}).name || "";

/* The form element is rebuilt on every render, so binding to it here is safe.
   The ACTION buttons are not bound here -- see wireDrawer(), which delegates
   from #drawerBody once. Re-binding that element on every render is how you
   end up deleting a record three times from one click. */
function wireRecordEditForm(r) {
  const form = $("#recEdit");
  if (form) form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#d-save");
    if (!btn) return;
    const html = btn.innerHTML;
    btn.disabled = true; btn.textContent = "Saving…";
    try {
      const { record } = await api(`/api/records/${encodeURIComponent(r.base)}`, {
        method: "PATCH",
        body: {
          description: $("#d-desc").value.trim(),
          material: $("#d-material").value.trim(),
          process: $("#d-process").value,
          vendor: $("#d-vendor").value.trim(),
          qty_per_car: $("#d-qty").value,
          legacy_ref: $("#d-legacy").value.trim(),
          in_cad: $("#d-incad").checked,
          drawing_done: $("#d-drawing").checked,
          in_cost_report: $("#d-cost").checked,
          notes: $("#d-notes").value,
        },
      });
      toast(`Saved <b>${esc(record.number)}</b>`, "ok");
      refreshCurrentView();
      openRecord(r.base);
    } catch (err) {
      $("#d-result").innerHTML = msg("error", esc(err.message));
      btn.disabled = false; btn.innerHTML = html;
    }
  });

}

function wireDrawer() {
  $("#drawerClose").addEventListener("click", closeDrawer);
  $("#drawerScrim").addEventListener("click", closeDrawer);
  $("#drawer").addEventListener("keydown", (e) => {
    // Not while the confirm dialog is up: Escape belongs to whichever layer is
    // on top, and closing the drawer out from under an open dialog is a mess.
    if (e.key === "Escape" && !confirmState) { e.preventDefault(); closeDrawer(); }
  });

  $("#drawerBody").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn || !DRAWER) return;
    const r = DRAWER.record;
    const act = btn.dataset.act;

    if (act === "reset") return openRecord(r.base);

    if (act === "link") {
      const url = `${location.origin}/#${RECORD_HASH}${encodeURIComponent(r.base)}`;
      try {
        await navigator.clipboard.writeText(url);
        toast(`Link to <b>${esc(r.number)}</b> copied`, "ok");
      } catch { toast("Could not copy — the browser blocked clipboard access.", "error"); }
      return;
    }

    if (act === "supersede") {
      const target = $("#d-supersedes").value.trim().toUpperCase();
      try {
        await api(`/api/records/${encodeURIComponent(r.base)}`,
                  { method: "PATCH", body: { supersedes: target } });
        toast(target ? `Now supersedes <b>${esc(target)}</b>` : "Lineage cleared", "ok");
        refreshCurrentView();
        openRecord(r.base);
      } catch (err) {
        $("#d-supersede-result").innerHTML = msg("error", esc(err.message));
      }
      return;
    }

    if (act === "revise") {
      const done = await openConfirm({
        title: "Bump the revision?",
        tone: "warn", icon: "bump",
        desc: r.released
          ? `Released, so the letter moves: ${r.rev_num}${r.rev_letter} → ${r.rev_num}${nextLetter(r.rev_letter)}.`
          : `Not released, so the number moves: ${r.rev_num}${r.rev_letter} → ${r.rev_num + 1}A.`,
        target: numBtn(r.number) + `<span class="modal-target-desc">${esc(r.description)}</span>`,
        reason: "required",
        reasonPlaceholder: "Widened the bolt pattern to 4×",
        confirmLabel: "Bump revision",
        run: ({ reason }) => api(`/api/records/${encodeURIComponent(r.base)}/revise`,
                                 { method: "POST", body: { reason } }),
      });
      if (done) { toast(`Now at rev <b>${esc(done.record.rev_num + done.record.rev_letter)}</b>`, "ok");
                  refreshCurrentView(); openRecord(r.base); }
      return;
    }

    if (act === "release") {
      const done = await openConfirm({
        title: "Release to manufacturing?",
        tone: "warn", icon: "stamp",
        desc: `This freezes rev ${r.rev_num} and flips which half of the revision moves from now on.`,
        target: numBtn(r.number) + `<span class="modal-target-desc">${esc(r.description)}</span>`,
        warn: `After release, changes bump the <b>letter</b> (<code>${r.rev_num}A → ${r.rev_num}B</code>)
               instead of the number. A letter change means parts already exist to the old drawing.
               There is no un-release.`,
        reason: "none",
        confirmLabel: "Release",
        run: () => api(`/api/records/${encodeURIComponent(r.base)}/release`, { method: "POST", body: {} }),
      });
      if (done) { toast(`Released <b>${esc(r.number)}</b>`, "ok"); refreshCurrentView(); openRecord(r.base); }
      return;
    }

    if (act === "void") {
      const done = await openConfirm({
        title: "Void this number?",
        tone: "danger", icon: "ban",
        desc: "The record stays in the registry, marked void, so the number can still be looked up.",
        target: numBtn(r.number) + `<span class="modal-target-desc">${esc(r.description)}</span>`,
        warn: `The number is <b>burned forever</b> — it will never be issued again, and the gap it
               leaves in the sequence is correct. If the record should never have existed at all,
               delete it instead.`,
        reason: "required",
        reasonPlaceholder: "Design cancelled — replaced by the one-piece upright",
        confirmLabel: "Void this number",
        run: ({ reason }) => api(`/api/records/${encodeURIComponent(r.base)}/void`,
                                 { method: "POST", body: { reason } }),
      });
      if (done) { toast(`Voided <b>${esc(r.number)}</b>`, "ok"); refreshCurrentView(); openRecord(r.base); }
      return;
    }

    if (act === "delete") {
      const kids = (DRAWER.children || []).length;
      const done = await openConfirm({
        title: "Delete this record?",
        tone: "danger", icon: "trash",
        desc: "It leaves the registry, the tree, search, and the CSV export. This cannot be undone.",
        target: numBtn(r.number) + `<span class="modal-target-desc">${esc(r.description)}</span>`,
        warn: `The number <b>stays burned</b> — ${esc(r.number)} will never be issued to anything
               else, so the gap it leaves is correct and expected.${kids
                 ? ` <br><br>The ${kids} part${kids === 1 ? "" : "s"} numbered inside this assembly
                     are <b>not</b> deleted — they keep their numbers and stay in the registry.` : ""}`,
        reason: "optional",
        reasonPlaceholder: "Wrong subsystem — reissued under SU",
        phrase: CONFIRM_PHRASE,
        confirmLabel: "Delete permanently",
        run: ({ reason }) => api(`/api/records/${encodeURIComponent(r.base)}`,
                                 { method: "DELETE", body: { confirm: CONFIRM_PHRASE, reason } }),
      });
      if (done) {
        toast(`Deleted <b>${esc(r.number)}</b>`, "ok");
        bumpCount("active_records", -1);
        closeDrawer();
        refreshCurrentView();
      }
    }
  });

  $("#drawerBody").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-vact]");
    if (!btn || !VENDOR) return;
    const vp = VENDOR;

    if (btn.dataset.vact === "reset") return openVendorPart(vp.number);

    if (btn.dataset.vact === "delete") {
      const done = await openConfirm({
        title: "Delete this vendor part?",
        tone: "danger", icon: "trash",
        desc: "It leaves the registry and the cost report export. This cannot be undone.",
        target: numBtn(vp.number) + `<span class="modal-target-desc">${esc(vp.description)}</span>`,
        warn: `This number is <b>not</b> burned — we never invented it. Register the same part
               again later and it comes back on the same number.`,
        reason: "none",
        phrase: CONFIRM_PHRASE,
        confirmLabel: "Delete permanently",
        run: () => api(`/api/vendor-parts/${encodeURIComponent(vp.number)}`,
                       { method: "DELETE", body: { confirm: CONFIRM_PHRASE } }),
      });
      if (done) {
        toast(`Deleted <b>${esc(vp.number)}</b>`, "ok");
        bumpCount("vendor_records", -1);
        closeDrawer();
        loadVendorParts();
      }
    }
  });
}

/* ---------------------------------------------------------------------------
   VENDOR PART DRAWER

   Same shell, different rules. The number is not editable and never will be:
   `MMC-94900A029` is McMaster's number, not ours, and it is what the BOM
   matches on. A wrong vendor or a wrong vendor PN is a delete and a re-add,
   which costs nothing precisely because we never invented the number.

   For the same reason a deleted vendor part leaves no tombstone. Register the
   same bolt again next season and it must land on the same number.
   --------------------------------------------------------------------------- */
let VENDOR = null;

const canEditVendor = (vp) => {
  const u = STATE.user;
  if (!u || !vp) return false;
  if (u.role === "admin") return true;
  if (vp.owner_email && vp.owner_email === u.email) return true;
  return u.role === "lead" && (u.subsystems || []).includes(vp.system);
};

async function openVendorPart(number) {
  drawerBase = null;
  DRAWER = null;
  openDrawer("Vendor part", number);
  try {
    const { vendor_parts } = await api(`/api/vendor-parts?q=${encodeURIComponent(number)}`);
    const vp = vendor_parts.find((v) => v.number === number);
    if (!vp) throw new Error(`No vendor part ${number}.`);
    renderVendorDrawer(vp);
  } catch (e) {
    $("#drawerBody").innerHTML = msg("error", esc(e.message));
  }
}

function renderVendorDrawer(vp) {
  VENDOR = vp;
  const editable = canEditVendor(vp);
  $("#drawerEyebrow").textContent = `Vendor part · ${vp.acronym}`;
  $("#drawerTitle").textContent = vp.number;

  $("#drawerBody").innerHTML = `
    <div class="drawer-hero">
      ${numBtn(vp.number)}
      <div class="drawer-pills">
        <span class="pill released">${esc(vp.acronym)}</span>
        ${vp.modified ? `<span class="pill superseded">we modify it</span>` : ""}
        ${vp.in_cost_report ? `<span class="pill active">cost report</span>` : ""}
      </div>
    </div>

    ${editable ? "" : msg("info",
      `<b>${esc(vp.owner_email || "Someone else")}</b> registered this. Only they or an admin can change it.`)}

    <form id="vendEdit" class="drawer-section" autocomplete="off">
      <h3>Details</h3>
      ${msg("info", `The number itself cannot be edited — <b>${esc(vp.number)}</b> is
        ${esc(vp.acronym)}'s own number and is what the BOM matches on. If the vendor or the
        vendor's part number is wrong, delete this and register it again.`)}
      <div class="field mt-3"><label for="v-e-desc">Description</label>
        <input type="text" id="v-e-desc" maxlength="200" value="${esc(vp.description)}" ${editable ? "" : "disabled"}></div>
      <div class="grid two mt-3">
        <div class="field"><label for="v-e-qty">Qty per car</label>
          <input type="number" id="v-e-qty" min="1" step="1" value="${esc(vp.qty_per_car ?? "")}" ${editable ? "" : "disabled"}></div>
        <div class="field"><label for="v-e-used">Used in <span class="hint">— assembly number</span></label>
          <input type="text" id="v-e-used" class="mono" value="${esc(vp.used_in || "")}" placeholder="18-SU-AS0103" ${editable ? "" : "disabled"}></div>
      </div>
      <div class="field mt-3"><label for="v-e-system">Used by</label>
        <select id="v-e-system" ${editable ? "" : "disabled"}>
          <option value="">—</option>
          ${Object.values(STATE.systems).map((s) => `<option value="${esc(s.code)}"
            ${s.code === vp.system ? "selected" : ""}>${esc(s.code)} — ${esc(s.name)}</option>`).join("")}
        </select></div>
      <div class="checks mt-4">
        <label><input type="checkbox" id="v-e-cost" ${vp.in_cost_report ? "checked" : ""} ${editable ? "" : "disabled"}> In the cost report</label>
      </div>
      <div class="field mt-4"><label for="v-e-notes">Notes</label>
        <textarea id="v-e-notes" ${editable ? "" : "disabled"}>${esc(vp.notes || "")}</textarea></div>
      ${editable ? `<div class="row end mt-4">
        <button type="button" class="btn ghost" data-vact="reset">Discard changes</button>
        <button type="submit" class="btn" id="v-e-save">${ICON.save}Save changes</button>
      </div>` : ""}
      <div id="v-e-result"></div>
    </form>

    <div class="drawer-section">
      <h3>Where this sits</h3>
      <dl class="kv">
        <dt>Vendor</dt><dd>${esc(vp.acronym)}</dd>
        <dt>Their number</dt><dd class="mono">${esc(vp.vendor_pn)}</dd>
        <dt>Car</dt><dd>${esc(vp.car ? `SR-${vp.car}` : "—")}</dd>
        <dt>Subsystem</dt><dd>${esc(vp.system ? `${vp.system} ${systemName(vp.system)}` : "—")}</dd>
        <dt>Added by</dt><dd>${esc(vp.owner_email || "—")}</dd>
        <dt>Added</dt><dd>${esc(vp.created_at || "—")}</dd>
      </dl>
    </div>

    ${editable ? `<div class="drawer-section danger-zone">
      <h3>Danger zone</h3>
      <div class="danger-row">
        <div>
          <b>Delete this vendor part</b>
          <p class="sub mb-0">It leaves the registry and the cost report export. Unlike a part
            number we issued, this number is <b>not</b> burned — ${esc(vp.acronym)} still sells the
            thing, so registering it again later gives back the same number.</p>
        </div>
        <button type="button" class="btn danger sm" data-vact="delete">${ICON.trash}Delete</button>
      </div>
    </div>` : ""}`;

  const form = $("#vendEdit");
  if (form) form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#v-e-save");
    const html = btn.innerHTML;
    btn.disabled = true; btn.textContent = "Saving…";
    try {
      await api(`/api/vendor-parts/${encodeURIComponent(vp.number)}`, {
        method: "PATCH",
        body: {
          description: $("#v-e-desc").value.trim(),
          qty_per_car: $("#v-e-qty").value,
          used_in: $("#v-e-used").value.trim(),
          system: $("#v-e-system").value,
          in_cost_report: $("#v-e-cost").checked,
          notes: $("#v-e-notes").value,
        },
      });
      toast(`Saved <b>${esc(vp.number)}</b>`, "ok");
      loadVendorParts();
      openVendorPart(vp.number);
    } catch (err) {
      $("#v-e-result").innerHTML = msg("error", esc(err.message));
      btn.disabled = false; btn.innerHTML = html;
    }
  });
}


/* ===========================================================================
   COMMAND PALETTE  —  Ctrl-K / Cmd-K

   The interaction model is the one from the 21st.dev "Omni Command Palette":
   fuzzy-ranked groups in a fixed order, match highlighting, recents when the
   query is empty, wrap-around arrow navigation, and a footer that teaches the
   keys. Rebuilt here in plain DOM because this project ships no build step, so
   a React component was never an option -- see the note at the top of the file.

   Three sources, cheapest first so the list is never empty while waiting:
     Pages     — read straight off the nav, so it cannot drift from it
     Actions   — the things buried on a page you are not currently looking at
     Registry  — /api/search, debounced, folded in when it lands
   =========================================================================== */

const OMNI_RECENTS_KEY = "fsae.omni.recents";
const OMNI_MAX_RECENTS = 5;

let omniIsOpen = false;
let omniItems = [];       // flat, in render order -- the index IS the position
let omniActive = 0;
let omniTimer = null;
let omniSeq = 0;          // guards against a slow response overwriting a fast one
let omniRestoreFocus = null;

/* --- fuzzy ranking -------------------------------------------------------
   Substring beats subsequence; earlier beats later; runs and word-starts earn
   a bonus. Returns the matched character positions so they can be marked. */
function fuzzyScore(query, text, keywords = []) {
  const q = query.trim().toLowerCase();
  const t = text.toLowerCase();
  if (!q) return { score: 0, indices: [] };

  let score = 0;
  const indices = [];
  const at = t.indexOf(q);

  if (at >= 0) {
    score += 100 + Math.max(0, 20 - at);
    for (let i = 0; i < q.length; i++) indices.push(at + i);
  } else {
    let pos = 0, run = 0;
    for (const c of q) {
      const found = t.indexOf(c, pos);
      if (found === -1) { score -= 5; continue; }
      indices.push(found);
      run = found === pos ? run + 2 : 0;
      score += 2 + run;
      if (found === 0 || /[\s\-_/.]/.test(text[found - 1])) score += 3;
      pos = found + 1;
    }
  }
  for (const k of keywords) {
    const kk = String(k).toLowerCase();
    if (kk.includes(q) || q.includes(kk)) score += 8;
  }
  return { score, indices: [...new Set(indices)].sort((a, b) => a - b) };
}

function highlight(label, indices) {
  if (!indices || !indices.length) return esc(label);
  const hit = new Set(indices);
  let out = "", run = "";
  for (let i = 0; i < label.length; i++) {
    if (hit.has(i)) { run += label[i]; continue; }
    if (run) { out += `<mark>${esc(run)}</mark>`; run = ""; }
    out += esc(label[i]);
  }
  return run ? out + `<mark>${esc(run)}</mark>` : out;
}

/** Rank and mark one group. Used for Pages and Actions, whose labels are
    prose and where a subsequence match is a genuine hit. */
function omniRank(items, q) {
  if (!q) return items.map((it) => ({ ...it, html: esc(it.label) }));
  return items
    .map((it) => {
      const { score, indices } = fuzzyScore(q, it.label, it.keywords || []);
      return { ...it, _score: score, html: highlight(it.label, indices) };
    })
    .filter((it) => it._score > 0)
    .sort((a, b) => b._score - a._score || a.label.localeCompare(b.label));
}

/** Registry results are left exactly as the API returned them: it already
    matched them (usually on the description, not the number) and already
    grouped them, so re-sorting on a fuzzy score only shuffles the groups.
    Highlighting is substring-only for the same reason -- subsequence matching
    "bellcrank" against 18-SU-010101-1A marks three unrelated characters. */
function omniMark(items, q) {
  const needle = q.trim().toLowerCase();
  return items.map((it) => {
    const at = it.label.toLowerCase().indexOf(needle);
    const indices = at < 0 ? [] : Array.from({ length: needle.length }, (_, i) => at + i);
    return { ...it, html: highlight(it.label, indices) };
  });
}

/* --- sources -------------------------------------------------------------- */

/** Derived from the nav buttons themselves, icon included, so a tab added to
    index.html appears here with no second edit. */
function omniPages() {
  return $$("#tabs button[data-view]").map((b) => ({
    id: `page:${b.dataset.view}`,
    group: "Pages",
    label: b.dataset.title,
    sub: b.dataset.crumb,
    icon: b.querySelector("svg")?.outerHTML || ICON.chevron,
    keywords: [b.dataset.view, b.textContent.trim()],
    run: () => show(b.dataset.view),
  }));
}

function omniActions() {
  const list = [
    { id: "act:search", group: "Actions", label: "Search every part number",
      icon: ICON.search, keywords: ["find", "lookup", "registry"],
      run: () => focusSearch("") },
    { id: "act:export", group: "Actions", label: "Export the registry as CSV",
      icon: ICON.download, keywords: ["csv", "download", "excel", "spreadsheet"],
      run: () => { location.href = "/api/export.csv"; toast("Export started — check your downloads.", "ok"); } },
    { id: "act:cost", group: "Actions", label: "Export the FSAE cost report",
      icon: ICON.download, keywords: ["cost", "bom", "csv", "competition", "submission"],
      run: () => { location.href = "/api/cost-report.csv"; toast("Cost report started — check your downloads.", "ok"); } },
    { id: "act:bulk", group: "Actions", label: "Generate a run of numbers from a pasted list",
      icon: ICON.rows, keywords: ["bulk", "batch", "many", "paste", "list"],
      run: () => { show("generate"); setGenMode("many"); $("#f-bulk").focus(); } },
    { id: "act:empty", group: "Actions",
      label: showEmpty() ? "Hide empty blocks in Browse" : "Show empty blocks in Browse",
      icon: ICON.rows, keywords: ["blocks", "filter", "browse"],
      run: () => {
        const box = $("#showEmpty");
        box.checked = !box.checked;
        box.dispatchEvent(new Event("change", { bubbles: true }));
        show("browse");
      } },
    { id: "act:signout", group: "Actions", label: "Sign out",
      icon: ICON.signout, keywords: ["logout", "log out", "leave"],
      run: () => (location.href = "/auth/logout") },
  ];
  if (LAST_NUMBER) {
    list.unshift({
      id: `num:${LAST_NUMBER}`, group: "Actions",
      label: `Copy ${LAST_NUMBER}`, sub: "the last number you generated",
      icon: ICON.copy, mono: false, hint: "copy",
      keywords: ["clipboard", "last", LAST_NUMBER],
      run: () => copyNumber(LAST_NUMBER),
    });
  }
  return list;
}

/** The registry itself. Enter copies the number, because that is what someone
    who just looked one up is about to do with it. */
async function omniRegistry(q) {
  const { records, legacy, vendor } = await api(`/api/search?q=${encodeURIComponent(q)}`);
  const mk = (number, description, group, sub) => ({
    id: `num:${number}`, group, label: number, sub: sub || description,
    mono: true, hint: "copy", icon: ICON.copy,
    keywords: [description],
    run: () => copyNumber(number),
  });
  return [
    ...records.slice(0, 6).map((r) => mk(r.number, r.description, `SR-${r.car}`)),
    ...legacy.slice(0, 4).map((r) =>
      mk(r.as_written || r.number, r.description, "Historical",
         `${r.description}${r.car ? ` · SR-${r.car}` : ""}`)),
    ...vendor.slice(0, 4).map((r) => mk(r.number, r.description, "Vendor parts")),
  ];
}

/* --- recents -------------------------------------------------------------- */
function omniReadRecents() {
  try { return JSON.parse(localStorage.getItem(OMNI_RECENTS_KEY) || "[]"); } catch { return []; }
}

/** Stored as ids, then rebuilt against the live sources. A stored action whose
    id no longer exists simply drops out instead of throwing on click. */
function omniRecentItems() {
  const actions = omniActions();
  const pages = omniPages();
  return omniReadRecents().map((r) => {
    if (r.id.startsWith("page:")) {
      const page = pages.find((p) => p.id === r.id);
      return page && { ...page, group: "Recent" };
    }
    if (r.id.startsWith("num:")) {
      const number = r.id.slice(4);
      return { id: r.id, group: "Recent", label: number, sub: r.sub || "Copy this number",
               mono: true, hint: "copy", icon: ICON.copy, run: () => copyNumber(number) };
    }
    const act = actions.find((a) => a.id === r.id);
    return act && { ...act, group: "Recent" };
  }).filter(Boolean);
}

function omniRemember(item) {
  const entry = { id: item.id, sub: item.sub };
  const next = [entry, ...omniReadRecents().filter((r) => r.id !== entry.id)]
    .slice(0, OMNI_MAX_RECENTS);
  try { localStorage.setItem(OMNI_RECENTS_KEY, JSON.stringify(next)); } catch { /* private mode */ }
}

/* --- render --------------------------------------------------------------- */
/* The registry lookup is the slow source, and it lands after pages and
   actions have already rendered. Before this flag the palette said "Nothing
   matches" for the moment in between and then results appeared from nowhere
   -- a search that looked like it had finished, and found nothing. */
let omniPending = false;
const OMNI_SEARCHING = `<div class="omni-pending" role="status">Searching the registry…</div>`;

function omniRender(q) {
  const list = $("#omniList");

  if (!omniItems.length) {
    list.innerHTML = omniPending ? OMNI_SEARCHING : `<div class="omni-empty">${q
      ? `Nothing matches “${esc(q)}”.`
      : "Type to search the registry, or pick a page below."}</div>`;
    $("#omniInput").removeAttribute("aria-activedescendant");
    return;
  }

  // Group headings in first-appearance order; omniItems is already in the
  // order the groups should appear, so a single pass is enough.
  let html = "", lastGroup = null;
  omniItems.forEach((it, i) => {
    if (it.group !== lastGroup) {
      html += `<div class="omni-group-label">${esc(it.group)}</div>`;
      lastGroup = it.group;
    }
    // tabindex -1: options are reached with the arrow keys, not with Tab.
    // That is what role="listbox" promises, and it keeps the trap to two stops.
    html += `<button type="button" class="omni-item" role="option" tabindex="-1"
        id="omni-opt-${i}" data-i="${i}" aria-selected="${i === omniActive}">
        ${it.icon}
        <span class="omni-item-body">
          <span class="omni-label${it.mono ? " mono" : ""}">${it.html || esc(it.label)}</span>
          ${it.sub ? `<span class="omni-sub">${esc(it.sub)}</span>` : ""}
        </span>
        ${it.hint ? `<span class="omni-hint"><span class="kbd">${esc(it.hint)}</span></span>` : ""}
      </button>`;
  });
  list.innerHTML = html + (omniPending ? OMNI_SEARCHING : "");
  $("#omniInput").setAttribute("aria-activedescendant", `omni-opt-${omniActive}`);
}

function omniSelect(i) {
  if (!omniItems.length) return;
  omniActive = (i + omniItems.length) % omniItems.length;
  $$("#omniList .omni-item").forEach((b, n) =>
    b.setAttribute("aria-selected", n === omniActive ? "true" : "false"));
  $(`#omniList .omni-item[data-i="${omniActive}"]`)?.scrollIntoView({ block: "nearest" });
  $("#omniInput").setAttribute("aria-activedescendant", `omni-opt-${omniActive}`);
}

/* --- query ---------------------------------------------------------------- */
function omniQuery() {
  const q = $("#omniInput").value.trim();

  // Local sources are synchronous, so the list never blinks empty.
  const local = [
    ...(q ? [] : omniRecentItems()),
    ...omniRank(omniPages(), q),
    ...omniRank(omniActions(), q),
  ];
  omniItems = local;
  omniActive = 0;

  clearTimeout(omniTimer);
  omniPending = q.length >= 2;
  omniRender(q);
  if (!omniPending) { omniSeq++; return; }

  const seq = ++omniSeq;
  omniTimer = setTimeout(async () => {
    let remote = [];
    try {
      remote = omniMark(await omniRegistry(q), q);
    } catch {
      /* Deliberately quiet: a failed lookup must still leave Pages and
         Actions usable. Anything worth acting on shows up on the Search page. */
    }
    // A stale response must not replace a newer one, and must not repaint a
    // palette the user has already closed.
    if (seq !== omniSeq || !omniIsOpen) return;
    omniPending = false;
    omniItems = [...local, ...remote];
    omniRender(q);
  }, 160);
}

function omniExec(i) {
  const item = omniItems[i];
  if (!item) return;
  omniRemember(item);
  omniHide();
  item.run();
}

/* --- open / close --------------------------------------------------------- */
function omniShow() {
  if (omniIsOpen) return;
  omniRestoreFocus = document.activeElement;
  omniIsOpen = true;
  $("#omni").hidden = false;
  document.body.classList.add("omni-lock");
  const input = $("#omniInput");
  input.value = "";
  omniQuery();
  input.focus();
}

function omniHide() {
  if (!omniIsOpen) return;
  omniIsOpen = false;
  omniSeq++;                       // abandon any in-flight lookup
  clearTimeout(omniTimer);
  $("#omni").hidden = true;
  document.body.classList.remove("omni-lock");
  // Put the caret back where it was, or the keyboard user is stranded at the
  // top of the document after every command.
  if (omniRestoreFocus && omniRestoreFocus.isConnected) omniRestoreFocus.focus();
  omniRestoreFocus = null;
}

function wireOmni() {
  // Label the shortcut with the key this machine actually has.
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  $("#omniKey").textContent = mac ? "⌘K" : "Ctrl K";

  $("#omniOpen").addEventListener("click", omniShow);
  $("#omniClose").addEventListener("click", omniHide);
  $("#omniScrim").addEventListener("click", omniHide);
  $("#omniInput").addEventListener("input", omniQuery);

  $("#omniInput").addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); omniSelect(omniActive + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); omniSelect(omniActive - 1); }
    else if (e.key === "Home") { e.preventDefault(); omniSelect(0); }
    else if (e.key === "End") { e.preventDefault(); omniSelect(omniItems.length - 1); }
    else if (e.key === "Enter") { e.preventDefault(); omniExec(omniActive); }
  });

  const list = $("#omniList");
  list.addEventListener("mousemove", (e) => {
    const b = e.target.closest(".omni-item");
    if (b && Number(b.dataset.i) !== omniActive) omniSelect(Number(b.dataset.i));
  });
  list.addEventListener("click", (e) => {
    const b = e.target.closest(".omni-item");
    if (b) omniExec(Number(b.dataset.i));
  });

  // Two tab stops only -- the options are arrow-key territory (see omniRender).
  $("#omni").addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    e.preventDefault();
    const stops = [$("#omniInput"), $("#omniClose")];
    const i = stops.indexOf(document.activeElement);
    stops[(i + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
  });

  document.addEventListener("keydown", (e) => {
    // Never over a confirm dialog. That dialog is asking a yes/no question and
    // owns the keyboard until it is answered; opening a search panel on top of
    // it leaves an unanswered alertdialog underneath with focus stolen.
    if (confirmState) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      omniIsOpen ? omniHide() : omniShow();
      return;
    }
    if (e.key === "Escape" && omniIsOpen) { e.preventDefault(); omniHide(); return; }
    // "/" is the other muscle memory for search, but only when the user is not
    // already typing into something.
    if (e.key === "/" && !omniIsOpen && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const t = e.target;
      if (t.closest("input, textarea, select") || t.isContentEditable) return;
      e.preventDefault();
      omniShow();
    }
  });
}

/* signInScreen() and setupScreen() used to live here. They are gone: the
   Worker now renders both before the app shell is ever sent (src/pages.js), so
   a signed-out browser never receives this file at all. */

boot();
