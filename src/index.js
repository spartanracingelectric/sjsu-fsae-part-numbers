/**
 * SJSU Formula SAE -- Part Number Registry API.
 *
 * The one rule that matters: a part number is issued by an INSERT that the
 * database's UNIQUE index either accepts or rejects. There is no
 * "check-then-insert" anywhere in this file, because that is a race.
 */
import {
  formatBase, formatNumber, formatRev, nextRevision, nextSlotAfterHighest,
  parseNumber, splitCarQuery, NumberingError,
} from "./numbering.js";
import {
  authenticate, resolveIdentity, requireRole, requireOnboarding, requireIssueAccess,
  canEditSystem, parseSubsystems, audit, auditStmt, AuthError,
} from "./auth.js";
import { startLogin, finishLogin, logout, sessionUser, isConfigured, revokeSessions } from "./google-auth.js";
import { harden, htmlPage, signInPage, setupPage } from "./pages.js";

const json = (data, status = 200) =>
  harden(new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  }), { cache: "no-store" });

const bad = (message, status = 400, extra = {}) => json({ error: message, ...extra }, status);

const isUniqueViolation = (e) =>
  /UNIQUE constraint failed|constraint failed: records/i.test(String(e?.message ?? e));

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // --- sign-in routes, before anything that needs an identity
    try {
      if (url.pathname === "/auth/login") {
        if (!isConfigured(env)) return json({ error: "Google Sign-In is not configured yet." }, 503);
        return await startLogin(request, env);
      }
      if (url.pathname === "/auth/callback") {
        if (!isConfigured(env)) return json({ error: "Google Sign-In is not configured yet." }, 503);
        return await finishLogin(request, env);
      }
      if (url.pathname === "/auth/logout") return await logout(request, env);
    } catch (e) {
      console.error("auth flow", e);
      return json({ error: `Sign-in failed: ${e.message}` }, 500);
    }

    // Everything that is not an API call is a request for the application
    // itself, and is gated here rather than in the browser. See serveDocument.
    if (!url.pathname.startsWith("/api/")) return await serveDocument(request, env, url);

    // Deliberately unauthenticated, and deliberately says nothing sensitive:
    // just enough for the UI to render a sign-in or setup screen.
    if (url.pathname === "/api/status") {
      const who = isConfigured(env) ? await sessionUser(request, env).catch(() => null) : null;
      return json({
        ok: true,
        auth_configured: isConfigured(env),
        signed_in: Boolean(who),
        allowed_email_domain: env.ALLOWED_EMAIL_DOMAIN || "sjsu.edu",
      });
    }

    try {
      const user = await authenticate(request, env);
      return await route(request, env, url, user);
    } catch (e) {
      if (e instanceof AuthError) return bad(e.message, e.status);
      if (e instanceof NumberingError) return bad(e.message, 422, { field: e.field });
      console.error("unhandled", e);
      return bad(`Server error: ${e.message}`, 500);
    }
  },

  /**
   * Cron Trigger. See wrangler.jsonc for the schedule.
   *
   * Errors are logged and swallowed rather than thrown: a failed backup must
   * not stop tomorrow's run, and there is nobody watching a 3am stack trace.
   */
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      try {
        const out = await housekeeping(env);
        console.log("housekeeping", JSON.stringify(out));
      } catch (e) {
        console.error("housekeeping failed", e);
      }
    })());
  },
};

/**
 * The document gate.
 *
 * The application shell is no longer a public static file. A browser with no
 * valid session gets the sign-in page for every document path and never
 * receives the app HTML at all -- which is what stops a signed-out visitor from
 * clicking around a painted-but-dead UI while JavaScript waits on a 401.
 *
 * The API was already sealed (every /api/* route authenticates, and always
 * did), so this closes a UI exposure, not a data one. Both now agree.
 */

/**
 * The only files a signed-out browser may load -- the sign-in page needs them --
 * and how long each may be reused without asking.
 *
 * style.css is deliberately short. There is no build step, so its filename
 * carries no content hash and its URL never changes, while index.html and
 * app.js are both `no-store`. At the hour all three used to share, a deploy
 * handed returning browsers the NEW markup and script against the OLD
 * stylesheet, and the site rendered unstyled until the cache aged out. A minute
 * bounds that to one revalidation -- a 304, so nearly free -- and the two files
 * that genuinely never change keep the long cache.
 */
const PUBLIC_FILES = {
  "/style.css":   "public, max-age=60, stale-while-revalidate=86400",
  "/favicon.svg": "public, max-age=86400",
  "/robots.txt":  "public, max-age=86400",
  // The brand's topography graphic, behind the sign-in card. Generated, never
  // edited by hand, so its content is as stable as the favicon's.
  "/topo.svg":    "public, max-age=86400",
};

async function serveDocument(request, env, url) {
  const path = url.pathname;

  if (Object.hasOwn(PUBLIC_FILES, path)) {
    return harden(await env.ASSETS.fetch(request), { cache: PUBLIC_FILES[path] });
  }

  const who = await resolveIdentity(request, env).catch(() => null);
  if (!who) {
    // Not signed in. Say which of the two reasons it is.
    if (!isConfigured(env)) return htmlPage(setupPage(), 200);
    // 200 rather than 401: this is the page the visitor actually asked for, and
    // a 401 with no WWW-Authenticate header makes some clients raise a native
    // basic-auth prompt that nobody can answer.
    return htmlPage(signInPage({
      domain: env.ALLOWED_EMAIL_DOMAIN || "sjsu.edu",
      next: path + url.search,
    }), 200);
  }

  // no-store: the shell is personalised, and this tool lives on shared shop
  // machines. The next person at that keyboard must not pull the last person's
  // page out of the back/forward cache.
  return harden(await env.ASSETS.fetch(request), { cache: "no-store" });
}

async function route(request, env, url, user) {
  const p = url.pathname.replace(/\/+$/, "");
  const m = request.method;
  const seg = p.split("/").filter(Boolean); // ['api', ...]

  if (m === "GET"  && p === "/api/bootstrap")   return bootstrap(env, user);
  if (m === "GET"  && p === "/api/records")     return listRecords(env, url);
  if (m === "POST" && p === "/api/records")     return issue(request, env, user);
  if (m === "POST" && p === "/api/records/bulk")return issueBulk(request, env, user);
  if (m === "GET"  && p === "/api/tree")        return tree(env, url);
  if (m === "GET"  && p === "/api/search")      return search(env, url);
  if (m === "GET"  && p === "/api/similar")     return similar(env, url);
  if (m === "GET"  && p === "/api/vendors")     return listVendors(env);
  if (m === "POST" && p === "/api/vendors")    return addVendor(request, env, user);
  if (m === "PATCH"&& p === "/api/vendors")    return updateVendor(request, env, user);
  if (m === "DELETE"&&p === "/api/vendors")    return deleteVendor(request, env, user);
  if (m === "POST" && p === "/api/vendor-parts")return addVendorPart(request, env, user);
  if (m === "GET"  && p === "/api/vendor-parts")return listVendorParts(env, url);
  if (m === "GET"  && p === "/api/export.csv")  return exportCsv(env, url);
  if (m === "GET"  && p === "/api/cost-report.csv") return costReportCsv(env, url);
  if (m === "GET"  && p === "/api/backup.json") return downloadBackup(env, user);
  if (m === "POST" && p === "/api/housekeeping") return runHousekeeping(env, user);
  if (m === "GET"  && p === "/api/audit")       return listAudit(env, url, user);
  if (m === "GET"  && p === "/api/deleted")     return listDeleted(env, url);
  if (m === "POST" && p === "/api/onboarding")  return finishOnboarding(request, env, user);
  if (m === "POST" && p === "/api/me/subteam")  return chooseSubteam(request, env, user);
  if (m === "GET"  && p === "/api/members")     return listMembers(env, user);
  if (m === "PATCH"&& p === "/api/members")     return setMemberRole(request, env, user);
  if (m === "POST" && p === "/api/members")     return inviteMembers(request, env, user);
  if (m === "POST" && p === "/api/blocks")      return createBlock(request, env, user);
  if (m === "PATCH"&& p === "/api/blocks")      return renameBlock(request, env, user);
  if (m === "DELETE"&&p === "/api/blocks")      return deleteBlock(request, env, user);

  if (seg[1] === "records" && seg[2]) {
    const base = decodeURIComponent(seg[2]).toUpperCase();
    const action = seg[3];
    if (m === "GET"    && !action)             return getRecord(env, base);
    if (m === "PATCH"  && !action)             return updateRecord(request, env, user, base);
    if (m === "DELETE" && !action)             return deleteRecord(request, env, user, base);
    if (m === "POST"  && action === "revise")  return revise(request, env, user, base);
    if (m === "POST"  && action === "release") return release(request, env, user, base);
    if (m === "POST"  && action === "void")    return voidRecord(request, env, user, base);
  }

  if (seg[1] === "vendor-parts" && seg[2]) {
    const number = decodeURIComponent(seg[2]);
    if (m === "PATCH")  return updateVendorPart(request, env, user, number);
    if (m === "DELETE") return deleteVendorPart(request, env, user, number);
  }
  return bad(`No route for ${m} ${p}`, 404);
}

// ---------------------------------------------------------------------------
// Reference data
// ---------------------------------------------------------------------------

async function loadSystems(env) {
  const { results } = await env.DB
    .prepare("SELECT * FROM systems WHERE is_active = 1 ORDER BY sort_order, code").all();
  return Object.fromEntries(results.map((s) => [s.code, s]));
}

async function activeCar(env) {
  const car = await env.DB.prepare("SELECT * FROM cars WHERE is_active = 1 LIMIT 1").first();
  if (!car) throw new NumberingError("No active car is configured. Set one on the Admin page.", "car");
  return car;
}

