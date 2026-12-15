# SJSU Formula SAE — Part Number Registry

Generates SR-18 part numbers that are **guaranteed unique**, and keeps the parts
database that replaces the old *SR-17 Part Number Reference Sheet* spreadsheet.

Cloudflare Worker + D1. No build step on the frontend — plain HTML/CSS/JS, so
whoever inherits this in three years can actually edit it.

---

## The guarantee

A part number is issued by a single `INSERT` whose next slot is computed **inside
the statement**:

```sql
INSERT INTO records (...)
SELECT ... , nxt.slot, ...
FROM (SELECT printf('%02d', COALESCE(MAX(slot), 0) + 1) AS slot FROM (
        SELECT CAST(part AS INTEGER) AS slot FROM records         WHERE car=? AND system=? AND block=? AND assy=?
        UNION ALL
        SELECT CAST(part AS INTEGER) AS slot FROM deleted_records WHERE car=? AND system=? AND block=? AND assy=?
      )) AS nxt
```

SQLite serialises that statement, so there is no window between "read the
highest" and "write the next" for a second request to slip into. On top of it,
`records.base` carries a `UNIQUE` index — the database refuses a duplicate even
if the application logic is wrong.

Verified at 40-way concurrency into a single assembly: 40 numbers issued, every
one on the first attempt, zero duplicates.

The `UNION ALL` over `deleted_records` is the other half of the same promise.
Deleting a record removes its row, so without that arm the next `MAX` would come
back one lower and hand the number straight to the next person who pressed
Generate. **A number means one thing forever, including a number whose record no
longer exists.**

**Never replace this with a `SELECT` followed by an `INSERT`. That is a race.
Never drop the `UNION ALL`. That reissues numbers.**

Bulk issue is the same statement with a `VALUES` CTE carrying the descriptions,
so row *N* lands on `MAX + N`:

```sql
WITH items(n, description) AS (VALUES (1,?),(2,?),...)
INSERT INTO records (...) SELECT ... nxt.slot + items.n ... FROM items, nxt
WHERE nxt.slot + (SELECT MAX(n) FROM items) <= 99
```

The capacity check is on the **highest** slot, not each one. Per-row it would
insert the parts that fit and silently drop the rest — a success response with
a short list, which is the worst possible outcome.

All three issue paths use `RETURNING` rather than `meta.changes` /
`meta.last_row_id`. Once the FTS triggers in migration `0008` existed, those
counters started including the index writes made inside the same statement, and
"the row I just inserted" became a guess.

---

## Number format

```
Part              18-EV-010301-1A
                  │  │  │ │ │  └── revision
                  │  │  │ │ └───── part 01, within assembly 03
                  │  │  │ └─────── assembly 03, within block 01
                  │  │  └───────── block 01
                  │  └──────────── subsystem
                  └─────────────── car (SR-18)

Assembly          18-EV-AE0103-1A
Block master      18-EV-AE0100-1A      assembly 00 masters block 01
Subsystem master  18-EV-MAE18-1A       created automatically
Car master        18-00-MASR18-1A      created automatically

Vendor, as bought MMC-94900A029
Vendor, modified  SR-MMC-94900A029
```

Every slot is exactly two digits: 99 blocks per subsystem, 100 assemblies per
block, 100 parts per assembly. SR-17 used one digit for the block, ran out, and
overflowed into `11XXXX` numbers that broke the format. `AE103` → `AE0103`.

**Revisions.** Numbered before release to manufacturing (`1A → 2A → 3A`),
lettered after (`3A → 3B → 3C`). Hit **Release** when a drawing goes to the shop
and the system switches which half moves.

**Masters are not generated.** Every car has exactly one car master and one
master per subsystem that is part of the car, so the registry makes them
itself (`ensureMasters()` in `src/index.js`), the first time anybody loads the
app after a car or subsystem is added. They can be edited, revised and
released like any record, but not voided or deleted. Block and assembly
masters (slot `00`) are still made by hand, with the checkbox on Generate.

---

## Subsystems are subteams

Decided at the September 2026 part-number meeting (migration `0009`). One
subsystem per subteam that makes parts; business and software make none. In
October M Powertrain (`MP`) came off the list again (migration `0010`): its one
block, Drivetrain, is an `EV` block, and its members moved to `EV`, which took
back its original name, EV Powertrain (`0011`).

