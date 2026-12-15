/**
 * Browser smoke test.
 *
 * `npm test` checks the numbering rules in isolation; nothing checked that the
 * page a person actually uses still works. This drives a real Chrome over the
 * DevTools protocol: it clicks, types, presses keys, and fails on any console
 * error or uncaught exception along the way.
 *
 * Run it against a local dev server that has the sign-in bypass on:
 *
 *   npx wrangler dev --port 8788 \
 *     --var DEV_EMAIL:you@sjsu.edu --var GOOGLE_CLIENT_ID:
 *   npm run smoke
 *
 * (GOOGLE_CLIENT_ID must be empty -- src/auth.js disables the bypass the
 * moment real sign-in is configured, which is the point of it.)
 *
 * Screenshots of each view land in tests/screens/ for eyeballing.
 * Chrome is launched and killed by this script; nothing to set up.
 */
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// fileURLToPath, not url.pathname: the checkout lives under "FSAE-Master Parts"
// and .pathname hands back the space percent-encoded, which no fs call decodes.
const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));

// The member steps near the end need the dev user to be a plain member for a
// while, and the API rightly refuses to let anyone demote themselves. So they
// flip the role in the local database `wrangler dev` is serving -- the one
// place this script touches the database directly -- and always put it back.
const localSql = (q) => execFileSync("npx",
  ["wrangler", "d1", "execute", "fsae-parts", "--local", "--command", q],
  { cwd: here("../"), stdio: "ignore" });

const CHROME = process.env.CHROME ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PROFILE = here("./.chrome-smoke/");
const PORT = 9222;

mkdirSync(here("./screens/"), { recursive: true });
rmSync(PROFILE, { recursive: true, force: true });

const chrome = spawn(CHROME, [
  "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "about:blank",
], { stdio: "ignore" });

// Chrome may still be flushing the profile as we tear down; a leftover temp
// directory is not worth failing an otherwise green run over. It is gitignored.
const stop = () => {
  try { chrome.kill(); } catch {}
  try { rmSync(PROFILE, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
};
process.on("exit", stop);

// Wait for the debugger to answer rather than guessing at a sleep.
for (let i = 0; ; i++) {
  try { await fetch(`http://127.0.0.1:${PORT}/json/version`); break; }
  catch { if (i > 60) { console.error("Chrome never opened its debug port."); process.exit(1); } }
  await new Promise((r) => setTimeout(r, 250));
}


const BASE = process.env.BASE || "http://127.0.0.1:8788";
const OUT = here("./screens/");

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));

let id = 0;
const pending = new Map();
const problems = [];
/** > 0 while a step is deliberately provoking an HTTP error. */
let expectRefusals = 0;
const expectRefusal = async (fn) => {
  expectRefusals++;
  try { return await fn(); } finally { expectRefusals--; }
};

ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
    return;
  }
  if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type)) {
    problems.push(`console.${m.params.type}: ` +
      m.params.args.map((a) => a.value ?? a.description ?? a.type).join(" "));
  }
  if (m.method === "Runtime.exceptionThrown") {
    const d = m.params.exceptionDetails;
    problems.push(`uncaught: ${d.exception?.description || d.text}`);
  }
  if (m.method === "Log.entryAdded" && ["error"].includes(m.params.entry.level)) {
    // A test that is deliberately checking a refusal (the training gate 403s
    // an un-onboarded issue attempt) still trips Chrome's network logger. Any
    // OTHER network error in the same window is still a real failure, so the
    // window is opened as narrowly as possible — see expectRefusal().
    if (expectRefusals > 0 && m.params.entry.source === "network") return;
    problems.push(`log.${m.params.entry.source}: ${m.params.entry.text}`);
  }
};

// Every DevTools call gets a deadline. Without one, a call that is never
// answered -- a dead dev server, a laptop that slept mid-run -- hangs the run
// forever instead of failing the step it was in.
const CDP_TIMEOUT_MS = 45_000;
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const n = ++id;
    const timer = setTimeout(() => {
      pending.delete(n);
      reject(new Error(`${method} got no answer in ${CDP_TIMEOUT_MS / 1000}s`));
    }, CDP_TIMEOUT_MS);
    pending.set(n, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    ws.send(JSON.stringify({ id: n, method, params }));
  });

const evaluate = async (expr) => {
  const r = await send("Runtime.evaluate", {
    expression: `(async () => { ${expr} })()`,
    awaitPromise: true, returnByValue: true,
  });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || "eval failed");
  return r.result.value;
};

