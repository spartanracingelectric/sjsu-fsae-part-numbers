/**
 * Google Sign-In (OAuth 2.0 authorization code + PKCE).
 *
 * WHY NOT CLOUDFLARE ACCESS: Zero Trust Free caps at 50 seats and the team is
 * 200+. This has no seat limit and costs nothing.
 *
 * WHY THIS PROVES SOMEONE IS SJSU WITHOUT ANY SJSU COOPERATION:
 * sjsu.edu is a Google Workspace domain (its MX records point at Google). Every
 * ID token Google issues for a Workspace account carries an `hd` (hosted
 * domain) claim naming that domain, signed by Google. We verify the signature
 * against Google's public keys and require `hd === sjsu.edu`.
 *
 * Nobody can forge it: a consumer Gmail account cannot claim `hd`, and Google
 * will not let anyone register a personal account under a Workspace-managed
 * domain. So we get a hard guarantee without needing admin rights on sjsu.edu,
 * an LDAP bind, or a SAML integration.
 */
import { jwtVerify, createRemoteJWKSet } from "jose";
import { harden, signInFailedPage } from "./pages.js";

const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

const SESSION_COOKIE = "fsae_sess";
const FLOW_COOKIE = "fsae_oauth";
const SESSION_DAYS = 14;

let JWKS = null;
const jwks = () => (JWKS ??= createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs")));

// ---------------------------------------------------------------- primitives

const b64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const randomToken = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));