| Code | Subsystem | Assembly / master prefix | Who can generate |
|---|---|---|---|
| `AA` | Aerodynamics | `AA` / `MAA` | its subteam |
| `FR` | Chassis | `AC` / `MAC` | its subteam |
| `EV` | EV Powertrain — the drivetrain is a block in here | `AE` / `MAE` | its subteam |
| `EE` | Electronics | `AP` / `MAP` | its subteam |
| `SU` | Suspension — brakes, steering, wheels and tires are blocks in here | `AS` / `MAS` | its subteam |
| `RD` | R&D — one subsystem, no split, no master | `AR` / `MAR` | its subteam |
| `JT` | Jigs and Tooling — no master | `AJ` / `MAJ` | everyone |
| `MS` | Miscellaneous — non-standard hardware only, no master | `AH` / `MAH` | everyone |

`BR`, `ST`, `WT` and `MP` are retired (inactive rows, so old references still
explain themselves). Standard hardware — NAS, AN, MS, McMaster — is always a
vendor part and never gets a part number.

**The subteam lock.** `members.subsystems` is the subteam a member is on. A
member generates only there, plus the subsystems marked `open_to_all` (Jigs &
Tooling, Miscellaneous), so somebody on aero cannot accidentally create a
powertrain number. Leads and admins can generate anywhere, which is what makes
"ask a lead" work for the odd number outside your own subteam. It is enforced
by the Worker (`canIssueIn()` in `src/auth.js`), not just hidden in the form.

A new member picks their subteam in the first-run intro. Anyone who finished
the intro before subteams existed is asked once, at the top of Generate. After
that first pick only an admin can change it (Admin → People).

---

## First-time setup

```bash
npm install
npx wrangler login                 # must be the SJSU Cloudflare account
npm run db:create                  # paste the printed id into wrangler.jsonc
npm run db:migrate:remote
npm run deploy
```

### Then set up Google Sign-In

**Why not Cloudflare Access:** Zero Trust Free caps at 50 seats and the team is
200+. Paid Access would run about $7/user/month. Google costs nothing and has no
seat limit.

**You do not need any admin rights on sjsu.edu.** You create the OAuth client
under *your own* Google account. The app then verifies Google's *signed claim*
about everyone else's account. SJSU never has to grant you anything.