const shot = async (name) => {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${OUT}/${name}.png`, Buffer.from(data, "base64"));
  // getComputedStyle, not el.hidden: an author `display` rule beats the UA's
  // [hidden] and leaves the property saying "hidden" while the box is painted.
  const onb = await evaluate(`
    const el = document.querySelector("#onboarding");
    return !!el && getComputedStyle(el).display !== "none";`).catch(() => false);
  if (onb && !name.startsWith("onboarding")) shots.push(name);
};
const shots = [];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A real reload, driven from outside the page. location.reload() inside
// evaluate() tears down the very context the evaluation is waiting in.
const reload = async (ms) => { await send("Page.reload", { ignoreCache: true }); await sleep(ms); };

/**
 * Can a person actually reach the bottom of this box?
 *
 * Not "does it have overflow: auto" -- it did, on all four of these, and the
 * content was still unreachable. A flex or grid item defaults to
 * min-height: auto, so a scroll container inside one never gets a height
 * below its content and never has anything to scroll. Nothing errors; the
 * wheel just does nothing. The only honest test is to try to scroll it.
 */
const reach = (sel) => evaluate(`
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return { missing: true, ok: false };
  const r = el.getBoundingClientRect();
  // A box that is not on screen cannot be judged, and must not be reported as
  // fine. Without this the overlay check passed while measuring a closed
  // drawer -- zero height, no overflow, "ok".
  if (r.height < 2) return { hidden: true, ok: false };
  // Both failure modes, because they are different shapes:
  //   spills  -- min-height: auto let the box grow past the viewport. It then
  //              reports NO overflow (it is as tall as its content), so
  //              checking scrollHeight alone would pass while the bottom of
  //              the content sits off-screen and unreachable.
  //   stuck   -- the box is the right size, has overflow, and will not move.
  const spills = r.bottom > window.innerHeight + 2;
  const overflow = el.scrollHeight - el.clientHeight;
  el.scrollTop = 99999;
  const moved = el.scrollTop;
  el.scrollTop = 0;
  return { overflow, moved, spills, bottom: Math.round(r.bottom), vh: window.innerHeight,
           ok: !spills && (overflow <= 1 || moved > 0) };`);

await send("Runtime.enable");
await send("Page.enable");
await send("Log.enable");
await send("Network.enable");
// Otherwise a cached style.css silently tests the previous run's CSS.
await send("Network.setCacheDisabled", { cacheDisabled: true });
const desktop = { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false };
await send("Emulation.setDeviceMetricsOverride", desktop);

// --- the run -------------------------------------------------------------
const steps = [];
const step = async (name, fn) => {
  const before = problems.length;
  // Progress on stderr, so a stuck run says where it is stuck and the summary
  // on stdout stays clean.
  process.stderr.write(`… ${name}\n`);
  try { await fn(); steps.push([name, problems.length === before ? "ok" : "console output"]); }
  catch (e) { steps.push([name, `FAILED: ${e.message}`]); }
};

await step("load app shell", async () => {
  // about:blank first: navigating between two URLs that differ only in the
  // fragment is a same-document navigation, so the page would never reload and
  // the run would silently test whatever was already there.
  await send("Page.navigate", { url: "about:blank" });
  await sleep(300);
  await evaluate(`localStorage.clear();`).catch(() => {});
  await send("Page.navigate", { url: BASE + "/#generate" });
  await sleep(2500);
  // A real boot check: #carName is filled by boot(), not present in the HTML.
  const car = await evaluate(`return document.querySelector("#carName").textContent;`);
  if (car === "Loading" || !car) throw new Error("boot() never completed");
  const onGenerate = await evaluate(`return !document.querySelector("#view-generate").hidden;`);
  if (!onGenerate) throw new Error("did not land on the Generate view");
});
// --- first-run training --------------------------------------------------
// Has to come before anything else clicks: the overlay is opaque and covers
// the whole app, which is the point of it.
//
// Whether it appears depends on members.onboarded_at for the dev user, so the
// strong first-run assertions run only when it is actually up. Reset it with
//   wrangler d1 execute fsae-parts --local --command "UPDATE members SET onboarded_at = NULL"
// to exercise that path. The replay path below always runs.
const trainingWasUp = await evaluate(`return !document.querySelector("#onboarding").hidden;`);

await step("the training gates a member who has not done it", async () => {
  if (!trainingWasUp) {
    // Then it must be because the server says this account is already done.
    const done = await evaluate(`
      const r = await fetch("/api/onboarding", { method: "POST",
        headers: { "content-type": "application/json" }, body: "{}" });
      return (await r.json()).already === true;`);
    if (!done) throw new Error("no training shown, and the server does not think it was completed");
    return;
  }
  await shot("onboarding-open");

  // The API must refuse to mint a number while the training is unfinished —
  // otherwise the overlay is decoration, not a gate.
  const refused = await expectRefusal(() => evaluate(`
    const r = await fetch("/api/records", { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind:"part", system:"SU", block:"01", assy:"01", description:"gate probe" }) });
    return r.status;`));
  if (refused !== 403) throw new Error(`issuing returned ${refused}, expected 403 before training`);

  const steps = await evaluate(`return document.querySelectorAll("#onbSteps li").length;`);
  if (steps < 5) throw new Error(`only ${steps} training steps`);

  // The number diagram explains a different segment per tap.
  await evaluate(`document.querySelector("#onbNext").click(); await new Promise(r=>setTimeout(r,400));`);
  const first = await evaluate(`return document.querySelector("#numdiagNote").textContent.trim();`);
  await evaluate(`document.querySelectorAll(".numseg")[3].click(); await new Promise(r=>setTimeout(r,250));`);
  const second = await evaluate(`return document.querySelector("#numdiagNote").textContent.trim();`);
  if (!first || first === second) throw new Error("tapping a number segment explained nothing new");

  // Walk to the check.
  await evaluate(`
    for (let i = 0; i < 5; i++) {
      document.querySelector("#onbNext").click();
      await new Promise(r=>setTimeout(r,300));
    }`);
  const onQuiz = await evaluate(`return document.querySelectorAll(".quiz").length;`);
  if (onQuiz !== 3) throw new Error(`expected 3 questions on the last step, found ${onQuiz}`);
  if (!(await evaluate(`return document.querySelector("#onbNext").disabled;`)))
    throw new Error("Finish was live before any question was answered");

  // A wrong answer explains itself and keeps Finish shut.
  await evaluate(`
    document.querySelector('input[name="q-burned"][value="1"]').click();
    await new Promise(r=>setTimeout(r,350));`);
  const why = await evaluate(`return document.querySelector('.quiz[data-q="0"] .msg-warn')?.textContent || "";`);
  if (!/numbers came back/.test(why)) throw new Error("a wrong answer was not explained");
  if (!(await evaluate(`return document.querySelector("#onbNext").disabled;`)))
    throw new Error("Finish was live with a wrong answer standing");

  // Three questions is the tallest screen in the training. On a short laptop
  // the last one sits below the fold, and it has to be possible to get to it.
  await send("Emulation.setDeviceMetricsOverride",
    { width: 1280, height: 680, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const scrollable = await reach("#onbScroll");
  await send("Emulation.setDeviceMetricsOverride", desktop);
  await sleep(300);
  if (!scrollable.ok) {
    throw new Error(scrollable.spills
      ? `the Check step spills ${scrollable.bottom - scrollable.vh}px past the viewport — ` +
        `the last question is unreachable`
      : `the Check step has ${scrollable.overflow}px below the fold and scrolled ${scrollable.moved}px`);
  }
  const lastQ = await evaluate(`
    const q = document.querySelectorAll(".quiz");
    return q.length === 3 && !!q[2].querySelector("input");`);
  if (!lastQ) throw new Error("the third question is not in the DOM");

  await evaluate(`
    for (const [n,v] of [["q-burned","0"],["q-rev","0"],["q-desc","0"]]) {
      document.querySelector('input[name="'+n+'"][value="'+v+'"]').click();
      await new Promise(r=>setTimeout(r,300));
    }`);
  if (await evaluate(`return document.querySelector("#onbNext").disabled;`))
    throw new Error("Finish stayed shut with all three right");
  await shot("onboarding-check");

  await evaluate(`document.querySelector("#onbNext").click(); await new Promise(r=>setTimeout(r,1600));`);
  // Both halves: the attribute AND the box. They came apart once already.
  const closed = await evaluate(`
    const el = document.querySelector("#onboarding");
    return { attr: el.hidden, painted: getComputedStyle(el).display !== "none" };`);
  if (!closed.attr) throw new Error("the training did not close on Finish");
  if (closed.painted) throw new Error("the training is still painted over the app after Finish");
  if (await evaluate(`return document.body.classList.contains("modal-lock");`))
    throw new Error("scroll lock was left on the body");

  // And now the same request the server refused a moment ago must go through.
  const after = await evaluate(`
    const r = await fetch("/api/records", { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind:"part", system:"SU", block:"01", assy:"01", description:"Training gate probe" }) });
    const j = await r.json();
    if (j.record) await fetch("/api/records/" + j.record.base, { method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE", reason: "smoke test cleanup" }) });
    return r.status;`);
  if (after !== 201) throw new Error(`issuing returned ${after} after the training, expected 201`);
});

await step("the intro can be replayed from Reference", async () => {
  await evaluate(`location.hash = "#reference"; await new Promise(r=>setTimeout(r,900));`);
  const btn = await evaluate(`return !!document.querySelector("#btnReplayIntro");`);
  if (!btn) throw new Error("no replay button on the Reference page");
  await evaluate(`document.querySelector("#btnReplayIntro").click(); await new Promise(r=>setTimeout(r,700));`);
  if (await evaluate(`return getComputedStyle(document.querySelector("#onboarding")).display === "none";`))
    throw new Error("replay did not open the training");
  // A replay is not a re-test: it is skimmable, so the check does not lock it.
  await evaluate(`
    for (let i = 0; i < 6; i++) {
      document.querySelector("#onbNext").click();
      await new Promise(r=>setTimeout(r,250));
    }`);
  if (await evaluate(`return document.querySelector("#onbNext").disabled;`))
    throw new Error("a replay demanded the quiz again");
  await evaluate(`document.querySelector("#onbNext").click(); await new Promise(r=>setTimeout(r,600));`);
  if (await evaluate(`return getComputedStyle(document.querySelector("#onboarding")).display !== "none";`))
    throw new Error("replay would not close");
  await evaluate(`location.hash = "#generate"; await new Promise(r=>setTimeout(r,600));`);
});

await shot("after-generate");

// --- seed ------------------------------------------------------------------
// SR-18 starts empty now (migration 0009 wiped the demo numbers), so the run
// brings its own: five parts in one group, flagged for the cost report, with
// a bellcrank among them for the search steps. Deleted again at the very end.
let seedNumbers = [];
await step("seed a group of parts to work with", async () => {
  seedNumbers = await evaluate(`
    const r = await fetch("/api/records/bulk", { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ system: "SU", block: "01", assy: "01", in_cost_report: true,
        descriptions: ["Smoke Front Bellcrank Pivot Plate", "Smoke Rear Bellcrank Pivot Plate",
                       "Smoke Pushrod Clevis", "Smoke Rocker Spacer", "Smoke Inboard Bracket"] }) });
    const j = await r.json();
    return (j.records || []).map((x) => x.number);`);
  if (seedNumbers.length !== 5) throw new Error(`seeded ${seedNumbers.length} parts, expected 5`);
  await reload(2200);
});

await step("the kind list no longer offers master assemblies", async () => {
  const kinds = await evaluate(`return [...document.querySelectorAll("#f-kind option")].map(o => o.value);`);
  if (JSON.stringify(kinds) !== JSON.stringify(["part", "assembly"]))
    throw new Error(`kind options are ${JSON.stringify(kinds)}`);
});

await step("stat tiles render on browse", async () => {
  await evaluate(`location.hash = "#browse"; await new Promise(r=>setTimeout(r,900));`);
  const n = await evaluate(`return document.querySelectorAll("#browseStats .stat").length;`);
  if (n !== 4) throw new Error(`expected 4 stat tiles, got ${n}`);
});
await shot("after-browse");

await step("tree expands and numbers are copy buttons", async () => {
  const n = await evaluate(`return document.querySelectorAll("#tree .copy-num").length;`);
  if (n < 5) throw new Error(`expected copyable numbers in the tree, got ${n}`);
});

await step("the car master sits at the top of Browse, made automatically", async () => {
  const root = await evaluate(`return document.querySelector("#tree .tree-root .copy-num")?.dataset.copy || "";`);
  if (!/^18-00-MASR18-/.test(root)) throw new Error(`car master reads "${root}"`);
  const suMaster = await evaluate(`
    return [...document.querySelectorAll("#tree .asy .head .copy-num")].map(b => b.dataset.copy)
      .find(n => n.startsWith("18-SU-MAS18")) || "";`);
  if (!suMaster) throw new Error("the Suspension master is not shown above its blocks");
});

await step("search shows the intro with example chips", async () => {
  await evaluate(`location.hash = "#search"; await new Promise(r=>setTimeout(r,500));`);
  const n = await evaluate(`return document.querySelectorAll("#searchIntro .chip").length;`);
  if (n !== 7) throw new Error(`expected 7 example chips, got ${n}`);
  const clearShown = await evaluate(`return getComputedStyle(document.querySelector("#searchClear")).display !== "none";`);
  if (clearShown) throw new Error("clear button is visible over an empty field");
});
await shot("after-search-intro");

await step("clicking an example chip runs that search", async () => {
  await evaluate(`
    document.querySelector('#searchIntro .chip[data-q="bellcrank"]').click();
    await new Promise(r=>setTimeout(r,900));`);
  const txt = await evaluate(`return document.querySelector("#searchResults .result-summary")?.textContent.trim() || "";`);
  if (!/match/.test(txt)) throw new Error(`no result summary; got "${txt}"`);
  const intro = await evaluate(`return document.querySelector("#searchIntro").innerHTML.trim().length;`);
  if (intro !== 0) throw new Error("intro should be replaced by results");
});
await shot("after-search-results");

await step("clear button restores the intro", async () => {
  await evaluate(`document.querySelector("#searchClear").click(); await new Promise(r=>setTimeout(r,300));`);
  const v = await evaluate(`return document.querySelector("#searchBox").value;`);
  const chips = await evaluate(`return document.querySelectorAll("#searchIntro .chip").length;`);
  if (v !== "" || chips !== 7) throw new Error(`clear failed: value="${v}" chips=${chips}`);
  const stillShown = await evaluate(`return getComputedStyle(document.querySelector("#searchClear")).display !== "none";`);
  if (stillShown) throw new Error("clear button stayed visible after clearing");
});

const typeSearch = (q, wait = 1400) => evaluate(`
    const b = document.querySelector("#searchBox");
    b.value = ${JSON.stringify(q)};
    b.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise(r=>setTimeout(r,${wait}));`);

await step("typing a car lists that car and sets the picker to it", async () => {
  await typeSearch("SR17");
  const got = await evaluate(`return {
    picker: document.querySelector("#searchCar").value,
    summary: document.querySelector("#searchResults .result-summary")?.textContent.replace(/\\s+/g, " ").trim() || "",
    legacyRows: document.querySelectorAll("#searchResults tbody tr").length,
    dimmed: document.querySelector("#searchResults").classList.contains("dimmed") };`);
  if (got.picker !== "17") throw new Error(`picker reads "${got.picker}", expected 17`);
  if (!/on SR-17/.test(got.summary)) throw new Error(`summary is "${got.summary}"`);
  // SR-17 has ~470 numbers; the old 100-row cap would have shown 100.
  if (got.legacyRows < 400) throw new Error(`only ${got.legacyRows} rows for SR-17`);
  if (got.dimmed) throw new Error("the results stayed dimmed after they arrived");
  await typeSearch("SR17 bellcrank");
  const narrowed = await evaluate(`return document.querySelectorAll("#searchResults tbody tr").length;`);
  if (!narrowed || narrowed >= got.legacyRows) throw new Error(`"SR17 bellcrank" gave ${narrowed} rows`);
});
await shot("after-search-car");

await step("a search of nothing but punctuation is not an error", async () => {
  await typeSearch("--");
  const err = await evaluate(`return document.querySelector("#searchResults .msg-error")?.textContent || "";`);
  if (err) throw new Error(`"--" showed an error: ${err}`);
  await evaluate(`document.querySelector("#searchClear").click(); await new Promise(r=>setTimeout(r,300));`);
  if (await evaluate(`return document.querySelector("#searchCar").value;`))
    throw new Error("clearing the search left the car filter set");
});

await step("Ctrl-K opens the palette", async () => {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "k", code: "KeyK",
    windowsVirtualKeyCode: 75, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "k", code: "KeyK",
    windowsVirtualKeyCode: 75, modifiers: 2 });
  await sleep(400);
  const open = await evaluate(`return !document.querySelector("#omni").hidden;`);
  if (!open) throw new Error("palette did not open");
  const focused = await evaluate(`return document.activeElement.id;`);
  if (focused !== "omniInput") throw new Error(`focus went to "${focused}", not the input`);
  const groups = await evaluate(`return [...document.querySelectorAll(".omni-group-label")].map(e=>e.textContent);`);
  if (!groups.includes("Pages")) throw new Error(`no Pages group; got ${JSON.stringify(groups)}`);
});
await shot("after-palette-open");

const typeOmni = (q) => evaluate(`
    const i = document.querySelector("#omniInput");
    i.value = ${JSON.stringify(q)};
    i.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise(r=>setTimeout(r,1200));`);

await step("the palette says it is still searching, rather than 'nothing matches'", async () => {
  // Read inside the 160ms debounce, before the registry could possibly answer.
  const early = await evaluate(`
    const i = document.querySelector("#omniInput");
    i.value = "rocker spacer"; i.dispatchEvent(new Event("input", { bubbles: true }));
    return { pending: !!document.querySelector("#omniList .omni-pending"),
             nothing: /Nothing matches/.test(document.querySelector("#omniList").textContent) };`);
  if (!early.pending) throw new Error("no 'Searching the registry' indicator while the lookup was out");
  if (early.nothing) throw new Error("said 'Nothing matches' before the registry had answered");
  await sleep(1300);
  const late = await evaluate(`return { pending: !!document.querySelector("#omniList .omni-pending"),
    hit: [...document.querySelectorAll("#omniList .omni-label")].some(l => /18-SU-01/.test(l.textContent)) };`);
  if (late.pending) throw new Error("the indicator stayed up after the results landed");
  if (!late.hit) throw new Error("the seeded part never appeared");
});

await step("typing searches the registry, in registry order", async () => {
  await typeOmni("bellcrank");
  const groups = await evaluate(`return [...document.querySelectorAll(".omni-group-label")].map(e=>e.textContent);`);
  if (!groups.some((g) => /SR-18/.test(g))) throw new Error(`registry results missing; groups=${JSON.stringify(groups)}`);
  // The API returns this car, then historical, then vendor. The palette must
  // not reshuffle that into score order.
  const order = groups.filter((g) => /SR-18|Historical|Vendor/.test(g));
  const want = ["SR-18", "Historical", "Vendor parts"].filter((g) => order.includes(g));
  if (JSON.stringify(order) !== JSON.stringify(want))
    throw new Error(`groups out of order: ${JSON.stringify(order)}`);
  // A description-only match must NOT scatter marks over the number.
  const marks = await evaluate(`return document.querySelectorAll("#omniList mark").length;`);
  if (marks) throw new Error(`${marks} spurious highlights on a description-only match`);
});

await step("a number fragment highlights inside the number", async () => {
  // The slot digits of a seeded part, e.g. "010101" -- whatever this run got.
  const frag = (seedNumbers[0] || "18-SU-010101-1A").slice(6, 12);
  await typeOmni(frag);
  const marked = await evaluate(`return [...document.querySelectorAll("#omniList mark")].map(m=>m.textContent);`);
  if (!marked.length) throw new Error("no highlight for a real substring match");
  if (marked.some((m) => m !== frag)) throw new Error(`highlighted the wrong run: ${JSON.stringify(marked)}`);
  await typeOmni("bellcrank");
});
await shot("after-palette-query");

await step("arrow keys move the selection and wrap", async () => {
  const first = await evaluate(`return document.querySelector('.omni-item[aria-selected="true"]').dataset.i;`);
  for (let i = 0; i < 3; i++) {
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
  }
  await sleep(200);
  const now = await evaluate(`return document.querySelector('.omni-item[aria-selected="true"]').dataset.i;`);
  const desc = await evaluate(`return document.querySelector("#omniInput").getAttribute("aria-activedescendant");`);
  if (first === now) throw new Error("selection did not move");
  if (desc !== `omni-opt-${now}`) throw new Error(`aria-activedescendant is "${desc}", expected omni-opt-${now}`);
});

await step("Escape closes it and restores focus", async () => {
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(300);
  const hidden = await evaluate(`return document.querySelector("#omni").hidden;`);
  if (!hidden) throw new Error("palette stayed open");
  const locked = await evaluate(`return document.body.classList.contains("omni-lock");`);
  if (locked) throw new Error("scroll lock was left on the body");
});

await step("palette navigates to a page and records it as recent", async () => {
  await evaluate(`
    document.querySelector("#omniOpen").click();
    await new Promise(r=>setTimeout(r,250));
    const i = document.querySelector("#omniInput");
    i.value = "vendor"; i.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise(r=>setTimeout(r,900));
    document.querySelector('.omni-item[aria-selected="true"]').click();
    await new Promise(r=>setTimeout(r,600));`);
  const hash = await evaluate(`return location.hash;`);
  if (hash !== "#vendor") throw new Error(`expected #vendor, got "${hash}"`);
  const recents = await evaluate(`return localStorage.getItem("fsae.omni.recents");`);
  if (!/page:vendor/.test(recents || "")) throw new Error(`recents not stored: ${recents}`);
});