async function bootstrap(env, user) {
  const car = await activeCar(env);
  await ensureMasters(env, car);
  const [systems, blocks, cars, counts, masters] = await Promise.all([
    loadSystems(env),
    env.DB.prepare("SELECT * FROM blocks ORDER BY system, block").all(),
    env.DB.prepare("SELECT * FROM cars ORDER BY code DESC").all(),
    // Masters are not counted as issued: nobody issued them, and a freshly
    // reset registry reading "7 numbers" would look like the wipe had failed.
    env.DB.prepare(`
      SELECT
        (SELECT COUNT(*) FROM records WHERE status = 'active'
            AND kind NOT IN ('car_master', 'subsystem_master')) AS active_records,
        (SELECT COUNT(*) FROM records) AS all_records,
        (SELECT COUNT(*) FROM legacy_parts) AS legacy_records,
        (SELECT COUNT(*) FROM vendor_parts) AS vendor_records
    `).first(),
    env.DB.prepare(`SELECT base, number, system, kind, description FROM records
                    WHERE car = ? AND kind IN ('car_master', 'subsystem_master')
                    ORDER BY kind, system`).bind(car.code).all(),
  ]);
  return json({
    user, car, cars: cars.results, systems,
    blocks: blocks.results, counts, masters: masters.results,
    allowed_domain: env.ALLOWED_EMAIL_DOMAIN || "sjsu.edu",
  });
}

/**
 * Car and subsystem masters are part of the car, not something anyone
 * generates: every car has exactly one car master and one master per
 * subsystem that is part of the car (`systems.has_master`). Migration 0009
 * made SR-18's. This makes them for whatever is added later -- the next car
 * at rollover, a subsystem added by SQL -- the first time anybody loads the
 * app afterwards, so neither needs a step anyone has to remember.
 *
 * A read decides whether there is anything to do, so an ordinary page load
 * writes nothing. Both INSERTs are OR IGNORE against UNIQUE(base) and skip a
 * tombstoned number, so two first loads racing each other cannot double up
 * and a master deleted by hand is not quietly resurrected.
 */
const AUTO_OWNER = "registry";
const MASTER_KINDS = new Set(["car_master", "subsystem_master"]);

async function ensureMasters(env, car) {
  const { missing } = await env.DB.prepare(`
    SELECT (SELECT COUNT(*) FROM systems s
             WHERE s.is_active = 1 AND s.has_master = 1
               AND NOT EXISTS (SELECT 1 FROM records r
                                WHERE r.car = ? AND r.system = s.code AND r.kind = 'subsystem_master')
               AND NOT EXISTS (SELECT 1 FROM deleted_records d
                                WHERE d.car = ? AND d.system = s.code AND d.kind = 'subsystem_master'))
         + (NOT EXISTS (SELECT 1 FROM records WHERE car = ? AND kind = 'car_master')
            AND NOT EXISTS (SELECT 1 FROM deleted_records WHERE car = ? AND kind = 'car_master'))
           AS missing`).bind(car.code, car.code, car.code, car.code).first();
  if (!missing) return;

  const cols = `(base, number, car, system, block, assy, part, kind, description, owner_email, owner_name)`;
  const made = await env.DB.batch([
    env.DB.prepare(`
      INSERT OR IGNORE INTO records ${cols}
      SELECT c.code || '-00-MASR' || c.code, c.code || '-00-MASR' || c.code || '-1A',
             c.code, '00', '', '', '', 'car_master', c.name || ' Master Assembly', ?, 'Created automatically'
        FROM cars c
       WHERE c.code = ?
         AND NOT EXISTS (SELECT 1 FROM deleted_records d WHERE d.base = c.code || '-00-MASR' || c.code)
      RETURNING base`).bind(AUTO_OWNER, car.code),
    env.DB.prepare(`
      INSERT OR IGNORE INTO records ${cols}
      SELECT c.code || '-' || s.code || '-' || s.master_prefix || c.code,
             c.code || '-' || s.code || '-' || s.master_prefix || c.code || '-1A',
             c.code, s.code, '', '', '', 'subsystem_master', s.name || ' Master Assembly', ?, 'Created automatically'
        FROM cars c, systems s
       WHERE c.code = ? AND s.is_active = 1 AND s.has_master = 1
         AND NOT EXISTS (SELECT 1 FROM deleted_records d
                          WHERE d.base = c.code || '-' || s.code || '-' || s.master_prefix || c.code)
      RETURNING base`).bind(AUTO_OWNER, car.code),
  ]);
  const bases = made.flatMap((r) => r.results.map((x) => x.base));
  if (!bases.length) return;
  await env.DB.batch([
    ...bases.map((base) => env.DB.prepare(
      `INSERT OR IGNORE INTO revisions (base, rev, rev_num, rev_letter, reason, actor)
       VALUES (?, '1A', 1, 'A', 'Created automatically', ?)`).bind(base, AUTO_OWNER)),
    auditStmt(env, AUTO_OWNER, "issue", car.code, { event: "masters_created", bases }),
  ]);
}

// ---------------------------------------------------------------------------
// Issue -- the part that must never get this wrong
// ---------------------------------------------------------------------------