1. [console.cloud.google.com](https://console.cloud.google.com/) → new project,
   e.g. `sjsu-fsae-parts`.
2. **APIs & Services → OAuth consent screen** → **External**.
   App name `SJSU FSAE Part Numbers`, your email as support + developer contact.
   Then press **Publish app**.

   > Leaving it in *Testing* caps you at 100 manually-listed users. Publishing
   > lifts that. The only scopes used are `openid`, `email` and `profile`, which
   > Google classifies as non-sensitive — so publishing needs **no verification
   > review** and no security assessment.

3. **Credentials → Create credentials → OAuth client ID → Web application.**
   Authorised redirect URI, exactly:

   ```
   https://parts.sjsufsae.com/auth/callback
   ```

4. Put the **Client ID** in `wrangler.jsonc` (it is public, safe to commit):

   ```jsonc
   "vars": { "GOOGLE_CLIENT_ID": "....apps.googleusercontent.com" }
   ```

5. Store the **Client secret** as a secret — never in the file:

   ```bash
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   ```

6. `npm run deploy`

Until this is done the site shows a setup page with these same steps and the API
refuses everything, so it is never briefly open to the internet.

### How "only SJSU people" is enforced

`sjsu.edu` is a Google Workspace domain — its MX records point at Google. Every
ID token Google issues for a Workspace account carries a signed `hd` (hosted
domain) claim naming that domain. On every sign-in the Worker:

1. verifies the token's signature against Google's published keys,
2. checks `aud` is our client ID and `iss` is Google,
3. checks the `nonce` matches the one we generated (blocks replay),
4. requires `email_verified`, `hd === sjsu.edu`, **and** the address to end in
   `@sjsu.edu`.

A consumer Gmail cannot assert `hd`, and Google will not register a personal
account under a Workspace-managed domain — so this is a hard check, not a guess.
The flow uses PKCE (S256) and a state cookie against CSRF.

Sessions are opaque random tokens; only their SHA-256 is stored, so a database
snapshot hands out no working sessions. They last 14 days.

### Who can sign in

Anyone with an `@sjsu.edu` Google account is enrolled automatically on first
sign-in as a plain `member` — no invite needed, which is what makes 200+ members
workable.

**Remove** on the Admin page blocks someone immediately *and deletes their live
sessions*, so offboarding a graduate takes effect at once rather than whenever
their cookie expires. Their audit trail is kept.

`sellab.ahmadzai@sjsu.edu` is seeded as `admin`, so the first-sign-in bootstrap
cannot be claimed by whoever logs in first.

---

## Local development

```bash
npm run db:migrate:local
npm run dev
```

Google Sign-In needs a public redirect URI, so locally you supply an identity
directly:

```bash
npx wrangler dev --var DEV_EMAIL:you@sjsu.edu --var DEV_NAME:"Your Name"
```

or create a `.dev.vars` file (gitignored, never uploaded by `wrangler deploy`):

```
DEV_EMAIL=you@sjsu.edu
DEV_NAME=Your Name
```

The bypass is refused whenever `GOOGLE_CLIENT_ID` is set — see `src/auth.js`. In
production that variable is always set, so the bypass is dead there even if
`DEV_EMAIL` were added by mistake. (Verified: with a client ID present, a request
with no session gets `You are not signed in.`)

To exercise the real Google flow locally, add `http://localhost:8787/auth/callback`
as a second authorised redirect URI in the Google credentials, and run with
`--var APP_ORIGIN:http://localhost:8787` plus the client ID and secret.

---

## Using it

Beyond the six tabs, two things are worth knowing:

**The command bar** — `Ctrl-K` (`⌘K` on a Mac), or just `/`. It searches all
three registries at once, jumps to any page, and runs the actions that are
otherwise buried on a page you are not looking at (export the CSV, sign out).
Arrow keys move, `Enter` picks, `Esc` closes. Picking a part number copies it.
Recent choices come back the next time you open it.

**Every number is a button.** Click any number in any table and it goes to the
clipboard. Typing `18-SU-010301-1A` into a CAD filename by hand is how two
digits end up swapped.

**Every record has a URL.** `parts.sjsufsae.com/#record/18-SU-010301` opens that
part's drawer. Paste it into Discord instead of telling somebody to search.

### Numbering a whole subsystem

**Generate → Paste a list.** One description per line, straight out of a
spreadsheet column, up to 50 at a time. Blank lines are ignored, the shared
metadata (material, process, made by, qty, cost-report flag) applies to the
whole run, and the numbers come back in the order you pasted them with a
**Copy all** button.

It is a single `INSERT`, not one per line — see *The guarantee*. Either the
whole run is issued or none of it is, and a run that would cross slot 99 is
refused outright rather than issuing the ones that fit.

### Two things the app checks for you

**Similar parts, as you type.** The description field queries the registry on
every keystroke and shows near-matches from this car *and* every historical
number. This is the training's "search before you design" rule enforced instead
of taught — thirteen SR-17 numbers went onto two parts each because nobody
looked first. It is advisory and never blocks: two parts genuinely can have
near-identical names.

**Lineage.** A record can supersede another one in this registry
(drawer → Lineage). Setting it marks the old record `superseded` so nobody
builds to it by mistake, and clearing it puts the old one back to `active`.
`Replaces` is the different, older field: free text for a number from an
earlier car.

### Changing a record

Clicking a row's **description** opens the record drawer, which is the only
place in the app that mutates a record. Owner, subsystem lead, or admin.

| Action | What it is for | Friction |
|---|---|---|
| Edit | description, material, process, vendor, qty, notes | Save button |
| Bump revision | the design changed | reason required |
| Release | the drawing went to the shop; freezes `rev_num` | confirm, one-way |
| Void | cancelled, but the number already escaped onto a drawing or PO | reason required |
| Delete | the record should never have existed | type `DELETE` in full |

**Void keeps the row. Delete removes it. Neither frees the number.** Car and
subsystem masters can be neither — see *Masters are not generated*.

A deleted record leaves a tombstone in `deleted_records` — number, description,
who deleted it, when, why, and the whole row as JSON. Admins and leads see the
list on the Admin page, and the allocator reads it on every issue (see *The
guarantee*). Vendor parts are the one exception: `MMC-94900A029` is McMaster's
number, not ours, so deleting one leaves no tombstone and registering the same
part again gives back the same number.

A `released` record can only be deleted by an admin, because a drawing carrying
that number may already be in the shop.

---

## First-run training

A member who has never finished it gets a seven-step intro the first time the
app loads, and the Worker refuses `POST /api/records` and `POST /api/vendor-parts`
until they have. Reads are never blocked — somebody at a lathe can still look a
number up.

It covers what SR-17 actually got wrong, not what the UI contains: how a number
is built, that numbers are never reused, that you search before you design, that
the description is what makes a part findable, how revisions move, and that
bought parts keep the vendor's number. A member who has no subteam yet also
picks it there (see *Subsystems are subteams*). It ends with three questions,
and the Finish button stays off until all three are right.

The flag is `members.onboarded_at` — a column, not a browser flag, so a new
laptop or an incognito window does not hand somebody a second copy and clearing
site data does not skip it. Migration `0007` back-fills everyone who had already
signed in, so adding this did not lock the live team out of a live tool.

Anyone can replay it from **Reference → Replay the intro**; a replay does not
re-ask the questions.

To put a member through it again:

```bash
npm run db:console:remote "UPDATE members SET onboarded_at = NULL WHERE email = 'them@sjsu.edu'"
```

---

## Search

Backed by SQLite **FTS5** (migration `0008`), external-content tables so the
index stores terms only and `records` stays the single source of truth. Sync is
by trigger, so no endpoint can forget to update the index.

Queries are tokenised and prefixed — `front bellcr` becomes
`front* AND bellcr*` — so word order does not matter and a partial word is
enough. That is the whole reason for it: the old `description LIKE '%q%'` only
matched a *contiguous* substring, so searching "bellcrank plate" for
**Front Bellcrank Pivot Support Plate** returned nothing, and somebody who
searched, got nothing, and designed the part anyway had followed the rule and
still lost.

Part numbers are not words, so `base`/`number` are still matched with `LIKE`
alongside the index. Everything a user types is stripped to `[a-z0-9]` before
it reaches `MATCH`, which is both the tokeniser and the injection guard — FTS5
has its own query language and a bare string dropped into it is a syntax error
at best. A query with no letters or digits at all skips `MATCH` entirely.

**By car.** Numbers are stored as `17-SU-…`, so typing the car the way people
say it — `SR17`, `SR-17`, `sr 17` — used to match nothing. It is now a filter
(`splitCarQuery()` in `src/numbering.js`), alone or with words: `SR17 bellcrank`.
The Search page has a car picker that does the same thing. A car on its own
lists everything numbered on it, so its cap is 1,000 rows rather than the 100 a
word search gets — SR-17 alone has about 470.

---

## Backups and housekeeping

A Cron Trigger (`0 9 * * *`, 2am Pacific) runs `housekeeping()`:

1. deletes expired sessions,
2. trims `audit_log` past three years,
3. writes a JSON snapshot to Workers KV, keeping the last 8.

Admin → **Backups** has two controls:

- **Download a full backup** pulls the same snapshot to your machine. Do that
  occasionally: KV protects against a bad write, not against losing the
  Cloudflare account, and the downloaded file is the only copy that lives
  somewhere Cloudflare does not.
- **Run tonight's job now** executes the identical function the Cron Trigger
  calls and reports what it pruned and where it wrote. Use it after any change
  to the schedule or the bindings — "it will work at 09:00 UTC tomorrow" is not
  something to find out about a backup the morning after you needed it.

`legacy_parts` is deliberately excluded — all 613 rows regenerate from
`migrations/0003_seed_legacy.sql`, which is in git. It is a third of the
database and none of it is at risk.

### Staying inside the free plan

Everything above is sized to the **Workers Free** plan, deliberately, because
that is what a student team can keep paying for:

| Resource | Free limit | This uses |
|---|---|---|
| Cron Triggers | 5 per account | 1 |
| KV writes | 1,000/day | 1–2 |
| KV deletes | 1,000/day | ≤1 |
| KV storage | 1 GB | ~8 × a few hundred KB |
| Worker requests | 100,000/day | nowhere near |
| D1 storage | 5 GB | ~250 KB |
| **CPU per invocation** | **10 ms** | the one to watch |

CPU is the binding constraint, and it is why `legacy_parts` is skipped: D1 and
KV **I/O does not count** toward CPU time, only serialising does. If the
snapshot ever gets slow, drop tables from `BACKUP_TABLES` before reaching for a
paid plan.

---

## Brand

Everything visual comes from **Spartan Racing Style Guide** (revised January
2026): `#ffd537` gold, `#0368ab` blue, `#091e34` navy, `#f2f2f2` ground, Barlow
for body, Barlow Condensed Bold Oblique for titles, the sheared gold/blue rule,
and the topography background.

Two deliberate deviations, both noted in `public/style.css`:

- **Part numbers stay in Fira Code.** The guide names no monospace, and a number
  read off a drawing has to survive `0/O` and `1/l/I`.
- **`#5595cf` never carries text on a light surface** — it measures 3.19:1 on
  white. It is a fill, a border, and text on navy (5.28:1) only.

`public/topo.svg` is the guide's topography, redrawn as a **seamless** 27KB
vector by `tools/make_topo.mjs` (contours of a sum of integer-frequency sine
waves, so it is exactly periodic and tiles without a seam). The guide ships it
as a 4MB raster that cannot tile. Regenerate with `node tools/make_topo.mjs`.

---

## Roles

| Role | Can |
|---|---|
| `member` | Generate numbers **in their own subteam** (plus Jigs & Tooling and Miscellaneous), edit / void / delete **their own** records, register vendor parts |
| `lead` | Generate numbers **in any subsystem**, add, rename and delete blocks, manage vendor acronyms, and edit / void / delete any record **in the subteams they lead** |
| `admin` | Everything, plus manage the roster, set roles and subteams, delete released records, and see the full audit trail |

Statuses: `invited` (added, not yet signed in) → `active` (has signed in) →
`disabled` (left the team; blocked, audit trail kept). The app refuses to
disable or demote the last active admin.

**Subteam** on Admin → People is one column doing two jobs: for a member, the
subteam they can generate in (`SU`); for a lead, the subteams they lead
(`AA,FR`). Codes are checked against the live subsystems, because a typo there
would lock a member out of generating anything.

---

## Rolling over to SR-19

Nothing is hardcoded to `18`. Next year:

```sql
INSERT INTO cars (code, name, is_active) VALUES ('19', 'SR-19', 1);
UPDATE cars SET is_active = 0 WHERE code = '18';
-- copy the block map forward, editing as the car changes:
INSERT INTO blocks (car, system, block, name)
  SELECT '19', system, block, name FROM blocks WHERE car = '18';
```

SR-18 numbers stay in the registry and stay searchable. Because every number
carries its car prefix, cross-year collision is impossible by construction.

SR-19's car master and subsystem masters are created by the first page load
after that runs — there is no extra step.

---

## Layout

```
migrations/
  0001_schema.sql            tables + the UNIQUE/CHECK constraints that ARE the guarantee
  0002_seed_reference.sql    systems, SR-18 block map, 45 vendor acronyms
  0003_seed_legacy.sql       613 historical numbers (SR-17 and earlier), generated
  0004_roster.sql            member status: invited / active / disabled
  0005_sessions.sql          server-side sessions (hashed tokens)
  0006_deletions.sql         deleted_records — the tombstone that keeps a number burned
  0007_onboarding.sql        members.onboarded_at — the first-run training flag
  0008_search.sql            FTS5 indexes + the triggers that keep them honest
  0009_subteams.sql          subsystems = subteams, SR-18 block map, automatic masters,
                             and the wipe of SR-18's demo numbers
  0010_powertrain.sql        MP retired into EV; EV's SR-18 block map
  0011_ev_powertrain.sql     E Powertrain is EV Powertrain again
src/
  numbering.js               format/parse/revision rules — pure, unit-tested
  auth.js                    roster, roles, the subteam lock, and the dev bypass
  google-auth.js             Google OAuth (PKCE), hd-claim check, sessions
  index.js                   API, including the atomic allocator
public/                      the UI (no build step)
tools/backup.mjs             `npm run db:backup` — a restorable .sql of every table
tools/extract_legacy.py      regenerates 0003 from the SR-17 .xlsx
tools/make_topo.mjs          regenerates public/topo.svg (the brand's topography)
tests/numbering.test.js      run with `npm test`
tests/access.test.js         run with `npm test` — who may number where
tests/smoke.mjs              run with `npm run smoke` (see below)
```

## Tests

```bash
npm test        # numbering and access rules, no server needed
npm run smoke   # drives a real Chrome against a running dev server
```

`npm run smoke` needs a dev server up with the sign-in bypass on, in another
terminal:

```bash
npx wrangler dev --port 8788 --var DEV_EMAIL:you@sjsu.edu --var GOOGLE_CLIENT_ID:
```

It clicks, types and presses keys through every view, and fails on any console
error or uncaught exception. Screenshots land in `tests/screens/`. It launches
and cleans up its own Chrome; nothing to install. It brings its own parts (SR-18
starts empty) and deletes them at the end. The member steps briefly make the
dev user a plain member through `wrangler d1 execute --local`, and always put
it back. On a laptop, run it under `caffeinate -i npm run smoke`: a Mac that
sleeps mid-run takes the local dev server down with it.

---

## Operations

```bash
npm run db:backup            # every table, as INSERTs, to backups/fsae-parts-<time>.sql
npm run tail                 # live logs
npm run db:console:remote "SELECT COUNT(*) FROM records"
```

Back up before every migration. The registry is the one thing here that cannot
be regenerated.

`wrangler d1 export` no longer works on this database: D1 refuses to export
anything containing a virtual table, and migration `0008` added the FTS5 search
index. `tools/backup.mjs` reads each real table instead and writes a file that
clears and refills them, then rebuilds the search index. To restore, migrate an
empty database to the version named in the file's header, then

```bash
npx wrangler d1 execute fsae-parts --remote --file backups/<file>.sql
```

`backups/` is gitignored — the files hold member emails and session hashes.