await step("recents appear on the next open", async () => {
  await evaluate(`
    document.querySelector("#omniOpen").click();
    await new Promise(r=>setTimeout(r,350));`);
  const groups = await evaluate(`return [...document.querySelectorAll(".omni-group-label")].map(e=>e.textContent);`);
  if (groups[0] !== "Recent") throw new Error(`first group is "${groups[0]}", expected Recent`);
  await evaluate(`document.querySelector("#omniScrim").click(); await new Promise(r=>setTimeout(r,250));`);
});

await step("copying a number raises a toast", async () => {
  await evaluate(`location.hash = "#browse"; await new Promise(r=>setTimeout(r,900));
    document.querySelector("#tree .copy-num").click();
    await new Promise(r=>setTimeout(r,400));`);
  const t = await evaluate(`return document.querySelectorAll("#toasts .toast").length;`);
  if (!t) throw new Error("no toast appeared");
});
await shot("after-toast");

await step("generating a number keeps the button icon", async () => {
  await evaluate(`
    location.hash = "#generate"; await new Promise(r=>setTimeout(r,700));
    document.querySelector("#f-system").value = "SU";
    document.querySelector("#f-system").dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise(r=>setTimeout(r,700));
    document.querySelector("#f-desc").value = "Palette smoke-test bracket";
    document.querySelector("#genForm").requestSubmit();
    await new Promise(r=>setTimeout(r,1400));`);
  const num = await evaluate(`return document.querySelector("#issueResult .num")?.textContent.trim() || "";`);
  if (!/^18-/.test(num)) throw new Error(`no number issued; got "${num}"`);
  const hasIcon = await evaluate(`return !!document.querySelector("#btnIssue svg");`);
  if (!hasIcon) throw new Error("the submit button lost its icon after generating");
  const stat = await evaluate(`return document.querySelector("#countRecords").textContent;`);
  if (!stat) throw new Error("sidebar count did not update");
});
await shot("after-issue");