async function issue(request, env, user) {
  requireOnboarding(user);
  const body = await request.json().catch(() => ({}));
  const car = await activeCar(env);
  const systems = await loadSystems(env);

  const kind = String(body.kind || "part");
  const system = String(body.system || "").toUpperCase();
  const description = String(body.description || "").trim();

  // Before anything else: this is not a validation slip, it is a whole kind
  // of number that nobody generates any more. See ensureMasters().
  if (MASTER_KINDS.has(kind)) {
    return bad("Car and subsystem masters are created automatically — every car gets exactly " +
               "one of each. Find them at the top of Browse or on the Reference page.", 422, { field: "kind" });
  }
  if (!description) return bad("A description is required.", 422, { field: "description" });
  if (description.length > 200) return bad("Description must be 200 characters or fewer.", 422, { field: "description" });
  if (!systems[system]) return bad(`Unknown subsystem "${system}".`, 422, { field: "system" });

  const sys = systems[system];
  requireIssueAccess(user, sys, systems);
  const block = String(body.block || "");
  const assy = String(body.assy || "");

  // Where in the tree does this land, and which slot are we allocating?
  let scope, slotField, slotFrom;
  if (kind === "part") {
    if (!/^\d{2}$/.test(block)) return bad("Pick a block.", 422, { field: "block" });
    if (!/^\d{2}$/.test(assy)) return bad("Pick an assembly.", 422, { field: "assy" });
    const blockRow = await env.DB
      .prepare("SELECT 1 FROM blocks WHERE car = ? AND system = ? AND block = ?")
      .bind(car.code, system, block).first();
    if (!blockRow) return bad(`Block ${block} does not exist for ${system}. Create it on the Admin page first.`, 422, { field: "block" });
    scope = { block, assy };
    slotField = "part";
    // part 00 is the assembly's own master drawing; real parts start at 01.
    slotFrom = body.master ? 0 : 1;
  } else if (kind === "assembly") {
    if (!/^\d{2}$/.test(block)) return bad("Pick a block.", 422, { field: "block" });
    const blockRow = await env.DB
      .prepare("SELECT 1 FROM blocks WHERE car = ? AND system = ? AND block = ?")
      .bind(car.code, system, block).first();
    if (!blockRow) return bad(`Block ${block} does not exist for ${system}. Create it on the Admin page first.`, 422, { field: "block" });
    scope = { block };
    slotField = "assy";
    // assy 00 is the block master; real assemblies start at 01.
    slotFrom = body.master ? 0 : 1;
  } else {
    return bad(`Unknown kind "${kind}".`, 422, { field: "kind" });
  }

  const meta = extractMeta(body);
  const wantMaster = !!body.master;

  // ------------------------------------------------------------------
  // Allocation.
  //
  // The next slot is computed INSIDE the INSERT, so there is no window
  // between "read the highest" and "write the next" for another request to
  // slip into. SQLite serialises the statement; every concurrent caller
  // therefore sees a different MAX and lands on a different slot. The earlier
  // read-then-insert version needed one retry per competing request and fell
  // over at ~8-way concurrency.
  //
  // Masters are not allocated at all -- slot 00 is fixed, and the UNIQUE index
  // reports the conflict if one already exists.
  // ------------------------------------------------------------------
  const isPart = kind === "part";
  const slotCol = isPart ? "part" : "assy";

  if (wantMaster) {
    return issueFixedSlot(env, user, {
      car: car.code, system, sys, kind, block: scope.block,
      assy: isPart ? scope.assy : "00",
      part: isPart ? "00" : "",
      description, meta,
    });
  }

  const cols = `(base, number, car, system, block, assy, part, kind, description,
     material, process, vendor, qty_per_car, in_cad, drawing_done,
     in_cost_report, notes, legacy_ref, owner_email, owner_name)`;

  // The literal text that precedes the allocated slot in the number.
  const stem = isPart
    ? [car.code, system, scope.block + scope.assy]
    : [car.code, system, sys.assembly_prefix + scope.block];
  const stemSql = "? || '-' || ? || '-' || ? || nxt.slot";

  const scopeSql = isPart
    ? "car = ? AND system = ? AND block = ? AND assy = ? AND part <> ''"
    : "car = ? AND system = ? AND block = ? AND assy <> ''";
  const scopeBinds = isPart
    ? [car.code, system, scope.block, scope.assy]
    : [car.code, system, scope.block];

  // The MAX spans `records` AND `deleted_records`. Deleting a row removes it
  // from the registry but must never hand its number back -- see
  // migrations/0006_deletions.sql. Without the UNION, deleting the highest part
  // in a group reissues that exact number to the next person who presses
  // Generate, and the number stops meaning one thing forever.
  const sql = `
    INSERT INTO records ${cols}
    SELECT
      ${stemSql},
      ${stemSql} || '-1A',
      ?, ?, ?, ${isPart ? "?" : "nxt.slot"}, ${isPart ? "nxt.slot" : "''"}, ?, ?,
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    FROM (
      SELECT printf('%02d', COALESCE(MAX(slot), 0) + 1) AS slot FROM (
        SELECT CAST(${slotCol} AS INTEGER) AS slot FROM records         WHERE ${scopeSql}
        UNION ALL
        SELECT CAST(${slotCol} AS INTEGER) AS slot FROM deleted_records WHERE ${scopeSql}
      )
    ) AS nxt
    WHERE CAST(nxt.slot AS INTEGER) BETWEEN 1 AND 99
    RETURNING *`;

  const binds = [
    ...stem, ...stem,                                   // base, then number
    car.code, system, scope.block,                      // car, system, block
    ...(isPart ? [scope.assy] : []),                    // assy (part only)
    kind, description,
    meta.material, meta.process, meta.vendor, meta.qty_per_car,
    meta.in_cad, meta.drawing_done, meta.in_cost_report,
    meta.notes, meta.legacy_ref, user.email, user.name,
    ...scopeBinds, ...scopeBinds,   // once per arm of the UNION above
  ];

  // A tiny retry remains only for transient D1 errors, not for contention.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // RETURNING, not meta.changes + meta.last_row_id. Once the FTS triggers
      // in migration 0008 existed, those counters started including the
      // index writes the triggers make, and "the row I just inserted" became
      // a guess. RETURNING hands back exactly the rows this statement wrote.
      const { results } = await env.DB.prepare(sql).bind(...binds).all();
      const saved = results[0];
      if (!saved) {
        return bad(
          `This group is full -- ${slotCol} 99 has already been issued and numbers ` +
          `are never reused. It needs a new ${isPart ? "assembly" : "block"}. ` +
          `Talk to your subsystem lead.`, 409);
      }

      // Revision + audit are written after the number is safely committed. If
      // either failed the number would still be validly issued, so they must
      // not be able to roll the allocation back.
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO revisions (base, rev, rev_num, rev_letter, reason, actor)
                        VALUES (?, '1A', 1, 'A', 'Initial release', ?)`).bind(saved.base, user.email),
        auditStmt(env, user.email, "issue", saved.base,
                  { number: saved.number, description, kind, attempt }),
      ]);
      return json({ record: saved, attempts: attempt + 1 }, 201);
    } catch (e) {
      if (attempt === 2) throw e;
    }
  }
}

/**
 * Issue a run of part numbers in one statement.
 *
 * This is the difference between the registry and the spreadsheet it replaces.
 * A lead sitting down to number their subsystem has forty parts to enter, and
 * forty trips through a form is the moment they open Excel instead.
 *
 * ONE INSERT, not forty. A `VALUES` CTE carries the descriptions, the
 * allocator runs once, and row N lands on slot MAX+N:
 *
 *     WITH items(n, description) AS (VALUES (1,?),(2,?),...)
 *     INSERT INTO records ... SELECT ... nxt.slot + items.n ... FROM items, nxt
 *     WHERE nxt.slot + (SELECT MAX(n) FROM items) <= 99
 *
 * Two properties follow from it being a single statement, and both matter:
 *
 *   - It is atomic without a transaction. Forty separate INSERTs could half
 *     succeed; this either writes the whole run or writes nothing.
 *   - The capacity check is on the HIGHEST slot, not each one. Without that,
 *     a run that overflows 99 would insert the ones that fit and silently
 *     drop the rest -- the worst possible outcome, because the caller gets a
 *     success and a short list.
 *
 * Parts only. Assemblies get created a handful at a time and the branching to
 * support both here would double the SQL for a case nobody has.
 */
const BULK_MAX = 50;

async function issueBulk(request, env, user) {
  requireOnboarding(user);
  const body = await request.json().catch(() => ({}));
  const car = await activeCar(env);
  const systems = await loadSystems(env);

  const system = String(body.system || "").toUpperCase();
  const block = String(body.block || "");
  const assy = String(body.assy || "");
  if (!systems[system]) return bad(`Unknown subsystem "${system}".`, 422, { field: "system" });
  requireIssueAccess(user, systems[system], systems);
  if (!/^\d{2}$/.test(block)) return bad("Pick a block.", 422, { field: "block" });
  if (!/^\d{2}$/.test(assy)) return bad("Pick an assembly.", 422, { field: "assy" });

  const blockRow = await env.DB
    .prepare("SELECT 1 FROM blocks WHERE car = ? AND system = ? AND block = ?")
    .bind(car.code, system, block).first();
  if (!blockRow) {
    return bad(`Block ${block} does not exist for ${system}. Create it on the Admin page first.`,
               422, { field: "block" });
  }

  // One description per line. Blank lines are skipped rather than rejected --
  // pasting a column out of a spreadsheet brings trailing newlines with it.
  const lines = (Array.isArray(body.descriptions)
    ? body.descriptions
    : String(body.descriptions || "").split(/\r?\n/))
    .map((d) => String(d).trim())
    .filter(Boolean);

  if (!lines.length) return bad("Give at least one description, one per line.", 422, { field: "descriptions" });
  if (lines.length > BULK_MAX) {
    return bad(`${lines.length} is more than one sitting. Do ${BULK_MAX} at a time — ` +
               `a run that long usually wants splitting across assemblies anyway.`,
               422, { field: "descriptions" });
  }
  const tooLong = lines.filter((d) => d.length > 200);
  if (tooLong.length) {
    return bad(`${tooLong.length} description(s) are over 200 characters. First: “${tooLong[0].slice(0, 60)}…”`,
               422, { field: "descriptions" });
  }

  const meta = extractMeta(body);
  const stem = [car.code, system, block + assy];
  const slot = "printf('%02d', nxt.slot + items.n)";
  const stemSql = `? || '-' || ? || '-' || ? || ${slot}`;
  const scopeSql = "car = ? AND system = ? AND block = ? AND assy = ? AND part <> ''";
  const scopeBinds = [car.code, system, block, assy];

  const sql = `
    WITH items(n, description) AS (VALUES ${lines.map((_, i) => `(${i + 1}, ?)`).join(", ")}),
         nxt AS (
           SELECT COALESCE(MAX(slot), 0) AS slot FROM (
             SELECT CAST(part AS INTEGER) AS slot FROM records         WHERE ${scopeSql}
             UNION ALL
             SELECT CAST(part AS INTEGER) AS slot FROM deleted_records WHERE ${scopeSql}
           )
         )
    INSERT INTO records
      (base, number, car, system, block, assy, part, kind, description,
       material, process, vendor, qty_per_car, in_cad, drawing_done,
       in_cost_report, notes, legacy_ref, owner_email, owner_name)
    SELECT
      ${stemSql},
      ${stemSql} || '-1A',
      ?, ?, ?, ?, ${slot}, 'part', items.description,
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    FROM items, nxt
    WHERE nxt.slot + (SELECT MAX(n) FROM items) <= 99
    RETURNING *`;

  const binds = [
    ...lines,                                        // the items CTE
    ...scopeBinds, ...scopeBinds,                    // one per arm of the UNION
    ...stem, ...stem,                                // base, then number
    car.code, system, block, assy,
    meta.material, meta.process, meta.vendor, meta.qty_per_car,
    meta.in_cad, meta.drawing_done, meta.in_cost_report,
    meta.notes, meta.legacy_ref, user.email, user.name,
  ];

  // RETURNING is the only way to know which rows this wrote. The obvious
  // alternative -- last_row_id back N -- is wrong here, because the FTS
  // triggers from migration 0008 write to the index inside the same
  // statement and move those counters.
  const { results } = await env.DB.prepare(sql).bind(...binds).all();
  if (!results.length) {
    return bad(
      `There is not room for ${lines.length} more part${lines.length === 1 ? "" : "s"} in ` +
      `${car.code}-${system}-${block}${assy} before slot 99, and numbers are never reused. ` +
      `Start a new assembly group and run it again.`, 409);
  }
  const saved = [...results].sort((a, b) => a.part.localeCompare(b.part));

  // Revisions and audit follow the committed numbers and never gate them.
  await env.DB.batch([
    ...saved.map((r) =>
      env.DB.prepare(`INSERT INTO revisions (base, rev, rev_num, rev_letter, reason, actor)
                      VALUES (?, '1A', 1, 'A', 'Initial release', ?)`).bind(r.base, user.email)),
    auditStmt(env, user.email, "issue", `${car.code}-${system}-${block}${assy}`,
              { event: "bulk", count: saved.length,
                first: saved[0]?.number, last: saved[saved.length - 1]?.number }),
  ]);

  return json({ records: saved, count: saved.length }, 201);
}

/** Masters and other fixed-slot records: the number is fully determined. */
async function issueFixedSlot(env, user, r) {
  const base = formatBase({
    car: r.car, system: r.system, kind: r.kind,
    block: r.block, assy: r.assy, part: r.part,
    assemblyPrefix: r.sys.assembly_prefix, masterPrefix: r.sys.master_prefix,
  });
  const number = formatNumber(base, 1, "A");
  let inserted;
  try {
    // The NOT EXISTS arm keeps a deleted master's number burned. It lives
    // inside the INSERT rather than in a preceding SELECT for the same reason
    // the allocator does: a check-then-insert is a race, and this one is
    // guarding the uniqueness of a number.
    const { results } = await env.DB.prepare(`
      INSERT INTO records
        (base, number, car, system, block, assy, part, kind, description,
         material, process, vendor, qty_per_car, in_cad, drawing_done,
         in_cost_report, notes, legacy_ref, owner_email, owner_name)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM deleted_records WHERE base = ?)
      RETURNING *
    `).bind(base, number, r.car, r.system, r.block, r.assy, r.part, r.kind, r.description,
            r.meta.material, r.meta.process, r.meta.vendor, r.meta.qty_per_car,
            r.meta.in_cad, r.meta.drawing_done, r.meta.in_cost_report,
            r.meta.notes, r.meta.legacy_ref, user.email, user.name, base).all();
    inserted = results[0];
  } catch (e) {
    if (isUniqueViolation(e)) {
      const existing = await env.DB.prepare("SELECT * FROM records WHERE base = ?").bind(base).first();
      return bad(
        `${base} already exists: "${existing?.description}". ` +
        `Each group has exactly one master (slot 00).`, 409, { record: existing });
    }
    throw e;
  }
  if (!inserted) {
    const gone = await env.DB.prepare("SELECT * FROM deleted_records WHERE base = ?").bind(base).first();
    return bad(
      `${base} was deleted on ${gone?.deleted_at} and its number stays burned. ` +
      `A number is never issued twice, even for a record that no longer exists.`, 409);
  }

  // Revision and audit follow the committed number, never gate it -- if either
  // failed the number would still be validly issued.
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO revisions (base, rev, rev_num, rev_letter, reason, actor)
                    VALUES (?, '1A', 1, 'A', 'Initial release', ?)`).bind(base, user.email),
    auditStmt(env, user.email, "issue", base, { number, description: r.description, kind: r.kind }),
  ]);
  return json({ record: inserted }, 201);
}