async function sha256b64url(text) {
  return b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

function parseCookies(request) {
  const out = {};
  for (const part of (request.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookie(name, value, { maxAge, secure, httpOnly = true } = {}) {
  const bits = [`${name}=${encodeURIComponent(value)}`, "Path=/", "SameSite=Lax"];
  if (httpOnly) bits.push("HttpOnly");
  if (secure) bits.push("Secure");
  bits.push(`Max-Age=${maxAge ?? 0}`);
  return bits.join("; ");
}

/**
 * The public origin of this deployment. APP_ORIGIN wins when set, because
 * `wrangler dev` reports the production hostname once a custom-domain route is
 * configured, which would otherwise produce a redirect_uri Google rejects.
 */
function appOrigin(request, env) {
  if (env.APP_ORIGIN) return String(env.APP_ORIGIN).replace(/\/+$/, "");
  return new URL(request.url).origin;
}

const isSecure = (origin) => origin.startsWith("https://");

// ------------------------------------------------------------------- the flow

export function isConfigured(env) {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

/** Step 1: bounce the browser to Google. */
export async function startLogin(request, env) {
  const origin = appOrigin(request, env);
  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken(48);
  const challenge = await sha256b64url(verifier);

  const url = new URL(request.url);
  const next = url.searchParams.get("next") || "/";

  const auth = new URL(AUTH_URL);
  auth.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
  auth.searchParams.set("redirect_uri", `${origin}/auth/callback`);
  auth.searchParams.set("response_type", "code");
  auth.searchParams.set("scope", "openid email profile");
  auth.searchParams.set("state", state);
  auth.searchParams.set("nonce", nonce);
  auth.searchParams.set("code_challenge", challenge);
  auth.searchParams.set("code_challenge_method", "S256");
  // A hint only -- it pre-filters the account chooser. The real check is the
  // signed `hd` claim, verified in finishLogin.
  auth.searchParams.set("hd", env.ALLOWED_EMAIL_DOMAIN || "sjsu.edu");
  auth.searchParams.set("prompt", "select_account");

  const flow = JSON.stringify({ state, nonce, verifier, next: next.startsWith("/") ? next : "/" });
  return harden(new Response(null, {
    status: 302,
    headers: {
      location: auth.toString(),
      "set-cookie": cookie(FLOW_COOKIE, flow, { maxAge: 600, secure: isSecure(origin) }),
    },
  }), { cache: "no-store" });
}

/** Step 2: Google sends the browser back here with a code. */
export async function finishLogin(request, env) {
  const origin = appOrigin(request, env);
  const secure = isSecure(origin);
  const url = new URL(request.url);
  const domainHint = (env.ALLOWED_EMAIL_DOMAIN || "sjsu.edu").toLowerCase();
  const fail = (why, detail) => {
    const res = new Response(signInFailedPage({ domain: domainHint, why, detail }), {
      status: 403,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
    // Burn the half-finished flow cookie so a retry starts clean.
    res.headers.append("set-cookie", cookie(FLOW_COOKIE, "", { maxAge: 0, secure }));
    return harden(res, { cache: "no-store" });
  };

  const err = url.searchParams.get("error");
  if (err) return fail("Google declined the sign-in.", err);

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return fail("Malformed response from Google.", "missing code or state");

  let flow;
  try { flow = JSON.parse(parseCookies(request)[FLOW_COOKIE] || "{}"); }
  catch { return fail("Could not read the sign-in cookie.", "unparseable flow cookie"); }

  if (!flow.state || flow.state !== state) {
    return fail(
      "Sign-in expired or was tampered with.",
      "The state value did not match. Start again from the beginning; do not " +
      "reuse an old link."
    );
  }

  // Exchange the code. The client secret means only this server can do it.
  const body = new URLSearchParams({
    code,
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    redirect_uri: `${origin}/auth/callback`,
    grant_type: "authorization_code",
    code_verifier: flow.verifier,
  });
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) {
    return fail("Google rejected the token exchange.", (await res.text()).slice(0, 300));
  }
  const tokens = await res.json();
  if (!tokens.id_token) return fail("Google returned no ID token.", JSON.stringify(tokens).slice(0, 200));

  // Verify Google's signature -- this is the step that makes the claims trustworthy.
  let claims;
  try {
    const { payload } = await jwtVerify(tokens.id_token, jwks(), {
      audience: env.GOOGLE_CLIENT_ID,
    });
    if (!GOOGLE_ISSUERS.includes(payload.iss)) throw new Error(`unexpected issuer ${payload.iss}`);
    claims = payload;
  } catch (e) {
    return fail("Could not verify the identity Google sent.", e.message);
  }

  if (flow.nonce && claims.nonce !== flow.nonce) {
    return fail("Sign-in could not be verified.", "nonce mismatch (possible replay)");
  }

  const domain = (env.ALLOWED_EMAIL_DOMAIN || "sjsu.edu").toLowerCase();
  const email = String(claims.email || "").toLowerCase();

  if (!claims.email_verified) {
    return fail("That Google account has no verified email address.", email);
  }
  // Both checks: `hd` is the strong one (Google asserting the account belongs to
  // the Workspace domain); the suffix check catches any oddity where hd is absent.
  if (String(claims.hd || "").toLowerCase() !== domain || !email.endsWith("@" + domain)) {
    return fail(
      `You need to sign in with your @${domain} account.`,
      email
        ? `You signed in as ${email}, which is not an @${domain} Google Workspace account. ` +
          `Use your SJSU account, then try again.`
        : "No email address was returned."
    );
  }

  // Roster check: a disabled member is refused even though they are still SJSU.
  const member = await env.DB
    .prepare("SELECT status FROM members WHERE email = ?").bind(email).first();
  if (member?.status === "disabled") {
    return fail(
      "Your access to the part number registry has been removed.",
      `${email} is on the roster as disabled. Ask an admin to restore you.`
    );
  }

  const token = randomToken();
  const hash = await sha256b64url(token);
  await env.DB.prepare(`
    INSERT INTO sessions (token_hash, email, name, picture, expires_at, user_agent)
    VALUES (?, ?, ?, ?, datetime('now', ?), ?)
  `).bind(hash, email, claims.name ?? null, claims.picture ?? null,
          `+${SESSION_DAYS} days`, (request.headers.get("user-agent") || "").slice(0, 200)).run();

  // Opportunistic cleanup; cheap and keeps the table from growing forever.
  await env.DB.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run();

  const headers = new Headers({ location: flow.next || "/" });
  headers.append("set-cookie", cookie(SESSION_COOKIE, token, { maxAge: SESSION_DAYS * 86400, secure }));
  headers.append("set-cookie", cookie(FLOW_COOKIE, "", { maxAge: 0, secure }));
  return harden(new Response(null, { status: 302, headers }), { cache: "no-store" });
}

/** Resolve the current session, or null. */
export async function sessionUser(request, env) {
  const token = parseCookies(request)[SESSION_COOKIE];
  if (!token) return null;
  const row = await env.DB.prepare(`
    SELECT email, name, picture FROM sessions
    WHERE token_hash = ? AND expires_at > datetime('now')
  `).bind(await sha256b64url(token)).first();
  return row ? { email: row.email, name: row.name, picture: row.picture } : null;
}

export async function logout(request, env) {
  const origin = appOrigin(request, env);
  const token = parseCookies(request)[SESSION_COOKIE];
  if (token) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?")
      .bind(await sha256b64url(token)).run();
  }
  return harden(new Response(null, {
    status: 302,
    headers: {
      location: "/",
      "set-cookie": cookie(SESSION_COOKIE, "", { maxAge: 0, secure: isSecure(origin) }),
    },
  }), { cache: "no-store" });
}

/** Kill every live session for one address -- used when a member is removed. */
export async function revokeSessions(env, email) {
  await env.DB.prepare("DELETE FROM sessions WHERE email = ?").bind(String(email).toLowerCase()).run();
}
