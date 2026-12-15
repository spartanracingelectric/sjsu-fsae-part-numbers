/**
 * Server-rendered pages and the HTTP hardening that wraps every response.
 *
 * WHY THIS FILE EXISTS: the application shell used to be a static asset served
 * from the edge to anybody who asked. The API was always sealed -- every
 * /api/* route 401s without a session -- but the browser still painted the
 * whole working UI (nav, the generate form, the Admin tab) and only wiped it
 * once `fetch('/api/bootstrap')` came back 401. On a slow connection that left
 * a multi-second window in which a signed-out visitor could click tabs and type
 * into fields of an app they had no access to.
 *
 * No data ever leaked, but "looks unlocked" is its own kind of broken. The
 * document is now gated in the Worker: a browser without a valid session is
 * sent this sign-in page and never receives the app shell at all.
 */

const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/**
 * Sent on every response.
 *
 * The CSP is deliberately tight enough that `script-src` needs no 'unsafe-inline':
 * there is not one inline <script> or on* attribute in this project, and there
 * are no inline style attributes either, so an injected string cannot execute.
 * Google Fonts is the only third party, and it may serve stylesheets and font
 * files -- nothing else.
 */
const CSP = [
  "default-src 'self'",
  // static.cloudflareinsights.com is Cloudflare Web Analytics. Cloudflare
  // injects that beacon into every HTML response itself, from the account
  // dashboard -- so without this exact host the CSP blocks it and logs a
  // violation on every single page load. Two named hosts, no wildcard; if you
  // switch Web Analytics off in the dashboard, delete both and the policy gets
  // tighter for free.
  "script-src 'self' https://static.cloudflareinsights.com",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self' https://cloudflareinsights.com",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join("; ");

const SECURITY_HEADERS = {
  "content-security-policy": CSP,
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "geolocation=(), camera=(), microphone=(), payment=(), usb=(), interest-cohort=()",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
};

/** Copy a response so headers can be set, then harden it. */
export function harden(response, { cache } = {}) {
  const out = new Response(response.body, response);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  if (cache) out.headers.set("cache-control", cache);
  // Only meaningful over TLS, and harmless in local http dev.
  out.headers.set("strict-transport-security", "max-age=31536000; includeSubDomains");
  return out;
}

export function htmlPage(body, status = 200, cache = "no-store") {
  return harden(new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  }), { cache });
}

/** Shared <head> so every server-rendered page matches the app. */
const head = (title) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="color-scheme" content="light">
<meta name="robots" content="noindex, nofollow">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow:ital,wght@0,400;0,500;0,600;0,700;1,600&family=Barlow+Condensed:ital,wght@0,600;0,700;1,600;1,700&family=Fira+Code:wght@400;500;600&display=swap">
<link rel="stylesheet" href="/style.css">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
</head>
<body>`;

/* The Spartan Racing monogram, in the brand's own typeface, on the brand's
   sheared tile. The real helmet lockup is not redrawn here -- see the note in
   public/style.css. */
const MARK = `<span>SR</span>`;

const GOOGLE_G = `<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.7-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.1-4.1 5.6l6.2 5.2C37 40.2 44 35 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg>`;

/**
 * The sign-in page. This is what an unauthenticated browser gets for any
 * document request -- it never receives the application shell.
 */
export function signInPage({ domain = "sjsu.edu", next = "/", error = null, detail = null } = {}) {
  const safeNext = String(next || "/").startsWith("/") ? next : "/";
  const href = `/auth/login?next=${encodeURIComponent(safeNext)}`;
  return `${head("Sign in — SJSU FSAE Part Numbers")}
<main class="gate">
  <div class="gate-card">
    <div class="gate-mark" aria-hidden="true">${MARK}</div>
    <h1>Spartan Racing<br>Part&nbsp;Numbers</h1>
    <span class="srbar" aria-hidden="true"></span>
    <p class="gate-sub">The part number registry for SR-18. Sign in with your
      <span class="mono">@${esc(domain)}</span> Google account to continue.</p>

    ${error ? `<div class="msg msg-error" role="alert"><div><b>${esc(error)}</b>${
      detail ? `<br>${esc(detail)}` : ""}</div></div>` : ""}

    <a class="btn btn-lg gate-btn" href="${esc(href)}">${GOOGLE_G} Sign in with Google</a>

    <p class="gate-fine">Access is checked against Google's signed response for
      your account, not the address you type. Nothing in the registry loads
      until you are signed in.</p>
  </div>
  <p class="gate-foot">San José State University &middot; Formula SAE</p>
</main>
</body></html>`;
}

/** Shown when a sign-in attempt was rejected. Same shell, with the reason. */
export function signInFailedPage({ domain = "sjsu.edu", why, detail } = {}) {
  return signInPage({ domain, error: why, detail });
}

/** Shown before Google credentials are configured. */
export function setupPage() {
  return `${head("Setup — SJSU FSAE Part Numbers")}
<main class="gate wide">
  <div class="gate-card left">
    <div class="gate-mark" aria-hidden="true">${MARK}</div>
    <h1>One setup step left</h1>
    <span class="srbar" aria-hidden="true"></span>
    <p class="gate-sub">The registry is deployed and the database is seeded. It refuses every
      request until sign-in is switched on, so it is never briefly open to the internet.</p>

    <h2>Create the Google Sign-In credentials</h2>
    <p>You do <b>not</b> need any admin rights on sjsu.edu. You create this under your own
      Google account; the app verifies Google's signed claim about everyone else's.</p>
    <ol class="steps">
      <li>Go to <a href="https://console.cloud.google.com/" target="_blank" rel="noopener noreferrer">console.cloud.google.com</a>
        and create a project, e.g. <span class="mono">sjsu-fsae-parts</span>.</li>
      <li><b>APIs &amp; Services → OAuth consent screen</b>: choose <b>External</b>, then press
        <b>Publish app</b> so it is not stuck in Testing (which caps at 100 users). The only
        scopes used are <span class="mono">openid email profile</span> — non-sensitive, so
        Google requires no verification review.</li>
      <li><b>Credentials → Create credentials → OAuth client ID → Web application</b>.
        Authorised redirect URI, exactly this:
        <pre class="fmt">https://parts.sjsufsae.com/auth/callback</pre></li>
      <li>Put the <b>Client ID</b> in <span class="mono">wrangler.jsonc</span> under
        <span class="mono">vars.GOOGLE_CLIENT_ID</span>.</li>
      <li>Store the <b>Client secret</b> — never in the file:
        <pre class="fmt">npx wrangler secret put GOOGLE_CLIENT_SECRET</pre></li>
      <li>Deploy: <pre class="fmt">npm run deploy</pre></li>
    </ol>
    <p>Then reload. The first person to sign in becomes admin — make sure that is you.</p>
  </div>
</main>
</body></html>`;
}