const bit = (v) => (v ? 1 : 0);
function extractMeta(b) {
  const n = (v) => (v === "" || v === undefined || v === null ? null : String(v).slice(0, 500));
  const qty = parseInt(b.qty_per_car, 10);
  return {
    material: n(b.material), process: n(b.process), vendor: n(b.vendor),
    qty_per_car: Number.isFinite(qty) && qty > 0 ? qty : null,
    in_cad: bit(b.in_cad), drawing_done: bit(b.drawing_done),
    in_cost_report: bit(b.in_cost_report),
    notes: n(b.notes), legacy_ref: n(b.legacy_ref),
  };
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

async function listRecords(env, url) {
  const q = url.searchParams;
  const where = [];
  const binds = [];
  for (const [param, col] of [["car", "car"], ["system", "system"], ["block", "block"],
                              ["assy", "assy"], ["kind", "kind"], ["status", "status"],
                              ["owner", "owner_email"]]) {
    const v = q.get(param);
    if (v) { where.push(`${col} = ?`); binds.push(v.toUpperCase() === v ? v : v); }
  }
  const text = q.get("q");
  if (text) {
    where.push("(base LIKE ? OR description LIKE ? OR notes LIKE ? OR vendor LIKE ?)");
    binds.push(...Array(4).fill(`%${text}%`));
  }
  const limit = Math.min(parseInt(q.get("limit") || "500", 10), 2000);
  const sql = `SELECT * FROM records ${where.length ? "WHERE " + where.join(" AND ") : ""}
               ORDER BY system, block, assy, part LIMIT ?`;
  const { results } = await env.DB.prepare(sql).bind(...binds, limit).all();
  return json({ records: results, count: results.length });
}

async function getRecord(env, base) {
  const record = await env.DB.prepare("SELECT * FROM records WHERE base = ?").bind(base).first();
  if (!record) return bad(`No record ${base}.`, 404);
  const [revs, children, lineage] = await Promise.all([
    env.DB.prepare("SELECT * FROM revisions WHERE base = ? ORDER BY id").bind(base).all(),
    record.kind === "assembly"
      ? env.DB.prepare(`SELECT * FROM records WHERE car=? AND system=? AND block=? AND assy=? AND kind='part'
                        ORDER BY part`).bind(record.car, record.system, record.block, record.assy).all()
      : Promise.resolve({ results: [] }),
    // Both ends of the supersedes chain, so the drawer can show what this
    // replaced and what replaced it without a second round trip.
    env.DB.prepare(`SELECT base, number, description, status FROM records
                    WHERE base = ? OR base = ?`)
      .bind(record.supersedes ?? "", record.superseded_by ?? "").all(),
  ]);
  const byBase = Object.fromEntries(lineage.results.map((r) => [r.base, r]));
  return json({
    record,
    revisions: revs.results,
    children: children.results,
    supersedes: byBase[record.supersedes] ?? null,
    superseded_by: byBase[record.superseded_by] ?? null,
  });
}

/** The organized view: system -> block -> assembly -> parts. */
async function tree(env, url) {
  const car = url.searchParams.get("car") || (await activeCar(env)).code;
  const [systems, blocks, records] = await Promise.all([
    loadSystems(env),
    env.DB.prepare("SELECT * FROM blocks WHERE car = ? ORDER BY system, block").bind(car).all(),
    env.DB.prepare("SELECT * FROM records WHERE car = ? ORDER BY system, block, assy, part").bind(car).all(),
  ]);
  const out = [];
  for (const code of Object.keys(systems)) {
    const sysBlocks = blocks.results.filter((b) => b.system === code);
    const sysRecords = records.results.filter((r) => r.system === code);
    out.push({
      system: systems[code],
      master: sysRecords.find((r) => r.kind === "subsystem_master") || null,
      blocks: sysBlocks.map((b) => {
        const inBlock = sysRecords.filter((r) => r.block === b.block);
        const assemblies = [...new Set(inBlock.map((r) => r.assy))].sort();
        return {
          ...b,
          assemblies: assemblies.map((a) => ({
            assy: a,
            assembly: inBlock.find((r) => r.assy === a && r.kind === "assembly") || null,
            parts: inBlock.filter((r) => r.assy === a && r.kind === "part"),
          })),
        };
      }),
    });
  }
  // The car master belongs to no subsystem (its code is 00), so it would
  // otherwise fall through every filter above.
  const carMaster = records.results.find((r) => r.kind === "car_master") || null;
  return json({ car, car_master: carMaster, tree: out });
}

/**
 * What somebody typed, as an FTS5 MATCH expression.
 *
 * Only [a-z0-9] survives, which is both the sanitiser and the tokeniser: FTS5
 * has its own query language (AND, OR, NOT, NEAR, quotes, colons) and a bare
 * user string dropped into MATCH is a syntax error at best. Stripping to
 * alphanumerics means nothing a person types can be read as an operator.
 *
 * Every token gets a `*`, so the index answers as you type -- "front bellcr"
 * finds "Front Bellcrank Pivot Support Plate". Joined with AND, so word order
 * does not matter, which is the whole reason LIKE was not good enough.
 */
function ftsQuery(raw) {
  const tokens = String(raw ?? "").toLowerCase().match(/[a-z0-9]+/g) || [];
  if (!tokens.length) return null;
  return tokens.slice(0, 8).map((t) => `${t}*`).join(" AND ");
}

/**
 * Search current registry, historical numbers, and vendor parts at once.
 *
 * Two indexes, because they answer different questions. FTS5 handles the
 * words; a LIKE on the number handles "010301", which is not a word and is
 * not in the text index. A row matching either is a hit.
 *
 * Order stays registry order (system, block, assembly, part) rather than
 * relevance: the results render as grouped tables, and the command palette
 * relies on the API's grouping. Relevance ordering is what /api/similar is
 * for -- see below.
 *
 * A car narrows all three: "SR17" typed anywhere in the query, or `car=17`
 * from the Search page's car picker. The typed one wins, because it is the
 * more recent thing the person said. A car with no other words is "show me
 * that car", which is why the cap rises for it: SR-17 alone has ~470 numbers
 * and the text-search cap of 100 would silently hide most of them.
 */
const SEARCH_LIMIT = 100;
const CAR_LIST_LIMIT = 1000;

async function search(env, url) {
  const typed = splitCarQuery(url.searchParams.get("q"));
  const picked = url.searchParams.get("car") || "";
  const car = typed.car || (/^\d{2}$/.test(picked) ? picked : null);
  const q = typed.text;
  if (!q && !car) return json({ records: [], legacy: [], vendor: [], car: null, limit: 0 });
  const limit = q ? SEARCH_LIMIT : CAR_LIST_LIMIT;

  // Words go to the FTS index, fragments of a number to LIKE, and a query with
  // no letters or digits at all ("--") skips MATCH entirely. It used to be
  // handed a placeholder that FTS5 rejected as a syntax error -- a 500 for
  // typing punctuation.
  const m = ftsQuery(q);
  const where = (fts, likeCols) => {
    const parts = [], binds = [];
    if (q) {
      const any = [];
      if (m) { any.push(`id IN (SELECT rowid FROM ${fts} WHERE ${fts} MATCH ?)`); binds.push(m); }
      for (const col of likeCols) { any.push(`${col} LIKE ?`); binds.push(`%${q}%`); }
      parts.push(`(${any.join(" OR ")})`);
    }
    if (car) { parts.push("car = ?"); binds.push(car); }
    return { sql: parts.join(" AND "), binds };
  };
  const r = where("records_fts", ["base", "number"]);
  const l = where("legacy_fts", ["number", "as_written"]);
  const v = where("vendor_fts", ["number"]);

  const [records, legacy, vendor] = await Promise.all([
    env.DB.prepare(`SELECT * FROM records WHERE ${r.sql}
                    ORDER BY car DESC, system, block, assy, part LIMIT ?`).bind(...r.binds, limit).all(),
    env.DB.prepare(`SELECT * FROM legacy_parts WHERE ${l.sql}
                    ORDER BY number LIMIT ?`).bind(...l.binds, limit).all(),
    env.DB.prepare(`SELECT * FROM vendor_parts WHERE ${v.sql}
                    ORDER BY number LIMIT ?`).bind(...v.binds, limit).all(),
  ]);
  return json({ records: records.results, legacy: legacy.results, vendor: vendor.results, car, limit });
}

/**
 * "Does this already exist?", asked while the description is still being
 * typed.
 *
 * The training teaches searching before designing, and this is the version of
 * that rule the app can enforce for you: it runs on every keystroke in the
 * description field and puts near-matches in front of somebody a second
 * before they mint a duplicate. SR-17 lost 13 numbers to exactly this.
 *
 * Ordered by FTS rank, not registry order -- here the whole point is which
 * one is most like what you are typing.
 */
async function similar(env, url) {
  const m = ftsQuery(url.searchParams.get("q") || "");
  // Two characters is a prefix of half the registry; it is noise, not a match.
  if (!m || (url.searchParams.get("q") || "").trim().length < 4) {
    return json({ records: [], legacy: [] });
  }
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "5", 10), 20);
  const [records, legacy] = await Promise.all([
    env.DB.prepare(`
      SELECT r.* FROM records_fts f JOIN records r ON r.id = f.rowid
      WHERE f.records_fts MATCH ? AND r.status <> 'void'
      ORDER BY rank LIMIT ?`).bind(m, limit).all(),
    env.DB.prepare(`
      SELECT l.* FROM legacy_fts f JOIN legacy_parts l ON l.id = f.rowid
      WHERE f.legacy_fts MATCH ?
      ORDER BY rank LIMIT ?`).bind(m, limit).all(),
  ]);
  return json({ records: records.results, legacy: legacy.results });
}

// ---------------------------------------------------------------------------
// Mutate
// ---------------------------------------------------------------------------

const EDITABLE = ["description", "material", "process", "vendor", "qty_per_car",
                  "in_cad", "drawing_done", "in_cost_report", "notes", "legacy_ref"];