await step("no horizontal scroll on any view at 1440px", async () => {
  for (const view of ["generate", "browse", "search", "vendor", "reference", "admin"]) {
    await evaluate(`location.hash = "#${view}"; await new Promise(r=>setTimeout(r,900));`);
    const over = await evaluate(`return document.documentElement.scrollWidth - document.documentElement.clientWidth;`);
    // The sticky rail on Generate used to host an unconstrained table and push
    // the whole document ~400px sideways as soon as a group had parts in it.
    if (over > 1) throw new Error(`#${view} scrolls sideways by ${over}px`);
  }
});

await step("reference and admin still render", async () => {
  await evaluate(`location.hash = "#reference"; await new Promise(r=>setTimeout(r,600));`);
  const doc = await evaluate(`return document.querySelector("#view-reference").textContent.length;`);
  if (doc < 500) throw new Error("reference page is empty");
  const kbd = await evaluate(`return document.querySelectorAll("#view-reference .kbd").length;`);
  if (kbd < 5) throw new Error(`reference does not document the shortcut keys (${kbd} caps)`);
  const masters = await evaluate(`return [...document.querySelectorAll("#view-reference .copy-num")].map(b => b.dataset.copy);`);
  for (const want of ["18-SU-MAS18-1A", "18-EV-MAE18-1A", "18-00-MASR18-1A"]) {
    if (!masters.includes(want)) throw new Error(`the Reference page does not list ${want}`);
  }
  // Migration 0010 retired MP, master and all.
  if (masters.includes("18-MP-MAM18-1A")) throw new Error("the Reference page still lists MP's master");
  await evaluate(`location.hash = "#admin"; await new Promise(r=>setTimeout(r,1200));`);
  const admin = await evaluate(`return document.querySelectorAll("#adminBody .card").length;`);
  if (admin < 2) throw new Error(`admin rendered ${admin} cards`);
});
await shot("after-admin");

// --- edit and delete -----------------------------------------------------
// These run against the number the previous step just issued, so the run
// cleans up after itself: the last thing it does is delete it.
let victim = null;

await step("a row opens the record drawer", async () => {
  victim = (await evaluate(`return document.querySelector("#issueResult .num").textContent.trim();`))
    .replace(/-\d+[A-Z]$/, "");
  await evaluate(`
    location.hash = "#browse"; await new Promise(r=>setTimeout(r,1000));
    document.querySelector('#tree tr[data-base="${victim}"] .row-open').click();
    await new Promise(r=>setTimeout(r,900));`);
  const open = await evaluate(`return !document.querySelector("#drawer").hidden;`);
  if (!open) throw new Error("drawer did not open");
  const title = await evaluate(`return document.querySelector("#drawerTitle").textContent;`);
  if (!title.startsWith(victim)) throw new Error(`drawer shows "${title}", expected ${victim}`);
  const hasForm = await evaluate(`return !!document.querySelector("#recEdit #d-desc");`);
  if (!hasForm) throw new Error("no edit form in the drawer");
});
await shot("after-drawer");

await step("editing a record saves and shows through to the table", async () => {
  await evaluate(`
    document.querySelector("#d-desc").value = "Smoke-test bracket, edited";
    document.querySelector("#d-material").value = "6061-T6";
    document.querySelector("#d-incad").checked = true;
    document.querySelector("#recEdit").requestSubmit();
    await new Promise(r=>setTimeout(r,1600));`);
  const desc = await evaluate(`return document.querySelector("#d-desc").value;`);
  if (desc !== "Smoke-test bracket, edited") throw new Error(`edit did not stick; field reads "${desc}"`);
  const inTable = await evaluate(
    `return document.querySelector('#tree tr[data-base="${victim}"] .row-open').textContent.trim();`);
  if (inTable !== "Smoke-test bracket, edited") throw new Error(`table behind the drawer still says "${inTable}"`);
});

