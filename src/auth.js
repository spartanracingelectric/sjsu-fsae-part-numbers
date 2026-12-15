/**
 * Who is calling, and what may they do.
 *
 * Identity comes from a Google Sign-In session (see google-auth.js). Cloudflare
 * Access was the original design, but Zero Trust Free caps at 50 seats and the
 * team is 200+, so it was replaced with Google OAuth -- no seat limit, no cost,
 * and no admin rights on sjsu.edu required.
 */
import { sessionUser } from "./google-auth.js";

export class AuthError extends Error {
  constructor(message, status = 403) {
    super(message);
    this.status = status;
  }
}

/**
 * Local development bypass.
 *
 * Gated on two configuration facts, not on the request:
 *   1. DEV_EMAIL is set -- it lives only in .dev.vars (gitignored, never
 *      uploaded by `wrangler deploy`) or a `--var` flag.
 *   2. GOOGLE_CLIENT_ID is NOT set -- once real sign-in is configured this
 *      bypass is dead, permanently.
 *
 * An earlier version keyed off the request hostname, which broke as soon as a
 * custom domain route was configured: `wrangler dev` then presents requests as
 * arriving at the production hostname.
 */
function devBypass(request, env) {
  if (!env.DEV_EMAIL) return null;
  if (env.GOOGLE_CLIENT_ID) return null;
  return { email: String(env.DEV_EMAIL).toLowerCase(), name: env.DEV_NAME || "Local Dev" };
}

/**
 * Resolve the caller.
 *
 * Anyone with an address at the team's email domain (sjsu.edu by default) is
 * enrolled automatically on first sign-in, as a plain `member`. The roster is
 * therefore a deny-list plus a place to pre-assign roles, not a gate you have
 * to pass before you can do anything.
 *
 * Cloudflare Access is still the outer gate: it decides who reaches the Worker
 * at all. This is the inner one, and it is what makes "Remove" work -- a
 * disabled member is refused even though their address is still @sjsu.edu.
 */
/**
 * Who the caller is, or null -- with no roster lookup and no throwing.
 *
 * The document gate in src/index.js needs exactly this question answered
 * before it decides whether to hand over the app shell. It must go through the
 * same path as the API (dev bypass included), or `wrangler dev` would serve the
 * sign-in page forever while the API happily accepted the bypass.
 */
export async function resolveIdentity(request, env) {
  return devBypass(request, env) || (await sessionUser(request, env));
}

export async function authenticate(request, env) {
  const identity = await resolveIdentity(request, env);
  if (!identity) throw new AuthError("You are not signed in.", 401);
  const email = String(identity.email || "").toLowerCase();
  if (!email) throw new AuthError("Session carried no email address.", 401);

  const existing = await env.DB
    .prepare("SELECT email, name, role, subsystems, status, onboarded_at FROM members WHERE email = ?")
    .bind(email)
    .first();

  if (existing) {
    if (existing.status === "disabled") {
      throw new AuthError(
        `${email} has been removed from the SJSU FSAE roster. ` +
        `If that is wrong, ask an admin to restore you on the Admin page.`
      );
    }
    await env.DB
      .prepare(`UPDATE members SET last_seen = datetime('now'),
                  name = COALESCE(?, name),
                  status = CASE WHEN status = 'invited' THEN 'active' ELSE status END
                WHERE email = ?`)
      .bind(identity.name, email)
      .run();
    return { ...existing, status: "active", subsystems: parseSubsystems(existing.subsystems) };
  }

  // Not on the roster yet. The @sjsu.edu domain was already proven by Google's
  // signed `hd` claim at sign-in; this is a second, independent check.
  const domain = (env.ALLOWED_EMAIL_DOMAIN || "sjsu.edu").toLowerCase();
  const { c } = await env.DB.prepare("SELECT COUNT(*) AS c FROM members").first();
  const first = c === 0;

  if (!first && !email.endsWith("@" + domain)) {
    throw new AuthError(
      `${email} is not an @${domain} address, so it cannot be enrolled. ` +
      `Sign in with your SJSU account, or ask an admin to add you.`
    );
  }

  // First person in becomes admin so the app can be configured at all.
  const role = first ? "admin" : "member";
  await env.DB
    .prepare(`INSERT INTO members (email, name, role, status, last_seen)
              VALUES (?, ?, ?, 'active', datetime('now'))`)
    .bind(email, identity.name, role)
    .run();
  await audit(env, email, "admin", email,
    { event: "auto_enrolled", role, bootstrap: first });

  return { email, name: identity.name, role, status: "active", subsystems: [], onboarded_at: null };
}