async function updateRecord(request, env, user, base) {
  const rec = await env.DB.prepare("SELECT * FROM records WHERE base = ?").bind(base).first();
  if (!rec) return bad(`No record ${base}.`, 404);
  if (rec.owner_email !== user.email && !canEditSystem(user, rec.system)) {
    return bad(`${base} belongs to ${rec.owner_email}. Only they, a ${rec.system} lead, or an admin can edit it.`, 403);
  }
  const body = await request.json().catch(() => ({}));
  const sets = [], binds = [];
  for (const f of EDITABLE) {
    if (!(f in body)) continue;
    let v = body[f];
    if (["in_cad", "drawing_done", "in_cost_report"].includes(f)) v = bit(v);
    if (f === "qty_per_car") { const n = parseInt(v, 10); v = Number.isFinite(n) && n > 0 ? n : null; }
    if (f === "description" && !String(v).trim()) return bad("Description cannot be empty.", 422);
    sets.push(`${f} = ?`); binds.push(v);
  }
  /* --- supersedes ---------------------------------------------------------
     `supersedes`, `superseded_by` and status 'superseded' were all in the
     first migration and nothing ever read or wrote them: the concept was
     designed and then left half-built, which is worse than not having it.
     This is the other half.

     It is a link, not a field, so it is applied separately from the plain
     column writes above: setting it writes BOTH rows -- this one points back,
     the old one points forward and stops being active. `legacy_ref` stays what
     it always was, free text for a number from an older car; this is for
     lineage inside the same registry. */
  const extra = [];
  let supersedes;
  if ("supersedes" in body) {
    supersedes = String(body.supersedes || "").trim().toUpperCase();
    if (supersedes === base) return bad("A record cannot supersede itself.", 422, { field: "supersedes" });
    if (supersedes) {
      const target = await env.DB.prepare("SELECT * FROM records WHERE base = ?").bind(supersedes).first();
      if (!target) {
        return bad(`No record ${supersedes} to supersede. Use Replaces for a number from an ` +
                   `older car — this is for parts already in this registry.`, 422, { field: "supersedes" });
      }
      extra.push(
        env.DB.prepare(`UPDATE records SET superseded_by = ?,
                          status = CASE WHEN status = 'active' THEN 'superseded' ELSE status END,
                          updated_at = datetime('now')
                        WHERE base = ?`).bind(base, supersedes));
    }
    if (rec.supersedes && rec.supersedes !== supersedes) {
      // Repointing or clearing: let the old target go back to being active.
      extra.push(
        env.DB.prepare(`UPDATE records SET superseded_by = NULL,
                          status = CASE WHEN status = 'superseded' THEN 'active' ELSE status END,
                          updated_at = datetime('now')
                        WHERE base = ? AND superseded_by = ?`).bind(rec.supersedes, base));
    }
    sets.push("supersedes = ?"); binds.push(supersedes || null);
  }

  if (!sets.length) return bad("Nothing to update.", 422);
  sets.push("updated_at = datetime('now')");
  await env.DB.batch([
    env.DB.prepare(`UPDATE records SET ${sets.join(", ")} WHERE base = ?`).bind(...binds, base),
    ...extra,
    auditStmt(env, user.email, "update", base, body),
  ]);
  const saved = await env.DB.prepare("SELECT * FROM records WHERE base = ?").bind(base).first();
  return json({ record: saved });
}