await step("delete is gated on typing the word in full", async () => {
  await evaluate(`
    document.querySelector('[data-act="delete"]').click();
    await new Promise(r=>setTimeout(r,500));`);
  const shown = await evaluate(`return !document.querySelector("#confirmModal").hidden;`);
  if (!shown) throw new Error("confirm dialog did not open");

  // The whole point: the button is dead until the word is right.
  const atRest = await evaluate(`return document.querySelector("#confirmGo").disabled;`);
  if (!atRest) throw new Error("delete button was live before anything was typed");

  const setPhrase = (v) => evaluate(`
    const i = document.querySelector("#confirmPhrase");
    i.value = ${JSON.stringify(v)};
    i.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise(r=>setTimeout(r,120));
    return document.querySelector("#confirmGo").disabled;`);

  if (!(await setPhrase("delet"))) throw new Error("a partial word unlocked delete");
  if (!(await setPhrase("yes")))   throw new Error("the wrong word unlocked delete");
  if (await setPhrase("delete"))   throw new Error("the right word (lowercase) did not unlock delete");
  if (await setPhrase("DELETE"))   throw new Error("the right word did not unlock delete");
});
await shot("after-confirm-dialog");

await step("Escape cancels without deleting anything", async () => {
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(400);
  const hidden = await evaluate(`return document.querySelector("#confirmModal").hidden;`);
  if (!hidden) throw new Error("dialog stayed open");
  const stillThere = await evaluate(`return !!document.querySelector('#tree tr[data-base="${victim}"]');`);
  if (!stillThere) throw new Error("the record went away on cancel");
  const drawerOpen = await evaluate(`return !document.querySelector("#drawer").hidden;`);
  if (!drawerOpen) throw new Error("Escape closed the drawer underneath as well");
});

await step("confirming removes the record", async () => {
  await evaluate(`
    document.querySelector('[data-act="delete"]').click();
    await new Promise(r=>setTimeout(r,400));
    const i = document.querySelector("#confirmPhrase");
    i.value = "DELETE"; i.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector("#confirmReason").value = "smoke test cleanup";
    document.querySelector("#confirmForm").requestSubmit();
    await new Promise(r=>setTimeout(r,1800));`);
  const dialogGone = await evaluate(`return document.querySelector("#confirmModal").hidden;`);
  const drawerGone = await evaluate(`return document.querySelector("#drawer").hidden;`);
  if (!dialogGone || !drawerGone) throw new Error("dialog or drawer stayed open after deleting");
  const gone = await evaluate(`return !document.querySelector('#tree tr[data-base="${victim}"]');`);
  if (!gone) throw new Error("the row is still in the tree");
  const locked = await evaluate(`return document.body.classList.contains("modal-lock");`);
  if (locked) throw new Error("scroll lock was left on the body");
});

await step("the deleted number stays burned", async () => {
  const again = await evaluate(`
    const post = await fetch("/api/records", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "part", system: "SU", block: "01", assy: "00",
                             description: "Smoke test - burn check" }),
    });
    const made = (await post.json()).record;
    if (!made) return "";
    // Tidy up after ourselves. Its number is burned too, which is the point.
    await fetch("/api/records/" + made.base, {
      method: "DELETE", headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE", reason: "smoke test cleanup" }),
    });
    return made.number;`);
  if (!again) throw new Error("could not issue a follow-up number");
  if (again.startsWith(victim)) throw new Error(`${again} reissued the number that was just deleted`);
});

await step("the vendor form asks which subsystem uses the part", async () => {
  await evaluate(`location.hash = "#vendor"; await new Promise(r=>setTimeout(r,1200));`);
  const opts = await evaluate(`return [...document.querySelectorAll("#v-system option")].map(o => o.value);`);
  // Its own field. It used to borrow whatever was selected on the Generate tab.
  if (!opts.includes("SU") || !opts.includes("")) throw new Error(`subsystem options are ${JSON.stringify(opts)}`);
  if (opts.some((o) => ["BR", "ST", "WT"].includes(o))) throw new Error("retired subsystems are still offered");
});

await step("a vendor part opens and edits, and its number is not editable", async () => {
  await evaluate(`
    location.hash = "#vendor"; await new Promise(r=>setTimeout(r,1200));
    document.querySelector("#vendorList tr[data-vendor] .row-open").click();
    await new Promise(r=>setTimeout(r,1000));`);
  const number = await evaluate(`return document.querySelector("#drawerTitle").textContent;`);
  if (!number) throw new Error("vendor drawer did not open");
  // MMC-94900A029 is McMaster's number, not ours. It is what the BOM matches
  // on, so the drawer must show it and refuse to let anyone retype it.
  const editableFields = await evaluate(`
    return [...document.querySelectorAll("#vendEdit input, #vendEdit textarea, #vendEdit select")]
      .map(el => el.value);`);
  if (editableFields.includes(number)) throw new Error("the vendor number is in an editable field");
  const explains = await evaluate(`return /cannot be edited/.test(document.querySelector("#vendEdit").textContent);`);
  if (!explains) throw new Error("nothing explains why the number cannot be changed");
  await evaluate(`
    document.querySelector("#v-e-qty").value = "12";
    document.querySelector("#vendEdit").requestSubmit();
    await new Promise(r=>setTimeout(r,1600));`);
  const qty = await evaluate(`return document.querySelector("#v-e-qty").value;`);
  if (qty !== "12") throw new Error(`vendor edit did not stick; qty reads "${qty}"`);
  const inTable = await evaluate(`
    return document.querySelector('#vendorList tr[data-vendor] td[data-label="Qty per car"]').textContent.trim();`);
  if (inTable !== "12") throw new Error(`vendor list still says "${inTable}"`);
  await evaluate(`document.querySelector("#drawerClose").click(); await new Promise(r=>setTimeout(r,300));`);
});

await step("a block renames, and an empty one deletes", async () => {
  await evaluate(`
    location.hash = "#admin"; await new Promise(r=>setTimeout(r,1600));
    document.querySelectorAll(".fold").forEach(d => d.open = true);
    document.querySelector("#b-system").value = "AA";
    document.querySelector("#b-name").value = "Smoke Test Block";
    document.querySelector("#blockForm").requestSubmit();
    await new Promise(r=>setTimeout(r,2000));
    document.querySelectorAll(".fold").forEach(d => d.open = true);`);
  const row = await evaluate(`
    const inputs = [...document.querySelectorAll("tr[data-block] .b-name")];
    const hit = inputs.find(i => i.value === "Smoke Test Block");
    return hit ? hit.closest("tr").dataset.system + "/" + hit.closest("tr").dataset.block : "";`);
  if (!row) throw new Error("the new block is not in the block map");

  const [sysCode, blockCode] = row.split("/");
  await evaluate(`
    const tr = document.querySelector('tr[data-block="${blockCode}"][data-system="${sysCode}"]');
    tr.querySelector(".b-name").value = "Smoke Test Renamed";
    tr.querySelector(".b-save").click();
    await new Promise(r=>setTimeout(r,1800));
    document.querySelectorAll(".fold").forEach(d => d.open = true);`);
  const renamed = await evaluate(`
    return !!document.querySelector("#blockMapResult .msg-info");`);
  if (!renamed) throw new Error("rename reported nothing");

  await evaluate(`
    document.querySelector('tr[data-block="${blockCode}"][data-system="${sysCode}"] .b-del').click();
    await new Promise(r=>setTimeout(r,500));
    const i = document.querySelector("#confirmPhrase");
    i.value = "DELETE"; i.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector("#confirmForm").requestSubmit();
    await new Promise(r=>setTimeout(r,2200));
    document.querySelectorAll(".fold").forEach(d => d.open = true);`);
  const stillThere = await evaluate(
    `return !!document.querySelector('tr[data-block="${blockCode}"][data-system="${sysCode}"]');`);
  if (stillThere) throw new Error("the empty block was not deleted");
});