// Folded to unique codes: migration 0009 turned "SU,BR" into "SU,SU".
export const parseSubsystems = (s) =>
  [...new Set((s || "").split(",").map((x) => x.trim().toUpperCase()).filter(Boolean))];

/**
 * Refuse the actions the training exists to teach.
 *
 * Reads stay open -- somebody standing at a lathe needs to look a number up
 * whether or not they have clicked through a tutorial. It is *minting* that
 * waits, because an un-taught first number is the one that lands in the wrong
 * block with a description nobody can search for, and numbers are forever.
 *
 * The browser puts the training in front of them; this is what makes it more
 * than a dismissible overlay.
 */
export function requireOnboarding(user) {
  if (user.onboarded_at) return;
  throw new AuthError(
    "Finish the two-minute intro before issuing your first number \u2014 it covers how a " +
    "number is built and the two rules that cannot be undone. Reload the page to start it.",
    403
  );
}

export function requireRole(user, ...roles) {
  if (!roles.includes(user.role)) {
    throw new AuthError(
      `This action needs ${roles.join(" or ")} access. You are signed in as ` +
      `${user.email} (${user.role}). Ask an admin on the Admin page.`
    );
  }
}

/**
 * Where a person may mint numbers.
 *
 * `members.subsystems` is the subteam a member is on (and, for a lead, the
 * subteams they lead). A member numbers only there -- so somebody on aero
 * cannot accidentally create a powertrain number -- plus the subsystems every
 * subteam shares (`open_to_all`: Jigs & Tooling, Miscellaneous).
 *
 * Leads and admins can issue anywhere. That is what makes "ask a lead" work
 * when somebody genuinely needs a number outside their own subteam. Editing
 * someone else's record is still canEditSystem() below, which is narrower.
 */
export function canIssueIn(user, sys) {
  if (!sys) return false;
  if (user.role === "admin" || user.role === "lead") return true;
  if (sys.open_to_all) return true;
  return (user.subsystems || []).includes(sys.code);
}

export function requireIssueAccess(user, sys, systems) {
  if (canIssueIn(user, sys)) return;
  const mine = (user.subsystems || []).map((c) => systems[c]?.name || c);
  throw new AuthError(mine.length
    ? `You are on ${mine.join(" and ")}, so ${sys.name} numbers are not yours to generate. ` +
      `Ask a lead to issue it for you — leads can generate in any subsystem.`
    : `Pick your subteam first — it is at the top of the Generate page. ` +
      `Until then you can only generate in ${sharedNames(systems)}.`);
}

const sharedNames = (systems) =>
  Object.values(systems).filter((s) => s.open_to_all).map((s) => s.name).join(" and ") ||
  "the shared subsystems";

/** A lead may act on their own subsystems; an admin on all. */
export function canEditSystem(user, system) {
  if (user.role === "admin") return true;
  if (user.role === "lead") return user.subsystems.includes(String(system).toUpperCase());
  return false;
}

export async function audit(env, actor, action, target, detail) {
  await env.DB
    .prepare("INSERT INTO audit_log (actor, action, target, detail) VALUES (?, ?, ?, ?)")
    .bind(actor, action, target ?? null, detail ? JSON.stringify(detail) : null)
    .run();
}

/** Same, but as a prepared statement so it can join an atomic batch. */
export function auditStmt(env, actor, action, target, detail) {
  return env.DB
    .prepare("INSERT INTO audit_log (actor, action, target, detail) VALUES (?, ?, ?, ?)")
    .bind(actor, action, target ?? null, detail ? JSON.stringify(detail) : null);
}
