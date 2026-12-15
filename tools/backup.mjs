#!/usr/bin/env node
/**
 * Back up the registry to a restorable .sql file.
 *
 * `wrangler d1 export` stopped working the day migration 0008 added the FTS5
 * search tables: D1 refuses to export any database that contains a virtual
 * table. So this reads every real table row by row and writes the INSERTs
 * itself. The search index is not backed up because it does not need to be --
 * `INSERT INTO records_fts(records_fts) VALUES ('rebuild')` regenerates it from
 * `records`, and the restore file ends by doing exactly that.
 *
 *   node tools/backup.mjs                     -> backups/fsae-parts-<timestamp>.sql
 *   node tools/backup.mjs path/to/file.sql
 *   node tools/backup.mjs --local             (the wrangler dev database)
 *
 * Restoring: create an empty database, run the migrations up to the version
 * named in the file's header, then
 *   npx wrangler d1 execute fsae-parts --remote --file <this file>
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const args = process.argv.slice(2);
const where = args.includes("--local") ? "--local" : "--remote";
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = args.find((a) => !a.startsWith("--")) || `backups/fsae-parts-${stamp}.sql`;

// Parents before children, so a restore satisfies every foreign key in order.
const ORDER = ["cars", "systems", "blocks", "members", "sessions", "vendors",
               "records", "revisions", "deleted_records", "vendor_parts",
               "legacy_parts", "audit_log"];

function query(sql) {
  const raw = execFileSync("npx", ["wrangler", "d1", "execute", "fsae-parts", where, "--json", "--command", sql],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] });
  return JSON.parse(raw);
}

const literal = (v) =>
  v === null || v === undefined ? "NULL"
  : typeof v === "number" ? String(v)
  : `'${String(v).replace(/'/g, "''")}'`;

// Every ordinary table, minus SQLite's and D1's own bookkeeping and the FTS
// index (the virtual tables and the shadow tables behind them).
const [{ results: tables }] = query(
  `SELECT name FROM sqlite_master
   WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL TABLE%'
     AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'
     AND name NOT LIKE '%\\_fts\\_%' ESCAPE '\\' AND name <> 'd1_migrations'`);
const names = tables.map((t) => t.name)
  .sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));

const [{ results: migrations }] = query("SELECT name FROM d1_migrations ORDER BY id");
const sets = query(names.map((t) => `SELECT * FROM "${t}"`).join("; "));

const lines = [
  `-- fsae-parts backup, ${new Date().toISOString()} (${where.slice(2)})`,
  `-- Schema version: ${migrations.at(-1)?.name ?? "unknown"} (${migrations.length} migrations applied).`,
  `-- Restore into a database migrated to exactly that version.`,
  `PRAGMA defer_foreign_keys = TRUE;`,
  "",
  // The seed migrations put rows into several of these tables, so a restore
  // onto a freshly migrated database would collide with them. Clearing first
  // makes the file mean "this exact state", wherever it is run. Children
  // before parents.
  ...[...names].reverse().map((t) => `DELETE FROM "${t}";`),
];
let total = 0;
names.forEach((t, i) => {
  const rows = sets[i].results;
  total += rows.length;
  lines.push("", `-- ${t}: ${rows.length} row${rows.length === 1 ? "" : "s"}`);
  for (const r of rows) {
    const cols = Object.keys(r);
    lines.push(`INSERT INTO "${t}" (${cols.map((c) => `"${c}"`).join(", ")}) VALUES (${cols.map((c) => literal(r[c])).join(", ")});`);
  }
});
lines.push("", "-- The search index is derived from the tables above; rebuild it.",
  "INSERT INTO records_fts(records_fts) VALUES ('rebuild');",
  "INSERT INTO legacy_fts(legacy_fts)   VALUES ('rebuild');",
  "INSERT INTO vendor_fts(vendor_fts)   VALUES ('rebuild');", "");

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, lines.join("\n"));
console.log(`Wrote ${out}: ${total} rows from ${names.length} tables (${names.join(", ")}).`);