async function revise(request, env, user, base) {
  const rec = await env.DB.prepare("SELECT * FROM records WHERE base = ?").bind(base).first();
  if (!rec) return bad(`No record ${base}.`, 404);
  if (rec.status === "void") return bad(`${base} is void and cannot be revised.`, 409);
  const { reason } = await request.json().catch(() => ({}));
  if (!String(reason || "").trim()) return bad("A reason for the revision is required.", 422, { field: "reason" });

  const next = nextRevision(rec);
  const rev = formatRev(next.rev_num, next.rev_letter);
  await env.DB.batch([
    env.DB.prepare(`UPDATE records SET rev_num = ?, rev_letter = ?, number = ?, updated_at = datetime('now')
                    WHERE base = ?`).bind(next.rev_num, next.rev_letter, `${base}-${rev}`, base),
    env.DB.prepare(`INSERT INTO revisions (base, rev, rev_num, rev_letter, released, reason, actor)
                    VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(base, rev, next.rev_num, next.rev_letter, rec.released, reason, user.email),
    auditStmt(env, user.email, "revise", base, { from: `${rec.rev_num}${rec.rev_letter}`, to: rev, reason }),
  ]);
  const saved = await env.DB.prepare("SELECT * FROM records WHERE base = ?").bind(base).first();
  return json({ record: saved });
}

async function release(request, env, user, base) {
  const rec = await env.DB.prepare("SELECT * FROM records WHERE base = ?").bind(base).first();
  if (!rec) return bad(`No record ${base}.`, 404);
  if (rec.released) return bad(`${base} is already released at rev ${rec.rev_num}${rec.rev_letter}.`, 409);
  await env.DB.batch([
    env.DB.prepare("UPDATE records SET released = 1, updated_at = datetime('now') WHERE base = ?").bind(base),
    auditStmt(env, user.email, "release", base, { at_rev: `${rec.rev_num}${rec.rev_letter}` }),
  ]);
  const saved = await env.DB.prepare("SELECT * FROM records WHERE base = ?").bind(base).first();
  return json({
    record: saved,
    note: `Released at rev ${rec.rev_num}${rec.rev_letter}. Further changes now bump the letter (${rec.rev_num}B, ${rec.rev_num}C...).`,
  });
}

async function voidRecord(request, env, user, base) {
  const rec = await env.DB.prepare("SELECT * FROM records WHERE base = ?").bind(base).first();
  if (!rec) return bad(`No record ${base}.`, 404);
  if (!canEditSystem(user, rec.system) && rec.owner_email !== user.email) {
    return bad(`Only ${rec.owner_email}, a ${rec.system} lead, or an admin can void ${base}.`, 403);
  }
  if (MASTER_KINDS.has(rec.kind)) return masterIsPermanent(rec, "voided");
  const { reason } = await request.json().catch(() => ({}));
  if (!String(reason || "").trim()) return bad("A reason is required to void a number.", 422, { field: "reason" });
  await env.DB.batch([
    env.DB.prepare("UPDATE records SET status = 'void', notes = COALESCE(notes || ' | ', '') || ?, updated_at = datetime('now') WHERE base = ?")
      .bind(`VOID: ${reason}`, base),
    auditStmt(env, user.email, "void", base, { reason }),
  ]);
  return json({
    ok: true,
    note: `${base} is void. The number stays burned -- it will never be issued again.`,
  });
}

/**
 * Delete -- the other half of void.
 *
 * Void keeps the row because the number escaped: it is on a drawing, a PO, a
 * CAD filename, and somebody will look it up. Delete is for a record that never
 * should have existed -- wrong subsystem, typo'd block, a double click that
 * issued two numbers. The row leaves the registry entirely.
 *
 * What does NOT leave is the number. A tombstone goes into deleted_records and
 * the allocator takes its MAX across both tables, so the slot stays a gap
 * forever. That is the one rule of this registry and deleting a row is not
 * allowed to break it. See migrations/0006_deletions.sql.
 *
 * The typed confirmation is checked here as well as in the browser. A dialog
 * only protects a person who is looking at it; this protects against a stray
 * fetch, a replayed request, and a future caller that forgets to ask.
 */
const DELETE_PHRASE = "DELETE";

/* Car and subsystem masters are the top of the car's structure, and the
   registry recreates them if they go missing (ensureMasters). Voiding or
   deleting one would either fight that or leave a car with no top level. Their
   description, revision and release all still work like any record's. */
const masterIsPermanent = (rec, verb) =>
  bad(`${rec.number} is ${rec.kind === "car_master" ? "the car" : "a subsystem"} master. Masters ` +
      `are created automatically, one per car and subsystem, and cannot be ${verb}. ` +
      `Edit its description instead.`, 409);

const confirmed = (body) =>
  String(body?.confirm ?? "").trim().toUpperCase() === DELETE_PHRASE;

async function deleteRecord(request, env, user, base) {
  const rec = await env.DB.prepare("SELECT * FROM records WHERE base = ?").bind(base).first();
  if (!rec) return bad(`No record ${base}.`, 404);

  if (rec.owner_email !== user.email && !canEditSystem(user, rec.system)) {
    return bad(`${base} belongs to ${rec.owner_email}. Only they, a ${rec.system} lead, ` +
               `or an admin can delete it.`, 403);
  }
  if (MASTER_KINDS.has(rec.kind)) return masterIsPermanent(rec, "deleted");
  // Released means a drawing went to the shop under this number, so somebody
  // outside this app is holding it. Deleting is still possible -- releases get
  // pressed by mistake too -- but it takes an admin.
  if (rec.released && user.role !== "admin") {
    return bad(`${base} has been released to manufacturing at rev ${rec.rev_num}${rec.rev_letter}, ` +
               `so a drawing may already carry this number. Void it instead, or ask an admin ` +
               `if it genuinely needs deleting.`, 409);
  }

  const body = await request.json().catch(() => ({}));
  if (!confirmed(body)) {
    return bad(`Deleting ${base} needs the word ${DELETE_PHRASE} typed to confirm.`, 422,
               { field: "confirm", phrase: DELETE_PHRASE });
  }
  const reason = String(body.reason || "").trim() || null;

  await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO deleted_records
        (base, number, car, system, block, assy, part, kind, description,
         owner_email, created_at, deleted_by, reason, snapshot)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(rec.base, rec.number, rec.car, rec.system, rec.block, rec.assy, rec.part,
            rec.kind, rec.description, rec.owner_email, rec.created_at,
            user.email, reason, JSON.stringify(rec)),
    // Explicit, rather than leaning on ON DELETE CASCADE: whether D1 has
    // foreign keys enforced is not a thing this should depend on.
    env.DB.prepare("DELETE FROM revisions WHERE base = ?").bind(base),
    env.DB.prepare("DELETE FROM records WHERE base = ?").bind(base),
    auditStmt(env, user.email, "delete", base,
              { number: rec.number, description: rec.description, kind: rec.kind, reason }),
  ]);

  return json({
    ok: true,
    deleted: rec,
    note: `${rec.number} is gone from the registry. The number stays burned — it will ` +
          `never be issued again, so the gap in the sequence is correct.`,
  });
}

/**
 * Mark the training done.
 *
 * Deliberately not idempotent-silent: re-running it does not reset the date,
 * so somebody replaying this request cannot make themselves look newly
 * trained, and the audit trail keeps the first pass with the score it earned.
 */
async function finishOnboarding(request, env, user) {
  const body = await request.json().catch(() => ({}));
  const score = Number.isFinite(+body.score) ? +body.score : null;
  const total = Number.isFinite(+body.total) ? +body.total : null;

  if (user.onboarded_at) return json({ ok: true, onboarded_at: user.onboarded_at, already: true });

  // A member finishes the intro already knowing where they may number. Leads
  // and admins issue anywhere, so for them the subteam is optional.
  let subteam = null;
  if (!user.subsystems.length && (body.subteam || user.role === "member")) {
    const picked = await pickableSubteam(env, body.subteam);
    if (picked.error) return picked.error;
    subteam = picked.code;
  }

  await env.DB.batch([
    env.DB.prepare("UPDATE members SET onboarded_at = datetime('now') WHERE email = ? AND onboarded_at IS NULL")
      .bind(user.email),
    ...(subteam ? [env.DB.prepare(
      "UPDATE members SET subsystems = ? WHERE email = ? AND COALESCE(subsystems, '') = ''")
      .bind(subteam, user.email)] : []),
    auditStmt(env, user.email, "admin", user.email, { event: "onboarded", score, total, subteam }),
  ]);
  const row = await env.DB.prepare("SELECT onboarded_at, subsystems FROM members WHERE email = ?")
    .bind(user.email).first();
  return json({ ok: true, onboarded_at: row?.onboarded_at, subsystems: parseSubsystems(row?.subsystems) });
}

/**
 * A member says which subteam they are on -- once.
 *
 * For everyone who finished the intro before subteams existed. After the
 * first pick only an admin can change it (Admin -> People), otherwise the
 * lock is one dropdown away from not being a lock. The WHERE clause makes the
 * once-only rule hold even for two tabs submitting at the same moment.
 */
async function chooseSubteam(request, env, user) {
  const body = await request.json().catch(() => ({}));
  if (user.subsystems.length) {
    return bad(`You are already on ${user.subsystems.join(", ")}. An admin can change that on the Admin page.`, 409);
  }
  const picked = await pickableSubteam(env, body.system);
  if (picked.error) return picked.error;
  const r = await env.DB
    .prepare("UPDATE members SET subsystems = ? WHERE email = ? AND COALESCE(subsystems, '') = ''")
    .bind(picked.code, user.email).run();
  if (!r.meta.changes) return bad("Your subteam is already set. An admin can change it on the Admin page.", 409);
  await audit(env, user.email, "admin", user.email, { event: "subteam_chosen", subteam: picked.code });
  return json({ ok: true, subsystems: [picked.code] });
}

/** A subteam is an active subsystem that is not open to everyone anyway. */
async function pickableSubteam(env, raw) {
  const code = String(raw || "").trim().toUpperCase();
  const sys = (await loadSystems(env))[code];
  if (!sys || sys.open_to_all) {
    return { error: bad("Pick the subteam you are on.", 422, { field: "subteam" }) };
  }
  return { code };
}

/**
 * The subsystem list typed into Admin -> People, cleaned: upper-cased,
 * de-duplicated, and every code checked against the live subsystems. Now that
 * this field decides where a member may number, "SUS" instead of "SU" would
 * lock somebody out of everything rather than just looking wrong.
 */
async function cleanSubsystems(env, raw) {
  const list = Array.isArray(raw) ? raw : String(raw ?? "").split(/[\s,;]+/);
  const codes = [...new Set(list.map((c) => String(c).trim().toUpperCase()).filter(Boolean))];
  const systems = await loadSystems(env);
  const unknown = codes.filter((c) => !systems[c]);
  if (unknown.length) {
    return { error: bad(`Not a subsystem code: ${unknown.join(", ")}. Use the codes from the ` +
                        `Reference page, e.g. SU or AA,FR.`, 422, { field: "subsystems" }) };
  }
  return { value: codes.length ? codes.join(",") : null };
}

/** What has been deleted, for the Admin page. */
async function listDeleted(env, url) {
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "100", 10), 500);
  const { results } = await env.DB
    .prepare("SELECT * FROM deleted_records ORDER BY deleted_at DESC, base DESC LIMIT ?")
    .bind(limit).all();
  return json({ deleted: results });
}

// ---------------------------------------------------------------------------
// Vendor parts
// ---------------------------------------------------------------------------

async function listVendors(env) {
  const { results } = await env.DB.prepare("SELECT * FROM vendors ORDER BY acronym").all();
  return json({ vendors: results });
}

/**
 * Vendor acronyms.
 *
 * These existed as seed data with no way to add one, while addVendorPart's
 * error told people to "add it on the Admin page first" -- a page that had no
 * such control. Anyone who bought from a vendor outside the seeded 45 hit a
 * dead end and needed somebody with SQL access.
 *
 * The acronym is the identity: it is the front of every number registered
 * against it, so it is set once and never edited. The display name is free to
 * change.
 */
const ACRONYM = /^[A-Z0-9]{2,8}$/;

async function addVendor(request, env, user) {
  requireRole(user, "admin", "lead");
  const b = await request.json().catch(() => ({}));
  const acronym = String(b.acronym || "").toUpperCase().trim();
  const name = String(b.name || "").trim();
  if (!ACRONYM.test(acronym)) {
    return bad("An acronym is 2-8 letters or digits, e.g. MMC or IGUS.", 422, { field: "acronym" });
  }
  if (!name) return bad("Give the vendor's full name.", 422, { field: "name" });

  const existing = await env.DB.prepare("SELECT * FROM vendors WHERE acronym = ?").bind(acronym).first();
  if (existing) {
    return bad(`${acronym} is already registered as “${existing.name}”.`, 409, { vendor: existing });
  }
  await env.DB.batch([
    env.DB.prepare("INSERT INTO vendors (acronym, name, notes) VALUES (?, ?, ?)")
      .bind(acronym, name, b.notes ?? null),
    auditStmt(env, user.email, "admin", acronym, { event: "vendor_added", name }),
  ]);
  return json({ vendor: { acronym, name, notes: b.notes ?? null } }, 201);
}

async function updateVendor(request, env, user) {
  requireRole(user, "admin", "lead");
  const b = await request.json().catch(() => ({}));
  const acronym = String(b.acronym || "").toUpperCase().trim();
  const name = String(b.name || "").trim();
  if (!name) return bad("Name is required.", 422, { field: "name" });
  const r = await env.DB.prepare("UPDATE vendors SET name = ?, notes = COALESCE(?, notes) WHERE acronym = ?")
    .bind(name, b.notes ?? null, acronym).run();
  if (!r.meta.changes) return bad(`No vendor ${acronym}.`, 404);
  await audit(env, user.email, "admin", acronym, { event: "vendor_renamed", name });
  return json({ ok: true });
}

async function deleteVendor(request, env, user) {
  requireRole(user, "admin", "lead");
  const b = await request.json().catch(() => ({}));
  const acronym = String(b.acronym || "").toUpperCase().trim();
  if (!confirmed(b)) {
    return bad(`Deleting ${acronym} needs the word ${DELETE_PHRASE} typed to confirm.`, 422,
               { field: "confirm", phrase: DELETE_PHRASE });
  }
  const { c } = await env.DB.prepare("SELECT COUNT(*) AS c FROM vendor_parts WHERE acronym = ?")
    .bind(acronym).first();
  if (c > 0) {
    return bad(`${acronym} is on ${c} registered part${c === 1 ? "" : "s"}. Their numbers start ` +
               `with it, so removing the vendor would leave those numbers unexplainable. ` +
               `Rename it instead.`, 409);
  }
  const r = await env.DB.prepare("DELETE FROM vendors WHERE acronym = ?").bind(acronym).run();
  if (!r.meta.changes) return bad(`No vendor ${acronym}.`, 404);
  await audit(env, user.email, "admin", acronym, { event: "vendor_deleted" });
  return json({ ok: true, note: `${acronym} removed.` });
}

async function listVendorParts(env, url) {
  const q = url.searchParams.get("q");
  const sql = q
    ? "SELECT * FROM vendor_parts WHERE number LIKE ? OR description LIKE ? ORDER BY number LIMIT 500"
    : "SELECT * FROM vendor_parts ORDER BY number LIMIT 500";
  const stmt = q ? env.DB.prepare(sql).bind(`%${q}%`, `%${q}%`) : env.DB.prepare(sql);
  const { results } = await stmt.all();
  return json({ vendor_parts: results });
}

async function addVendorPart(request, env, user) {
  requireOnboarding(user);
  const b = await request.json().catch(() => ({}));
  const acronym = String(b.acronym || "").toUpperCase().trim();
  const vendorPn = String(b.vendor_pn || "").trim();
  const description = String(b.description || "").trim();
  const modified = bit(b.modified);
  if (!acronym || !vendorPn || !description) {
    return bad("Vendor, vendor part number, and description are all required.", 422);
  }
  const vendor = await env.DB.prepare("SELECT * FROM vendors WHERE acronym = ?").bind(acronym).first();
  if (!vendor) {
    return bad(`"${acronym}" is not a known vendor acronym. Add it on the Admin page first ` +
               `so everyone spells it the same way.`, 422, { field: "acronym" });
  }
  // Which car it went on and which subsystem used it are the whole answer to
  // "what rod ends did we run on SR-18?" -- the reason bought parts are
  // registered at all. The car is always the one being built. The subsystem
  // used to arrive from whatever happened to be selected on the Generate tab.
  const car = await activeCar(env);
  const system = await vendorSystem(env, b.system);
  if (system.error) return system.error;
  const number = `${modified ? "SR-" : ""}${acronym}-${vendorPn}`;
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO vendor_parts
        (number, acronym, vendor_pn, modified, description, car, system, used_in,
         qty_per_car, in_cost_report, notes, owner_email)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(number, acronym, vendorPn, modified, description,
              car.code, system.value, b.used_in ?? null,
              parseInt(b.qty_per_car, 10) || null, bit(b.in_cost_report),
              b.notes ?? null, user.email),
      auditStmt(env, user.email, "issue", number, { kind: "vendor_part", description }),
    ]);
  } catch (e) {
    if (isUniqueViolation(e)) {
      const existing = await env.DB.prepare("SELECT * FROM vendor_parts WHERE number = ?").bind(number).first();
      return bad(`${number} is already registered as "${existing?.description}".`, 409, { record: existing });
    }
    throw e;
  }
  const saved = await env.DB.prepare("SELECT * FROM vendor_parts WHERE number = ?").bind(number).first();
  return json({ vendor_part: saved }, 201);
}

/**
 * Edit a vendor part.
 *
 * The number itself is not editable. `MMC-94900A029` IS the identity -- it is
 * McMaster's number, it is what the BOM matches on, and changing it would
 * silently repoint every reference. A wrong vendor or wrong vendor PN is a
 * delete and a re-add, which costs nothing because we never invented the
 * number in the first place.
 */
const VENDOR_EDITABLE = ["description", "qty_per_car", "in_cost_report", "notes",
                         "used_in", "system"];

async function updateVendorPart(request, env, user, number) {
  const vp = await env.DB.prepare("SELECT * FROM vendor_parts WHERE number = ?").bind(number).first();
  if (!vp) return bad(`No vendor part ${number}.`, 404);
  if (!canEditVendorPart(user, vp)) {
    return bad(`${number} was added by ${vp.owner_email || "someone else"}. ` +
               `Only they or an admin can edit it.`, 403);
  }
  const body = await request.json().catch(() => ({}));
  const sets = [], binds = [];
  for (const f of VENDOR_EDITABLE) {
    if (!(f in body)) continue;
    let v = body[f];
    if (f === "in_cost_report") v = bit(v);
    if (f === "qty_per_car") { const n = parseInt(v, 10); v = Number.isFinite(n) && n > 0 ? n : null; }
    if (f === "description" && !String(v).trim()) return bad("Description cannot be empty.", 422);
    if (f === "system") {
      const s = await vendorSystem(env, v);
      if (s.error) return s.error;
      v = s.value;
    }
    if (v === "") v = null;
    sets.push(`${f} = ?`); binds.push(v);
  }
  if (!sets.length) return bad("Nothing to update.", 422);
  await env.DB.batch([
    env.DB.prepare(`UPDATE vendor_parts SET ${sets.join(", ")} WHERE number = ?`).bind(...binds, number),
    auditStmt(env, user.email, "update", number, { kind: "vendor_part", ...body }),
  ]);
  const saved = await env.DB.prepare("SELECT * FROM vendor_parts WHERE number = ?").bind(number).first();
  return json({ vendor_part: saved });
}

/**
 * Vendor parts delete outright, with no tombstone -- and that is not an
 * inconsistency with records. We never issued this number; McMaster did. If the
 * same bolt is registered again next season it must land on the same
 * `MMC-94900A029`, because that is the number printed in their catalogue.
 * Burning it would be actively wrong.
 */
async function deleteVendorPart(request, env, user, number) {
  const vp = await env.DB.prepare("SELECT * FROM vendor_parts WHERE number = ?").bind(number).first();
  if (!vp) return bad(`No vendor part ${number}.`, 404);
  if (!canEditVendorPart(user, vp)) {
    return bad(`${number} was added by ${vp.owner_email || "someone else"}. ` +
               `Only they or an admin can delete it.`, 403);
  }
  const body = await request.json().catch(() => ({}));
  if (!confirmed(body)) {
    return bad(`Deleting ${number} needs the word ${DELETE_PHRASE} typed to confirm.`, 422,
               { field: "confirm", phrase: DELETE_PHRASE });
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM vendor_parts WHERE number = ?").bind(number),
    auditStmt(env, user.email, "delete", number,
              { kind: "vendor_part", description: vp.description }),
  ]);
  return json({ ok: true, note: `${number} removed. It can be registered again at any time.` });
}

/** Optional, but if given it has to be a real, current subsystem. */
async function vendorSystem(env, raw) {
  const code = String(raw ?? "").trim().toUpperCase();
  if (!code) return { value: null };
  if (!(await loadSystems(env))[code]) {
    return { error: bad(`Unknown subsystem "${code}".`, 422, { field: "system" }) };
  }
  return { value: code };
}

const canEditVendorPart = (user, vp) =>
  user.role === "admin" ||
  (vp.owner_email && vp.owner_email === user.email) ||
  canEditSystem(user, vp.system || "");

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

async function createBlock(request, env, user) {
  requireRole(user, "admin", "lead");
  const b = await request.json().catch(() => ({}));
  const car = String(b.car || (await activeCar(env)).code);
  const system = String(b.system || "").toUpperCase();
  const name = String(b.name || "").trim();
  if (!name) return bad("Block name is required.", 422, { field: "name" });
  if (!canEditSystem(user, system)) return bad(`You do not lead ${system}.`, 403);

  const { results } = await env.DB
    .prepare("SELECT block FROM blocks WHERE car = ? AND system = ?").bind(car, system).all();
  const block = b.block && /^\d{2}$/.test(b.block)
    ? b.block
    : nextSlotAfterHighest(results.map((r) => r.block), { from: 1, to: 99, label: "block" });
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO blocks (car, system, block, name, notes) VALUES (?, ?, ?, ?, ?)")
        .bind(car, system, block, name, b.notes ?? null),
      auditStmt(env, user.email, "admin", `${car}-${system}-${block}`, { event: "block_created", name }),
    ]);
  } catch (e) {
    if (isUniqueViolation(e) || /PRIMARY KEY/i.test(String(e.message))) {
      return bad(`Block ${block} already exists for ${system}.`, 409);
    }
    throw e;
  }
  return json({ block: { car, system, block, name } }, 201);
}

async function renameBlock(request, env, user) {
  requireRole(user, "admin", "lead");
  const b = await request.json().catch(() => ({}));
  const { car, system, block, name } = b;
  if (!canEditSystem(user, String(system || "").toUpperCase())) return bad(`You do not lead ${system}.`, 403);
  if (!String(name || "").trim()) return bad("Name is required.", 422);
  const r = await env.DB.prepare("UPDATE blocks SET name = ? WHERE car = ? AND system = ? AND block = ?")
    .bind(name, car, String(system).toUpperCase(), block).run();
  if (!r.meta.changes) return bad("No such block.", 404);
  await audit(env, user.email, "admin", `${car}-${system}-${block}`, { event: "block_renamed", name });
  return json({ ok: true });
}

/**
 * Remove a block from the map.
 *
 * Only while it is empty. A block whose numbers have been issued is part of
 * the format of those numbers -- 18-EV-0103xx reads "block 01" whether or not
 * a row still describes what block 01 was, and dropping that row turns every
 * number in it into a number nobody can explain. Renaming is the fix for a
 * typo; deleting is only for a block created by mistake and never used.
 */
async function deleteBlock(request, env, user) {
  requireRole(user, "admin", "lead");
  const b = await request.json().catch(() => ({}));
  const car = String(b.car || (await activeCar(env)).code);
  const system = String(b.system || "").toUpperCase();
  const block = String(b.block || "");
  if (!canEditSystem(user, system)) return bad(`You do not lead ${system}.`, 403);
  if (!confirmed(b)) {
    return bad(`Deleting block ${block} needs the word ${DELETE_PHRASE} typed to confirm.`, 422,
               { field: "confirm", phrase: DELETE_PHRASE });
  }

  const row = await env.DB.prepare("SELECT * FROM blocks WHERE car = ? AND system = ? AND block = ?")
    .bind(car, system, block).first();
  if (!row) return bad(`No block ${block} in ${system}.`, 404);

  const { c } = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM records WHERE car = ? AND system = ? AND block = ?"
  ).bind(car, system, block).first();
  if (c > 0) {
    return bad(`Block ${block} still holds ${c} number${c === 1 ? "" : "s"}. ` +
               `Delete or move those first, or just rename the block.`, 409);
  }

  await env.DB.batch([
    env.DB.prepare("DELETE FROM blocks WHERE car = ? AND system = ? AND block = ?")
      .bind(car, system, block),
    auditStmt(env, user.email, "admin", `${car}-${system}-${block}`,
              { event: "block_deleted", name: row.name }),
  ]);
  return json({ ok: true, note: `Block ${block} (${row.name}) removed from ${system}.` });
}

async function listMembers(env, user) {
  requireRole(user, "admin", "lead");
  const { results } = await env.DB.prepare("SELECT * FROM members ORDER BY role, email").all();
  return json({ members: results });
}

/**
 * Add people to the roster. Nobody can use the app until they appear here --
 * passing Cloudflare Access is not enough on its own.
 */
async function inviteMembers(request, env, user) {
  requireRole(user, "admin");
  const b = await request.json().catch(() => ({}));
  const raw = Array.isArray(b.emails) ? b.emails.join(",") : String(b.emails || b.email || "");
  const role = ["member", "lead", "admin"].includes(b.role) ? b.role : "member";
  const subs = await cleanSubsystems(env, b.subsystems);
  if (subs.error) return subs.error;
  const subsystems = subs.value;

  const emails = [...new Set(raw.split(/[,\s;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))];
  if (!emails.length) return bad("Give at least one email address.", 422, { field: "emails" });

  const invalid = emails.filter((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  if (invalid.length) return bad(`Not valid email addresses: ${invalid.join(", ")}`, 422, { field: "emails" });

  const added = [], already = [];
  for (const email of emails) {
    const existing = await env.DB.prepare("SELECT status FROM members WHERE email = ?").bind(email).first();
    if (existing) {
      // Re-inviting a removed member restores them rather than erroring.
      if (existing.status === "disabled") {
        await env.DB.prepare("UPDATE members SET status = 'invited', role = ? WHERE email = ?")
          .bind(role, email).run();
        added.push(email);
      } else already.push(email);
      continue;
    }
    await env.DB.prepare(`INSERT INTO members (email, role, subsystems, status, invited_by, invited_at)
                          VALUES (?, ?, ?, 'invited', ?, datetime('now'))`)
      .bind(email, role, subsystems, user.email).run();
    added.push(email);
  }
  if (added.length) await audit(env, user.email, "admin", added.join(","), { event: "invited", role });
  return json({ added, already }, added.length ? 201 : 200);
}

async function setMemberRole(request, env, user) {
  requireRole(user, "admin");
  const b = await request.json().catch(() => ({}));
  const email = String(b.email || "").toLowerCase();
  const role = b.role === undefined ? null : String(b.role);
  const status = b.status === undefined ? null : String(b.status);
  if (role !== null && !["member", "lead", "admin"].includes(role)) {
    return bad("Role must be member, lead, or admin.", 422);
  }
  if (status !== null && !["invited", "active", "disabled"].includes(status)) {
    return bad("Status must be invited, active, or disabled.", 422);
  }
  if (email === user.email && (role && role !== "admin" || status === "disabled")) {
    return bad("You cannot remove your own access -- ask another admin to do it.", 422);
  }
  // Losing the last admin would lock everyone out of role management for good.
  if (email !== user.email && (role && role !== "admin" || status === "disabled")) {
    const { c } = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM members WHERE role = 'admin' AND status = 'active' AND email <> ?"
    ).bind(email).first();
    if (c === 0) return bad("That would leave the team with no active admin. Promote someone else first.", 422);
  }

  const sets = [], binds = [];
  if (role !== null) { sets.push("role = ?"); binds.push(role); }
  if (status !== null) { sets.push("status = ?"); binds.push(status); }
  if (b.subsystems !== undefined) {
    const subs = await cleanSubsystems(env, b.subsystems);
    if (subs.error) return subs.error;
    sets.push("subsystems = ?");
    binds.push(subs.value);
  }
  // Put somebody back through the intro. Otherwise this needs SQL, which is
  // the same complaint that got the vendor list a UI.
  if (b.onboarded === false) sets.push("onboarded_at = NULL");
  if (!sets.length) return bad("Nothing to change.", 422);

  const r = await env.DB.prepare(`UPDATE members SET ${sets.join(", ")} WHERE email = ?`)
    .bind(...binds, email).run();
  if (!r.meta.changes) return bad(`${email} is not on the roster. Add them with Invite first.`, 404);
  // Disabling must take effect now, not whenever their cookie happens to expire.
  if (status === "disabled") await revokeSessions(env, email);
  await audit(env, user.email, "admin", email, { event: "member_updated", role, status, subsystems: b.subsystems });
  return json({ ok: true });
}

async function listAudit(env, url, user) {
  requireRole(user, "admin", "lead");
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "200", 10), 1000);
  const { results } = await env.DB
    .prepare("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?").bind(limit).all();
  return json({ audit: results });
}

// ---------------------------------------------------------------------------
// Backup and housekeeping
//
// Sized to the Workers FREE plan on purpose, because that is what this runs
// on and nobody is going to notice a bill on a student team's card:
//
//   Cron Triggers   5 per account, free.        This uses 1.
//   KV              1,000 writes/day, 1 GB.     This writes 1-2 keys a day.
//   CPU             10 ms per invocation.       D1 and KV I/O do not count
//                                               toward it -- only the
//                                               serialising does, which is
//                                               why legacy_parts is skipped.
//   D1              5 GB, 100k writes/day.      Two DELETEs a day.
//
// Nothing here can grow into a paid plan without the registry first growing
// by three orders of magnitude.
// ---------------------------------------------------------------------------

/**
 * Everything that cannot be rebuilt from the repository.
 *
 * `legacy_parts` is deliberately excluded: all 613 rows are regenerated from
 * the SR-17 spreadsheet by tools/extract_legacy.py into migration 0003, both
 * of which are in git. It is a third of the database and none of it is at
 * risk, so backing it up daily would be spending the CPU budget on a copy of
 * something already backed up by version control.
 */
const BACKUP_TABLES = ["cars", "systems", "blocks", "records", "revisions",
                       "deleted_records", "vendors", "vendor_parts", "members", "audit_log"];

async function snapshot(env) {
  const data = {};
  for (const t of BACKUP_TABLES) {
    const { results } = await env.DB.prepare(`SELECT * FROM ${t}`).all();
    data[t] = results;
  }
  return {
    taken_at: new Date().toISOString(),
    note: "legacy_parts omitted on purpose - regenerate from migrations/0003_seed_legacy.sql",
    tables: data,
  };
}

/** An off-Cloudflare copy, on demand. One click, so it actually happens. */
async function downloadBackup(env, user) {
  requireRole(user, "admin");
  const snap = await snapshot(env);
  const rows = Object.values(snap.tables).reduce((n, t) => n + t.length, 0);
  // Not the json() helper: that pretty-prints, which doubles both the bytes
  // and the CPU spent making them, and nobody reads a backup by eye.
  return harden(new Response(JSON.stringify(snap), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="fsae-parts-backup-${snap.taken_at.slice(0, 10)}.json"`,
      "x-row-count": String(rows),
    },
  }), { cache: "no-store" });
}