// --- bulk, deep links, similar, vendors, cost report, lineage ------------
let bulkBases = [];

await step("a pasted list issues one number per line, in order", async () => {
  await evaluate(`
    location.hash = "#generate"; await new Promise(r=>setTimeout(r,900));
    document.querySelector('#genMode button[data-mode="many"]').click();
    await new Promise(r=>setTimeout(r,300));`);
  const bulkShown = await evaluate(`
    return {
      bulk: getComputedStyle(document.querySelector("#wrap-bulk")).display !== "none",
      single: getComputedStyle(document.querySelector("#wrap-desc")).display === "none",
      // A run of parts has no single master drawing, and the control was
      // being put back on screen by a second, older assignment.
      master: getComputedStyle(document.querySelector("#wrap-master")).display === "none",
      kindLocked: document.querySelector("#f-kind").disabled,
    };`);
  for (const [k, ok] of Object.entries(bulkShown)) {
    if (!ok) throw new Error(`switching to Paste a list left "${k}" wrong`);
  }

  await evaluate(`
    document.querySelector("#f-system").value = "EV";
    document.querySelector("#f-system").dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise(r=>setTimeout(r,800));
    const t = document.querySelector("#f-bulk");
    t.value = ["Smoke bulk alpha", "Smoke bulk bravo", "", "Smoke bulk charlie", ""]
      .join(String.fromCharCode(10));
    t.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise(r=>setTimeout(r,600));`);
  // Blank lines are dropped, so three descriptions means three parts.
  const count = await evaluate(`return document.querySelector("#bulkCount").textContent;`);
  if (!/^3 parts/.test(count)) throw new Error(`count says "${count}", expected 3 parts`);
  const preview = await evaluate(`return document.querySelector("#previewNum").textContent;`);
  if (!/…/.test(preview)) throw new Error(`the preview does not show a range: "${preview}"`);

  await evaluate(`document.querySelector("#genForm").requestSubmit(); await new Promise(r=>setTimeout(r,2200));`);
  const nums = await evaluate(`
    return [...document.querySelectorAll("#issueResult .bulk-row .copy-num")].map(b => b.dataset.copy);`);
  if (nums.length !== 3) throw new Error(`got ${nums.length} numbers, expected 3`);
  const slots = nums.map((n) => Number(n.slice(-5, -3)));
  if (slots[1] !== slots[0] + 1 || slots[2] !== slots[1] + 1)
    throw new Error(`slots are not consecutive: ${JSON.stringify(nums)}`);
  bulkBases = nums.map((n) => n.replace(/-\d+[A-Z]$/, ""));
  await shot("after-bulk");
});

await step("a record has a URL that opens it", async () => {
  const base = bulkBases[0];
  await evaluate(`location.hash = "#record/${base}"; await new Promise(r=>setTimeout(r,1200));`);
  const open = await evaluate(`
    const el = document.querySelector("#drawer");
    return getComputedStyle(el).display !== "none" &&
           document.querySelector("#drawerTitle").textContent.startsWith("${base}");`);
  if (!open) throw new Error("the #record/ link did not open that record");

  // The copy-link control offers the same URL back.
  const hasLink = await evaluate(`return !!document.querySelector('[data-act="link"]');`);
  if (!hasLink) throw new Error("no copy-link control in the drawer");

  // Closing puts the URL back on a real page rather than leaving #record/ behind.
  await evaluate(`document.querySelector("#drawerClose").click(); await new Promise(r=>setTimeout(r,500));`);
  if (await evaluate(`return location.hash.startsWith("#record/");`))
    throw new Error("closing the drawer left the record URL in the address bar");

  // And navigating away from underneath it closes it, rather than leaving the
  // drawer parked over a page it has nothing to do with.
  await evaluate(`
    location.hash = "#record/${base}"; await new Promise(r=>setTimeout(r,1100));
    document.querySelector('#tabs button[data-view="search"]').click();
    await new Promise(r=>setTimeout(r,700));`);
  const stranded = await evaluate(`
    return getComputedStyle(document.querySelector("#drawer")).display !== "none";`);
  if (stranded) throw new Error("the drawer stayed open after navigating to another page");
});

await step("typing a description warns about parts that already exist", async () => {
  await evaluate(`
    location.hash = "#generate"; await new Promise(r=>setTimeout(r,800));
    document.querySelector('#genMode button[data-mode="one"]').click();
    await new Promise(r=>setTimeout(r,250));
    const d = document.querySelector("#f-desc");
    d.value = "Bellcrank Pivot Plate";
    d.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise(r=>setTimeout(r,1400));`);
  const warned = await evaluate(`return document.querySelectorAll("#similarWarn .similar-row").length;`);
  if (!warned) throw new Error("no similar-parts warning for a description that clearly collides");
  await shot("after-similar");
  // And it clears when the field no longer looks like anything.
  await evaluate(`
    const d = document.querySelector("#f-desc");
    d.value = "zz"; d.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise(r=>setTimeout(r,900));`);
  if (await evaluate(`return document.querySelector("#similarWarn").innerHTML.trim().length > 0;`))
    throw new Error("the warning stayed up for a query too short to mean anything");
});

await step("lineage: one record supersedes another, and lets go again", async () => {
  const [a, b] = bulkBases;
  await evaluate(`
    location.hash = "#record/${b}"; await new Promise(r=>setTimeout(r,1300));
    document.querySelector("#d-supersedes").value = "${a}";
    document.querySelector('[data-act="supersede"]').click();
    await new Promise(r=>setTimeout(r,1800));`);
  const linked = await evaluate(`return document.querySelector("#d-supersedes").value;`);
  if (linked !== a) throw new Error(`supersedes reads "${linked}", expected ${a}`);
  const oldStatus = await evaluate(`
    const r = await (await fetch("/api/records/${a}")).json();
    return r.record.status + "/" + (r.record.superseded_by || "");`);
  if (oldStatus !== `superseded/${b}`) throw new Error(`the superseded record reads "${oldStatus}"`);

  await evaluate(`
    document.querySelector("#d-supersedes").value = "";
    document.querySelector('[data-act="supersede"]').click();
    await new Promise(r=>setTimeout(r,1800));`);
  const back = await evaluate(`
    const r = await (await fetch("/api/records/${a}")).json();
    return r.record.status;`);
  if (back !== "active") throw new Error(`unlinking left the old record "${back}", expected active`);
  await evaluate(`document.querySelector("#drawerClose").click(); await new Promise(r=>setTimeout(r,400));`);
});

await step("an admin can add, rename and remove a vendor acronym", async () => {
  // Idempotent: a previous failed run may have left ZZTEST behind, and adding
  // a duplicate 409s. Clearing first makes reruns clean instead of cascading.
  await expectRefusal(() => evaluate(`
    await fetch("/api/vendors", { method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ acronym: "ZZTEST", confirm: "DELETE" }) });
    return 1;`));
  await evaluate(`
    location.hash = "#admin"; await new Promise(r=>setTimeout(r,1800));
    document.querySelector("#ven-acronym").value = "ZZTEST";
    document.querySelector("#ven-name").value = "Smoke Test Supply";
    document.querySelector("#vendorAddForm").requestSubmit();
    await new Promise(r=>setTimeout(r,2200));
    document.querySelectorAll(".fold").forEach(d => d.open = true);`);
  const row = await evaluate(`return !!document.querySelector('tr[data-acronym="ZZTEST"]');`);
  if (!row) throw new Error("the new vendor is not in the list");
  // And it is immediately offered on the vendor-part form.
  await evaluate(`location.hash = "#vendor"; await new Promise(r=>setTimeout(r,1200));`);
  const offered = await evaluate(`
    return [...document.querySelectorAll("#v-acronym option")].some(o => o.value === "ZZTEST");`);
  if (!offered) throw new Error("the new vendor is not selectable when registering a part");

  await evaluate(`
    location.hash = "#admin"; await new Promise(r=>setTimeout(r,1800));
    document.querySelectorAll(".fold").forEach(d => d.open = true);
    const tr = document.querySelector('tr[data-acronym="ZZTEST"]');
    tr.querySelector(".ven-del").click();
    await new Promise(r=>setTimeout(r,500));
    const i = document.querySelector("#confirmPhrase");
    i.value = "DELETE"; i.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector("#confirmForm").requestSubmit();
    await new Promise(r=>setTimeout(r,2200));
    document.querySelectorAll(".fold").forEach(d => d.open = true);`);
  if (await evaluate(`return !!document.querySelector('tr[data-acronym="ZZTEST"]');`))
    throw new Error("the vendor was not removed");
});