/**
 * Run tonight's job now.
 *
 * Exists because "it will work at 09:00 UTC tomorrow" is not something to find
 * out about a backup system the morning after you needed it. An admin can
 * prove the whole path -- D1 read, serialise, KV write, prune -- on demand,
 * and it is the same function the Cron Trigger calls, so a green result here
 * means the scheduled run is green too.
 */
async function runHousekeeping(env, user) {
  requireRole(user, "admin");
  const out = await housekeeping(env);
  return json({
    ok: true,
    ...out,
    note: out.backup
      ? `Snapshot written to ${out.backup}. The nightly run does the same at 09:00 UTC.`
      : "No KV namespace is bound, so nothing was backed up. Sessions and audit were still pruned.",
  });
}

const BACKUP_PREFIX = "backup/";
const BACKUP_KEEP = 8;

/**
 * The daily job.
 *
 * Housekeeping first, because it is cheap and must not be skipped if the
 * snapshot fails. The snapshot is best-effort: a backup that throws should
 * not stop expired sessions being cleaned up next time.
 */
async function housekeeping(env) {
  const out = { pruned_sessions: 0, pruned_audit: 0, backup: null };

  // Expired sessions are unusable by definition -- keeping them only makes
  // the table longer and the "who is signed in" question harder to answer.
  const sess = await env.DB
    .prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run();
  out.pruned_sessions = sess.meta.changes ?? 0;

  // The audit log is NOT a space problem -- a heavy season writes a few
  // thousand rows, and D1 allows five gigabytes. Three years is simply longer
  // than any part number stays interesting, and an unbounded table that
  // nobody has ever decided a policy for is how you end up with a ten-year
  // one you are afraid to touch.
  const aud = await env.DB
    .prepare("DELETE FROM audit_log WHERE at < datetime('now', '-3 years')").run();
  out.pruned_audit = aud.meta.changes ?? 0;

  if (!env.BACKUPS) return out;   // KV not bound (local dev, or not set up yet)

  const snap = await snapshot(env);
  const key = `${BACKUP_PREFIX}${snap.taken_at.slice(0, 10)}`;
  await env.BACKUPS.put(key, JSON.stringify(snap), {
    metadata: { rows: Object.values(snap.tables).reduce((n, t) => n + t.length, 0) },
  });
  out.backup = key;

  // Keep a rolling window. Keys sort lexicographically and the date format is
  // ISO, so "oldest" is just "first".
  const { keys } = await env.BACKUPS.list({ prefix: BACKUP_PREFIX });
  for (const k of keys.slice(0, Math.max(0, keys.length - BACKUP_KEEP))) {
    await env.BACKUPS.delete(k.name);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

const csvCell = (v) => {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * The FSAE Cost Report, as one file.
 *
 * `in_cost_report` and `qty_per_car` have been collected on every part and
 * every vendor part since the first migration, and nothing ever read them --
 * the only export was a dump of `records`. This is what those two fields were
 * for: everything flagged for the submission, ours and bought, in one table,
 * with the columns the cost report actually asks for.
 *
 * Ours and theirs are unioned rather than exported separately because the
 * submission does not care who made the number; it cares what is on the car.
 * The `source` column keeps them tellable apart.
 */
async function costReportCsv(env, url) {
  const car = url.searchParams.get("car") || (await activeCar(env)).code;
  const cols = ["source", "number", "description", "system", "assembly", "qty_per_car",
                "material", "process", "made_by", "released", "status", "notes"];

  const [ours, bought] = await Promise.all([
    env.DB.prepare(`
      SELECT 'made' AS source, number, description, system,
             CASE WHEN assy = '' THEN '' ELSE car || '-' || system || '-' || block || assy END AS assembly,
             qty_per_car, material, process, vendor AS made_by, released, status, notes
      FROM records
      WHERE car = ? AND in_cost_report = 1 AND status <> 'void'
      ORDER BY system, block, assy, part`).bind(car).all(),
    env.DB.prepare(`
      SELECT CASE WHEN modified = 1 THEN 'bought-modified' ELSE 'bought' END AS source,
             number, description, COALESCE(system, '') AS system,
             COALESCE(used_in, '') AS assembly,
             qty_per_car, '' AS material, '' AS process, acronym AS made_by,
             '' AS released, 'active' AS status, notes
      FROM vendor_parts
      WHERE in_cost_report = 1
      ORDER BY number`).all(),
  ]);

  const rows = [...ours.results, ...bought.results];
  const lines = [cols.join(",")];
  for (const r of rows) lines.push(cols.map((c) => csvCell(r[c])).join(","));
  return new Response(lines.join("\n"), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="SR-${car}-cost-report.csv"`,
    },
  });
}

async function exportCsv(env, url) {
  const car = url.searchParams.get("car") || (await activeCar(env)).code;
  const cols = ["number", "base", "kind", "system", "block", "assy", "part", "description",
                "rev_num", "rev_letter", "released", "status", "material", "process", "vendor",
                "qty_per_car", "in_cad", "drawing_done", "in_cost_report", "notes",
                "owner_email", "created_at", "updated_at"];
  const { results } = await env.DB
    .prepare(`SELECT * FROM records WHERE car = ? ORDER BY system, block, assy, part`).bind(car).all();
  const lines = [cols.join(",")];
  for (const r of results) lines.push(cols.map((c) => csvCell(r[c])).join(","));
  return new Response(lines.join("\n"), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="SR-${car}-part-numbers.csv"`,
    },
  });
}