await step("the roster shows who has finished the training", async () => {
  await evaluate(`location.hash = "#admin"; await new Promise(r=>setTimeout(r,1800));`);
  const cell = await evaluate(`
    const td = document.querySelector('tr[data-email] td[data-label="Trained"]');
    return td ? td.textContent.trim() : "";`);
  if (!/done|not yet/.test(cell)) throw new Error(`the Trained column reads "${cell}"`);
});

await step("the cost report exports made and bought parts together", async () => {
  const csv = await evaluate(`return await (await fetch("/api/cost-report.csv")).text();`);
  const [head, ...rows] = csv.trim().split("\n");
  if (!/^source,number,description/.test(head)) throw new Error(`unexpected header: ${head}`);
  const sources = new Set(rows.map((r) => r.split(",")[0]));
  if (!sources.has("made")) throw new Error("no parts we make in the cost report");
  if (!sources.has("bought")) throw new Error("no bought parts in the cost report");
});

await step("bulk clean-up leaves the numbers burned", async () => {
  const still = await evaluate(`
    let left = 0;
    for (const b of ${JSON.stringify(bulkBases)}) {
      const r = await fetch("/api/records/" + b, { method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: "DELETE", reason: "smoke test cleanup" }) });
      if (!r.ok) left++;
    }
    return left;`);
  if (still) throw new Error(`${still} bulk record(s) could not be deleted`);
});

// --- members and subteams -------------------------------------------------
// Everything above ran as an admin, who can number anywhere. This is the view
// from the other side: a brand-new member going through the intro, then one
// who finished the intro before subteams existed.
const optionsOf = (sel) => `[...document.querySelectorAll("${sel} option")].map(o => o.value)`;

await step("a member picks a subteam and is held to it", async () => {
  const me = await evaluate(`return (await (await fetch("/api/bootstrap")).json()).user.email;`);
  try {
    // 1. Brand new: the intro asks, and Next stays shut until it is answered.
    localSql(`UPDATE members SET role = 'member', subsystems = NULL, onboarded_at = NULL WHERE email = '${me}'`);
    await evaluate(`location.hash = "#generate";`);
    await reload(2600);
    const navs = await evaluate(`return [...document.querySelectorAll("#onbSteps li")].map(li => li.textContent.trim());`);
    const at = navs.findIndex((t) => /Your subteam/.test(t));
    if (at < 0) throw new Error(`the intro has no subteam step: ${JSON.stringify(navs)}`);
    await evaluate(`for (let i = 0; i < ${at}; i++) {
      document.querySelector("#onbNext").click(); await new Promise(r=>setTimeout(r,250)); }`);
    if (!(await evaluate(`return document.querySelector("#onbNext").disabled;`)))
      throw new Error("Next was live before a subteam was picked");
    await evaluate(`document.querySelector('input[name="onb-subteam"][value="AA"]').click();
      await new Promise(r=>setTimeout(r,300));`);
    if (await evaluate(`return document.querySelector("#onbNext").disabled;`))
      throw new Error("picking a subteam did not unlock Next");
    await shot("onboarding-subteam");
    await evaluate(`document.querySelector("#onbNext").click(); await new Promise(r=>setTimeout(r,300));
      for (const [n,v] of [["q-burned","0"],["q-rev","0"],["q-desc","0"]]) {
        document.querySelector('input[name="'+n+'"][value="'+v+'"]').click();
        await new Promise(r=>setTimeout(r,250));
      }
      document.querySelector("#onbNext").click(); await new Promise(r=>setTimeout(r,1800));`);
    const joined = await evaluate(`return { closed: document.querySelector("#onboarding").hidden,
      systems: ${optionsOf("#f-system")}, note: document.querySelector("#systemNote").textContent,
      asked: !!document.querySelector("#subteamForm") };`);
    if (!joined.closed) throw new Error("the intro did not close");
    if (JSON.stringify(joined.systems) !== '["AA","JT","MS"]')
      throw new Error(`a new aero member is offered ${JSON.stringify(joined.systems)}`);
    if (!/Aerodynamics/.test(joined.note)) throw new Error(`the note under Subsystem reads "${joined.note}"`);
    if (joined.asked) throw new Error("asked for a subteam again straight after the intro");
    const refused = await expectRefusal(() => evaluate(`
      const r = await fetch("/api/records", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "part", system: "EV", block: "01", assy: "01", description: "not theirs" }) });
      return r.status;`));
    if (refused !== 403) throw new Error(`an aero member issuing in EV got ${refused}, expected 403`);

    // 2. Did the intro before subteams existed: asked once, on Generate.
    localSql(`UPDATE members SET subsystems = NULL WHERE email = '${me}'`);
    await reload(2400);
    const before = await evaluate(`return { training: !document.querySelector("#onboarding").hidden,
      asked: !!document.querySelector("#subteamForm"), systems: ${optionsOf("#f-system")} };`);
    if (before.training) throw new Error("a member who finished the intro was sent through it again");
    if (!before.asked) throw new Error("no 'which subteam are you on?' on Generate");
    if (JSON.stringify(before.systems) !== '["JT","MS"]')
      throw new Error(`with no subteam yet, offered ${JSON.stringify(before.systems)}`);
    await shot("after-subteam-prompt");
    await evaluate(`document.querySelector("#subteamPick").value = "SU";
      document.querySelector("#subteamForm").requestSubmit(); await new Promise(r=>setTimeout(r,1600));`);
    const picked = await evaluate(`return { asked: !!document.querySelector("#subteamForm"),
      systems: ${optionsOf("#f-system")} };`);
    if (picked.asked) throw new Error("the prompt stayed up after saving");
    if (JSON.stringify(picked.systems) !== '["SU","JT","MS"]')
      throw new Error(`after picking SU, offered ${JSON.stringify(picked.systems)}`);
  } finally {
    localSql(`UPDATE members SET role = 'admin', subsystems = NULL,
                onboarded_at = COALESCE(onboarded_at, datetime('now')) WHERE email = '${me}'`);
    await evaluate(`location.hash = "#generate";`);
    await reload(2400);
  }
});

await step("every overlay can be scrolled to the bottom on a short screen", async () => {
  // 1280x680 is a real laptop with a browser toolbar. Everything below is a
  // flex or grid child with overflow: auto, which is the exact shape that
  // silently stops scrolling without min-height: 0.
  await send("Emulation.setDeviceMetricsOverride",
    { width: 1280, height: 680, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  const bad = [];

  await evaluate(`
    location.hash = "#browse"; await new Promise(r=>setTimeout(r,1200));
    document.querySelector("#tree tr[data-base] .row-open").click();
    await new Promise(r=>setTimeout(r,1300));`);
  const drawer = await reach(".drawer-body");
  if (!drawer.ok) bad.push(`record drawer (${drawer.hidden ? "never opened, so untested"
    : drawer.spills ? "spills past the viewport" : drawer.overflow + "px stuck"})`);
  await evaluate(`document.querySelector("#drawerClose").click(); await new Promise(r=>setTimeout(r,400));`);

  await evaluate(`
    document.querySelector("#omniOpen").click();
    await new Promise(r=>setTimeout(r,300));
    const i = document.querySelector("#omniInput");
    i.value = "plate"; i.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise(r=>setTimeout(r,1500));`);
  const palette = await reach("#omniList");
  if (!palette.ok) bad.push(`command palette (${palette.hidden ? "never opened, so untested"
    : palette.spills ? "spills past the viewport" : palette.overflow + "px stuck"})`);
  await evaluate(`document.querySelector("#omniScrim").click(); await new Promise(r=>setTimeout(r,300));`);

  const nav = await reach(".nav");
  if (!nav.ok) bad.push(`sidebar nav (${nav.hidden ? "never opened, so untested"
    : nav.spills ? "spills past the viewport" : nav.overflow + "px stuck"})`);

  await send("Emulation.setDeviceMetricsOverride", desktop);
  await sleep(300);
  if (bad.length) throw new Error(`content is unreachable in: ${bad.join(", ")}`);
});

// --- mobile pass ---------------------------------------------------------
const MOBILE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };

await step("no horizontal scroll on any view at 390px", async () => {
  await send("Emulation.setDeviceMetricsOverride", MOBILE);
  for (const view of ["generate", "browse", "search", "vendor", "reference", "admin"]) {
    await evaluate(`location.hash = "#${view}"; await new Promise(r=>setTimeout(r,1100));`);
    const over = await evaluate(`return document.documentElement.scrollWidth - document.documentElement.clientWidth;`);
    if (over > 1) throw new Error(`#${view} scrolls sideways by ${over}px`);
  }
});
await shot("after-mobile");

await step("the topbar sits exactly under the nav strip", async () => {
  await evaluate(`location.hash = "#browse"; await new Promise(r=>setTimeout(r,900)); window.scrollTo(0,600);
    await new Promise(r=>setTimeout(r,300));`);
  const gap = await evaluate(`
    const nav = document.querySelector(".sidebar").getBoundingClientRect();
    const bar = document.querySelector(".topbar").getBoundingClientRect();
    return Math.round(bar.top - nav.bottom);`);
  // Anything but 0 is either a stripe of page showing through or an overlap.
  if (Math.abs(gap) > 1) throw new Error(`topbar is ${gap}px away from the nav strip`);
  await evaluate(`window.scrollTo(0,0);`);
});

await step("tables become cards on a phone", async () => {
  const display = await evaluate(`
    const tr = document.querySelector("#tree .tablewrap.stack tbody tr");
    return tr ? getComputedStyle(tr).display : "none";`);
  if (display !== "block") throw new Error(`rows are still "${display}", not stacked cards`);
  const labelled = await evaluate(`
    const td = document.querySelector('#tree .tablewrap.stack td[data-label="Status"]');
    return td ? getComputedStyle(td, "::before").content : "";`);
  if (!/Status/.test(labelled)) throw new Error(`stacked cells carry no column label (got ${labelled})`);
});
await shot("after-mobile-cards");

await step("form fields are 16px, so iOS does not zoom on focus", async () => {
  await evaluate(`location.hash = "#generate"; await new Promise(r=>setTimeout(r,900));`);
  const sizes = await evaluate(`
    return ["#f-desc", "#f-system", "#f-notes", "#searchBox"]
      .map(s => parseFloat(getComputedStyle(document.querySelector(s)).fontSize));`);
  const small = sizes.filter((n) => n < 16);
  if (small.length) throw new Error(`${small.length} field(s) below 16px: ${JSON.stringify(sizes)}`);
});

await step("the drawer is a bottom sheet on a phone", async () => {
  await evaluate(`
    location.hash = "#browse"; await new Promise(r=>setTimeout(r,1100));
    document.querySelector("#tree tr[data-base] .row-open").click();
    await new Promise(r=>setTimeout(r,1000));`);
  const box = await evaluate(`
    const p = document.querySelector(".drawer-panel").getBoundingClientRect();
    return { left: Math.round(p.left), width: Math.round(p.width),
             bottom: Math.round(p.bottom), vh: window.innerHeight, vw: window.innerWidth };`);
  if (box.left !== 0 || box.width !== box.vw) throw new Error(`sheet is not full width: ${JSON.stringify(box)}`);
  if (Math.abs(box.bottom - box.vh) > 1) throw new Error(`sheet is not anchored to the bottom: ${JSON.stringify(box)}`);
  const grip = await evaluate(`return getComputedStyle(document.querySelector(".drawer-grip")).display;`);
  if (grip === "none") throw new Error("no grab handle on the sheet");
});
await shot("after-mobile-drawer");

await step("the delete dialog is reachable and usable on a phone", async () => {
  const editable = await evaluate(`return !!document.querySelector('[data-act="delete"]');`);
  if (!editable) throw new Error("no delete control (drawer opened a record this user cannot edit?)");
  await evaluate(`
    document.querySelector('[data-act="delete"]').click();
    await new Promise(r=>setTimeout(r,600));`);
  const fits = await evaluate(`
    const p = document.querySelector(".modal-panel").getBoundingClientRect();
    return { w: Math.round(p.width), vw: window.innerWidth, top: Math.round(p.top) };`);
  if (fits.w > fits.vw) throw new Error(`dialog is wider than the screen: ${JSON.stringify(fits)}`);
  const inputPx = await evaluate(`return parseFloat(getComputedStyle(document.querySelector("#confirmPhrase")).fontSize);`);
  if (inputPx < 16) throw new Error(`confirm field is ${inputPx}px — iOS will zoom`);
  const buttons = await evaluate(`
    return [...document.querySelectorAll(".modal-actions .btn")]
      .map(b => Math.round(b.getBoundingClientRect().height));`);
  if (buttons.some((h) => h < 38)) throw new Error(`dialog buttons are ${JSON.stringify(buttons)}px tall`);
});
await shot("after-mobile-confirm");

await step("cancelling leaves the phone view as it was", async () => {
  const midway = await evaluate(`
    document.querySelector("[data-confirm-cancel]").click();
    await new Promise(r=>setTimeout(r,300));
    return { dialogGone: document.querySelector("#confirmModal").hidden,
             drawerStillOpen: !document.querySelector("#drawer").hidden,
             stillLocked: document.body.classList.contains("modal-lock") };`);
  if (!midway.dialogGone) throw new Error("dialog stayed open on cancel");
  if (!midway.drawerStillOpen) throw new Error("cancelling the dialog closed the drawer too");
  // The two overlays share one lock class. Closing the inner one must not
  // unlock the page while the outer one is still covering it.
  if (!midway.stillLocked) throw new Error("body scroll unlocked while the drawer was still open");
  await evaluate(`
    document.querySelector("#drawerClose").click();
    await new Promise(r=>setTimeout(r,300));`);
  const clean = await evaluate(`return document.querySelector("#drawer").hidden
    && document.querySelector("#confirmModal").hidden
    && !document.body.classList.contains("modal-lock");`);
  if (!clean) throw new Error("something stayed open or the body stayed locked");
  const over = await evaluate(`return document.documentElement.scrollWidth - document.documentElement.clientWidth;`);
  if (over > 1) throw new Error(`page scrolls sideways by ${over}px after closing`);
});

await step("the seeded parts are cleaned up", async () => {
  const left = await evaluate(`
    let left = 0;
    for (const n of ${JSON.stringify(seedNumbers)}) {
      const r = await fetch("/api/records/" + n.replace(/-\\d+[A-Z]$/, ""), { method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: "DELETE", reason: "smoke test cleanup" }) });
      if (!r.ok) left++;
    }
    return left;`);
  if (left) throw new Error(`${left} seeded part(s) could not be deleted`);
});

console.log("\n=== STEPS ===");
for (const [n, r] of steps) console.log(`${r === "ok" ? "PASS" : "FAIL"}  ${n}${r === "ok" ? "" : "  — " + r}`);
if (shots.length) console.log("\n!! training overlay was up during:", shots.join(", "));
console.log("\n=== CONSOLE / PAGE ERRORS ===");
console.log(problems.length ? problems.join("\n") : "(none)");
ws.close();
stop();
process.exit(steps.some(([, r]) => r !== "ok") || problems.length ? 1 : 0);
