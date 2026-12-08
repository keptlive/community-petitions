"use strict";
// Community Petitions: digital petitions for a town or neighborhood website.
//
// A petition is deliberately not a poll or a discussion. A discussion maps
// opinion and its voting is private; a petition is an attributed public ask:
// you put your name to a fixed statement. They are different objects with
// opposite privacy properties, so petitions get their own store, their own
// routes and their own page.
//
// Shape of the thing:
//   * anyone with a confirmed account (from the host) can start a petition
//   * anyone can sign online: name, street address, a drawn signature, and
//     an optional email for a receipt
//   * a petition prints to a paper signature sheet, so the same petition can
//     be carried door to door and to the farmers market
//   * collectors upload photos of their filled sheets to a shared tally
//   * uploaded sheets are PRIVATE by default (a sheet is a page of neighbors'
//     home addresses); an organizer can publish a copy only after painting
//     redaction boxes over the names and addresses in the browser
//
// Signature records hold real names, street addresses and email addresses, so
// they live in their own 0600 file in their own folder, never next to anything
// that is public or shared.
//
// The host application supplies accounts and notifications; see
// docs/integration.md. Community Notify satisfies the whole interface.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { render, escHtml } = require("./template");
const { cleanText, makePageShell, makeEmailShell, emailButton, emailQuote, brandHtml } = require("./render");

let qrcode = null;
try { qrcode = require("qrcode-generator"); } catch { /* QR codes are optional */ }

const WEB = path.join(__dirname, "..", "web");

// Defaults for the site settings (docs/configuration.md).
const DEFAULT_SITE = {
  name: "Community Petitions",
  brand: null,
  place: "",
  authority: "the town",
  wordmark: null,
  nav: [],
  footerLinks: [{ label: "Privacy", href: "/privacy" }, { label: "Terms", href: "/tos" }],
  homeUrl: "",
  homeLabel: "",
  signin: { url: "", label: "Sign in" },
  storageKey: "petitions-account",
  // Prefix of the page's own small preferences in localStorage (text size,
  // a collector's typed name).
  storagePrefix: "petitions",
  meUrl: "",
  forum: false,
  examples: {
    title: "Keep the Main Street sidewalk plowed in winter",
    target: "the Town Board",
    body: "We ask the Town to add Main Street between the station and the library to the priority snow-clearing route, so the walk to the train is passable before the first train on snow days.",
    update: "Delivered to the Town Clerk on 14 September; it is on the 6 October agenda.",
  },
  legal: {
    list: "<b>These are community petitions, not official filings.</b> Nothing here is an election, ballot or referendum petition, or any other document a law sets the form of: those have their own forms and witness rules, and usually do not accept electronic signatures. A petition here is neighbors telling someone, on the record, what they want. If you are preparing a statutory petition, use the official form and ask the clerk.",
    page: "<b>This is a community petition, not an official filing.</b> It is not an election, ballot or referendum petition, or any other document a law sets the form of, and it does not carry their legal effect. It is a record of who asked for what.",
    paper: "this is a community petition, not an official form. It is not an election, ballot or referendum petition, or any other filing a law sets the form of, and it does not carry their legal effect.",
  },
};

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === "object" && !Array.isArray(v) && base[k] && typeof base[k] === "object" && !Array.isArray(base[k])
      ? merge(base[k], v) : v;
  }
  return out;
}

function cookieValue(req, name) {
  const m = String(req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${name.replace(/[^A-Za-z0-9_-]/g, "")}=([A-Za-z0-9_-]+)`));
  return m ? m[1] : null;
}

// readBody's mark on a body over its size cap.
const TOO_LARGE = Symbol("too large");
// The redaction publish route: an 8 MB PNG is about 11 MB as base64 in JSON.
const PUBLISH_BODY_CAP = 12 * 1024 * 1024;

function bearerToken(req) {
  const m = String(req.headers.authorization || "").match(/^Bearer\s+([A-Za-z0-9_.~+/=-]{8,200})$/);
  return m ? m[1] : null;
}

// A secret kept in a 0600 file in the data folder, made on first start.
function fileSecret(file, bytes) {
  try {
    const s = fs.readFileSync(file, "utf8").trim();
    if (s) return s;
  } catch {}
  const s = crypto.randomBytes(bytes).toString("hex");
  fs.writeFileSync(file, s, { mode: 0o600 });
  return s;
}

function createPetitions(options = {}) {
  if (!options.dir) throw new Error("community-petitions: options.dir (a private data folder) is required");
  if (!options.baseUrl) throw new Error("community-petitions: options.baseUrl (the public origin) is required");
  const site = merge(DEFAULT_SITE, options.site);
  const PUBLIC_URL = String(options.baseUrl).replace(/\/+$/, "");
  const DATA_DIR = path.resolve(options.dir);
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  // Where the module writes its few lines (petitions created, failures).
  const log = { log: console.log, warn: console.warn, error: console.error, ...(options.log || {}) };

  // How a host's settings are read: setting('petitions'), and one kind of
  // automatic update, updateOn('notifyOrganizers'). All on by default.
  const setting = (name) => {
    const v = options.setting ? options.setting(name) : undefined;
    return v === undefined ? true : !!v;
  };
  const updateOn = options.updateOn || ((kind) => setting("notify") && setting(kind));

  const ipSalt = options.hashIp ? null : fileSecret(path.join(DATA_DIR, "ip-salt"), 32);
  const linkSecret = options.linkSecret || fileSecret(path.join(DATA_DIR, "link-secret"), 32);

  // The account's confirmed email, for an account from Community Notify
  // ({ email, emailVerified }) or Community Forum (the same two fields).
  const hostEmail = options.acctEmail || ((a) => (a.emailVerified && a.email ? a.email : null));
  const acctEmail = (a) => (a ? hostEmail(a) || null : null);

  // /public/petition-admin/*: on unless the host has its own admin page.
  const ADMIN_ROUTES = options.adminRoutes !== false;

  // Who removed a signature, for the private record: the account's confirmed
  // email, or a short hash of the account. Never the account id itself,
  // which is a sign-in credential.
  const actorRef = (token) => {
    const a = typeof token === "string" && token ? options.getAccount?.(token) : null;
    return acctEmail(a) || "account:" + crypto.createHash("sha256").update(String(token || "")).digest("hex").slice(0, 12);
  };

  const ctx = {
    PUBLIC_URL,
    BRAND_NAME: site.name,
    PLACE: site.place,
    examples: site.examples,
    legal: site.legal,
    accountCookie: options.accountCookie || null,
    escHtml,
    cleanText,
    emailButton: options.emailButton || emailButton,
    emailQuote: options.emailQuote || emailQuote,
    emailShell: options.emailShell || makeEmailShell(site, PUBLIC_URL),
    pageShell: options.pageShell || makePageShell(site, PUBLIC_URL),
    setting,
    updateOn,
    getAccount: (token) => (typeof token === "string" && token ? options.getAccount?.(token) || null : null),
    isAdmin: (token) => !!(typeof token === "string" && token && options.isAdmin?.(token)),
    acctEmail,
    // Who may organize: an account the host can reach (a confirmed email by default).
    reachable: (token, acct) => (options.isReachable ? !!options.isReachable(token, acct) : !!acctEmail(acct)),
    // Behind a proxy, the last X-Forwarded-For entry: the one the proxy
    // itself added (earlier ones are whatever the visitor sent).
    clientIp: options.clientIp || ((req) => {
      const xff = options.trustProxy && String(req.headers["x-forwarded-for"] || "").split(",").pop().trim();
      return xff || req.socket.remoteAddress || "";
    }),
    hashIp: options.hashIp || ((ip) => crypto.createHmac("sha256", ipSalt).update(String(ip)).digest("hex").slice(0, 16)),
    LINK_SECRET: () => (typeof linkSecret === "function" ? linkSecret() : linkSecret),
    // Email to an address (a signer's receipt): the host's sendEmail, the
    // Community Notify shape. Resolves true when the provider took it.
    sendEmail: async (to, subject, text, unsubscribe, replyTo, html) => {
      if (!options.sendEmail) {
        log.warn(`community-petitions: no sendEmail, not sent: "${subject}"`);
        return false;
      }
      try {
        return !!(await options.sendEmail({ to, subject, text, html: html || undefined, unsubscribe: unsubscribe || undefined, replyTo: replyTo || undefined }));
      } catch (e) {
        log.error(`community-petitions: sendEmail failed: ${e.message}`);
        return false;
      }
    },
    // A note to an account (the organizer): the host's send(token, message),
    // or, without one, an email to the account's confirmed address.
    send: async (token, message) => {
      try {
        return options.send ? await options.send(token, message) : await emailAccount(token, message);
      } catch (e) {
        log.error(`community-petitions: send failed: ${e.message}`);
        return null;
      }
    },
    // A new petition, to whoever the host tells about everything new.
    announce: async (message) => {
      if (!options.announce) return null;
      try { return await options.announce(message); } catch (e) { log.error(`community-petitions: announce failed: ${e.message}`); return null; }
    },
  };

  // A message to an account by email, in this module's own email design:
  // what send() does when the host has none. message.email is
  // { subject, text, heading, html, unsubscribe? (a URL) }.
  async function emailAccount(token, message) {
    const to = acctEmail(ctx.getAccount(token));
    const m = message && message.email;
    if (!to || !m) return false;
    const unsub = typeof m.unsubscribe === "string" ? m.unsubscribe : null;
    return ctx.sendEmail(
      to,
      m.subject,
      `${m.text}\n\n—\n${site.name} · ${PUBLIC_URL}` + (unsub ? `\nUnsubscribe: ${unsub}` : ""),
      unsub,
      null,
      ctx.emailShell(m.heading, m.html, unsub ? `<a href="${escHtml(unsub)}" style="color:#8a887f;">Unsubscribe</a><br>` : ""),
    );
  }

  const STORE_FILE = path.join(DATA_DIR, "petitions.json");
  const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
  fs.mkdirSync(UPLOAD_DIR, { recursive: true, mode: 0o700 });

  // petitions: id -> petition
  // signatures: petitionId -> [signature]
  // sheets: petitionId -> [sheet]
  // pending: token -> unconfirmed signature
  // newsStops: emailKey -> { all?: ts, <ownerKey>?: ts } (see "organizer news")
  // newsSent: ownerAccountId -> ts of their last list email
  // No prototype: store.petitions["__proto__"] must be nothing.
  const dict = (o) => Object.assign(Object.create(null), o);
  let store = { petitions: dict(), signatures: dict(), sheets: dict(), pending: dict(), newsStops: dict(), newsSent: dict() };

  // hashed IP -> [timestamps], for the sign and create throttles
  const signLog = {};
  const createLog = {};

  const MAX_UPLOAD = 12 * 1024 * 1024;
  const PENDING_TTL = 7 * 24 * 3600000;

  // ---------------------------------------------------------------- storage

  function loadStore() {
    try {
      if (fs.existsSync(STORE_FILE)) {
        const data = JSON.parse(fs.readFileSync(STORE_FILE, 'utf-8'));
        store = {
          petitions: dict(data.petitions),
          signatures: dict(data.signatures),
          sheets: dict(data.sheets),
          pending: dict(data.pending),
          newsStops: dict(data.newsStops),
          newsSent: dict(data.newsSent),
        };
        // Signatures taken in person on a collector's device were first filed as
        // 'paper'. They aren't: we hold the drawing, so the record is digital.
        // Only ink on an actual sheet is paper.
        let moved = 0;
        for (const list of Object.values(store.signatures)) {
          for (const s of list) {
            if (s.inPerson && s.source === 'paper') { s.source = 'web'; moved++; }
          }
        }
        if (moved) { log.log(`Reclassified ${moved} in-person signature(s) as digital`); saveStore(); }
        log.log(`Loaded ${Object.keys(store.petitions).length} petitions`);
      }
    } catch (e) {
      log.error('Failed to load petitions:', e.message);
      try {
        fs.copyFileSync(STORE_FILE, `${STORE_FILE}.corrupt-${Date.now()}`);
      } catch {}
    }
  }

  // Returns false if the store could not be written. Callers that have just
  // accepted a signature MUST check it: telling somebody "signed" when the record
  // did not reach disk loses their signature silently at the next restart, and a
  // full disk is exactly when that happens.
  function saveStore() {
    try {
      const tmp = STORE_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, STORE_FILE);
      return true;
    } catch (e) {
      log.error('CRITICAL: failed to save petitions store:', e.message);
      return false;
    }
  }

  function prunePending() {
    const now = Date.now();
    let changed = false;
    for (const [tok, p] of Object.entries(store.pending)) {
      // A pending whose address has since signed can never become a signature —
      // the confirm handler would refuse it as a duplicate. Drop it now rather
      // than leave someone's drawing sitting on disk for a week.
      const pet = store.petitions[p.petitionId];
      const superseded = pet && sigs(pet).some(s => s.email && s.email === p.email && s.confirmed);
      if (superseded || now - (p.created || 0) > PENDING_TTL) {
        // Take the unconfirmed signature drawing with it — an abandoned signup
        // must not leave someone's signature sitting on disk forever.
        if (p.hasSignature) {
          try { fs.unlinkSync(path.join(UPLOAD_DIR, p.petitionId, `pending-${tok}.png`)); } catch {}
        }
        delete store.pending[tok];
        changed = true;
      }
    }
    if (changed) saveStore();
  }

  // ---------------------------------------------------------------- helpers

  const id16 = () => crypto.randomBytes(12).toString('base64url');

  function slugify(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .split('-').slice(0, 8).join('-')
      .slice(0, 60) || 'petition';
  }

  function uniqueSlug(title) {
    const base = slugify(title);
    const taken = new Set(Object.values(store.petitions).map(p => p.slug));
    if (!taken.has(base)) return base;
    for (let i = 2; i < 500; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
    return `${base}-${id16().toLowerCase().slice(0, 6)}`;
  }

  function bySlug(slug) {
    return Object.values(store.petitions).find(p => p.slug === slug) || null;
  }

  function throttled(log, ipHash, limit, windowMs) {
    const now = Date.now();
    const hits = (log[ipHash] || []).filter(t => now - t < windowMs);
    log[ipHash] = hits;
    if (hits.length >= limit) return true;
    hits.push(now);
    return false;
  }

  function validEmail(s) {
    return /^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(String(s || ''));
  }

  const sigs = p => store.signatures[p.id] || [];
  const activeSigs = p => sigs(p).filter(s => !s.removed);
  const shts = p => store.sheets[p.id] || [];

  // Public totals, split by what kind of record exists — not by who was standing
  // there. A signature drawn on a screen is a digital signature whether the
  // signer was at home or holding a collector's phone at the market: either way
  // we hold the actual mark. "Paper" means the record lives on paper — names read
  // off a printed sheet, and the counts verified against photographed sheets.
  // Unverified uploads are deliberately NOT in the public number: an unchecked
  // photo is a claim, not a count.
  function counts(p) {
    const live = activeSigs(p);
    const online = live.filter(s => s.source === 'web' && s.confirmed).length;
    const paper = live.filter(s => s.source === 'paper').length
      + shts(p).filter(s => s.status === 'counted').reduce((n, s) => n + (s.verifiedCount || 0), 0);
    return { online, paper, total: online + paper };
  }

  // The organizer by name, or null when their account had none ('A neighbor').
  function organizerName(p) {
    return p.ownerName && p.ownerName !== 'A neighbor' ? p.ownerName : null;
  }

  function isOwner(p, accountId) {
    return !!accountId && p.ownerAccountId === accountId;
  }
  function isCollector(p, accountId) {
    return !!accountId && (isOwner(p, accountId) || !!(p.collectors || {})[accountId]);
  }

  // The account id is the bearer credential: from the host's HttpOnly cookie
  // when it has one (accountCookie), an Authorization: Bearer header, or the
  // body/query (the page sends it there).
  function viewerAccount(req, given) {
    const fromCookie = ctx.accountCookie ? cookieValue(req, ctx.accountCookie) : null;
    if (fromCookie && ctx.getAccount(fromCookie)) return fromCookie;
    const bearer = bearerToken(req);
    if (bearer && ctx.getAccount(bearer)) return bearer;
    if (given && typeof given === 'string' && ctx.getAccount(given)) return given;
    return null;
  }

  function petitionUrl(p) { return `${ctx.PUBLIC_URL}/p/${p.slug}`; }

  function json(res, status, obj) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  }

  function html(res, status, body, extraHeaders) {
    res.writeHead(status, Object.assign({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet',
    }, extraHeaders || {}));
    res.end(body);
  }

  // A JSON body, up to cap bytes (2 MB; a redacted sheet image is bigger).
  // Too large: an empty object marked TOO_LARGE.
  function readBody(req, cap = 2 * 1024 * 1024) {
    return new Promise((resolve) => {
      let data = '';
      let over = false;
      req.on('data', (c) => {
        if (over) return;
        data += c;
        if (data.length > cap) { over = true; data = ''; }
      });
      req.on('end', () => {
        if (over) return resolve({ [TOO_LARGE]: true });
        // Only an object is a body: "null" or a list would trip the routes.
        try { const v = JSON.parse(data); resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {}); } catch { resolve({}); }
      });
    });
  }

  function readRaw(req, cap) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > cap) { req.destroy(); return reject(new Error('too large')); }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  // Minimal multipart/form-data reader. Node has no built-in one and the hub
  // has no framework; this handles exactly what the upload form sends.
  function parseMultipart(buf, boundary) {
    const parts = [];
    const bnd = Buffer.from('--' + boundary);
    let idx = buf.indexOf(bnd);
    while (idx !== -1) {
      const start = idx + bnd.length;
      if (buf.slice(start, start + 2).toString('latin1') === '--') break; // closing boundary
      const next = buf.indexOf(bnd, start);
      if (next === -1) break;
      const chunk = buf.slice(start + 2, next - 2); // strip the CRLF each side
      const hEnd = chunk.indexOf('\r\n\r\n');
      if (hEnd !== -1) {
        const head = chunk.slice(0, hEnd).toString('utf8');
        const nm = head.match(/name="([^"]*)"/);
        const fn = head.match(/filename="([^"]*)"/);
        const ct = head.match(/Content-Type:\s*([^\r\n]+)/i);
        parts.push({
          name: nm ? nm[1] : '',
          filename: fn ? fn[1] : null,
          contentType: ct ? ct[1].trim() : null,
          data: chunk.slice(hEnd + 4),
        });
      }
      idx = next;
    }
    return parts;
  }

  // Trust the bytes, not the declared Content-Type or the file extension.
  function sniff(buf) {
    if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
    if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
    if (buf.length > 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
    if (buf.length > 4 && buf.slice(0, 4).toString('latin1') === '%PDF') return { mime: 'application/pdf', ext: 'pdf' };
    return null;
  }

  function uploadPath(petitionId, file) {
    return path.join(UPLOAD_DIR, petitionId, file);
  }

  // Write a browser-drawn signature. These are the most sensitive artifacts the
  // feature handles — a person's actual signature — so they are 0600, never
  // served publicly, and never included in any public payload.
  const MAX_SIG = 400 * 1024;
  function savePngDataUrl(dataUrl, dest) {
    const m = String(dataUrl || '').match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return false;
    const buf = Buffer.from(m[1], 'base64');
    if (!buf.length || buf.length > MAX_SIG) return false;
    const kind = sniff(buf);
    if (!kind || kind.ext !== 'png') return false;
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    fs.writeFileSync(dest, buf, { mode: 0o600 });
    return true;
  }

  function unlinkQuiet(f) { try { fs.unlinkSync(f); } catch {} }

  // A deliberately tiny formatter. The stored body stays plain text — it is what
  // people sign, what goes into emails and what prints — but a petition is a
  // letter, and a letter needs paragraphs, bullets and emphasis to read like one.
  // Everything is escaped BEFORE any markup is introduced, so this can never turn
  // a signer's or organizer's text into live HTML.
  //   blank line -> paragraph    "- " / "• " line -> bullet    **text** -> bold
  function formatBody(text, esc) {
    const bold = s => s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    return String(text || '').replace(/\r\n/g, '\n').split(/\n{2,}/)
      .map(block => {
        const lines = block.split('\n').filter(l => l.trim());
        if (!lines.length) return '';
        if (lines.every(l => /^\s*[-•]\s+/.test(l))) {
          return '<ul>' + lines
            .map(l => `<li>${bold(esc(l.replace(/^\s*[-•]\s+/, '')))}</li>`)
            .join('') + '</ul>';
        }
        return `<p>${bold(esc(lines.join('\n'))).replace(/\n/g, '<br>')}</p>`;
      })
      .join('');
  }

  // "We, the undersigned…" is right above a bare statement and wrong above a
  // letter that opens "Dear Mayor". Stored per petition so the choice is explicit
  // rather than re-guessed at every render.
  function leadInFor(p) {
    if (p.leadIn !== undefined) return p.leadIn;
    return `We, the undersigned${p.place ? `, residents of ${p.place}` : ''}, state:`;
  }

  // Someone can sign a given petition once. Online that is settled by email;
  // in person there may be no email at all, so fall back to name + address.
  function alreadySigned(p, { email, name, address }) {
    const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    return activeSigs(p).find(s =>
      (email && s.email && s.email === email)
      || (!email && norm(s.name) === norm(name) && norm(s.address) && norm(s.address) === norm(address)));
  }

  // Near-duplicate detection — catches same person signing with slight variations.
  // Returns the matching sig or null.
  function findNearDuplicate(p, { email, name, address }) {
    const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const nameN = norm(name);
    const addrN = norm(address);
    for (const s of activeSigs(p)) {
      if (s.removed) continue;
      // Same name, different address (moved? typo?)
      if (norm(s.name) === nameN && addrN && norm(s.address) && norm(s.address) !== addrN) return s;
      // Same address, very similar name (first name match)
      if (addrN && norm(s.address) === addrN && nameN) {
        const aParts = nameN.split(/\s+/);
        const bParts = norm(s.name).split(/\s+/);
        if (aParts[0] === bParts[0] && aParts.length > 1 && bParts.length > 1 && aParts.join(' ') !== bParts.join(' ')) return s;
      }
    }
    return null;
  }

  // ---------------------------------------------------------------- signing

  function confirmSig(token) {
    return crypto.createHmac('sha256', ctx.LINK_SECRET()).update(`petition|${token}`).digest('hex').slice(0, 16);
  }

  function confirmUrl(token) {
    return `${ctx.PUBLIC_URL}/public/petition-confirm?t=${token}.${confirmSig(token)}`;
  }

  // An email address is optional now, so it can no longer gate the count. When
  // somebody does leave one they get a receipt — a record of what they put their
  // name to, and a way to notice if somebody else used their address.
  async function sendReceipt(p, sig) {
    if (!sig.email) return;
    // A witness the organizer invited is named; a name typed on the device isn't
    // vouched for by anyone, so it isn't repeated as fact.
    const witness = sig.collectorName ? (sig.collectedBy ? `, witnessed by ${sig.collectorName}` : ', in person') : '';
    const owner = organizerName(p) || 'the organizer';
    // Later email: none, or the organizer's news, which an unproven address
    // confirms here first.
    const confirm = sig.newsAsked && !sig.newsConfirmed ? newsConfirmUrl(p, sig) : null;
    const later = sig.newsConfirmed
      ? `You asked to hear when ${owner} starts another petition. Each of those emails has a link to stop them.`
      : confirm
        ? `You asked to hear when ${owner} starts another petition. Confirm with the button below; until you do, nothing more is sent.`
        : 'This is just your receipt. We won’t email you about this petition again.';
    await ctx.sendEmail(
      sig.email,
      `You signed: ${p.title}`,
      `This is a receipt for the petition you signed${witness}:\n\n${p.title}\n\n${p.body}\n\n`
      + `Follow it here: ${petitionUrl(p)}\n\n`
      + `${later}\n${confirm ? `Confirm: ${confirm}\n` : ''}`
      + `If you did not sign this, reply and tell us and we will remove it.\n\n—\n${ctx.BRAND_NAME} · ${ctx.PUBLIC_URL}`,
      null, null,
      ctx.emailShell('✍️ Thanks for signing',
        ctx.emailQuote(p.title)
        + `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#444;">Your name is on it${ctx.escHtml(witness)}. ${ctx.escHtml(later)}</p>`
        + (confirm ? ctx.emailButton('Yes, keep me posted', confirm) : '')
        + ctx.emailButton('Follow the petition →', petitionUrl(p), confirm ? 'outline' : undefined)
        + `<p style="margin:16px 0 0;font-size:13px;line-height:1.6;color:#8a887f;">If you did not sign this, reply and tell us — we will take it off.</p>`,
        '')
    );
  }

  // One throttled note to the organizer rather than a ping per signature.
  // Delivered by the host (send): email, push and chat, as the host does.
  async function notifyOwner(p) {
    const acct = ctx.getAccount(p.ownerAccountId);
    if (!acct || !ctx.updateOn('notifyOrganizers')) return;
    const now = Date.now();
    if (now - (p.lastOwnerNotify || 0) < 6 * 3600000) return;
    p.lastOwnerNotify = now;
    const c = counts(p);
    const s = c.total === 1 ? '' : 's';
    await ctx.send(p.ownerAccountId, {
      title: `${c.total} signature${s} on your petition`,
      body: `${p.title}\n${c.online} online · ${c.paper} on paper${p.goal ? ` · goal ${p.goal}` : ''}`,
      url: petitionUrl(p),
      tag: `po-${p.id}`,
      chat: `📈 *${p.title}* is at ${c.total} signature${s} (${c.online} online, ${c.paper} paper).\n${petitionUrl(p)}`,
      email: {
        subject: `${c.total} signature${s} on “${p.title}”`,
        text: `Your petition "${p.title}" now has ${c.total} signature${s}`
          + `${p.goal ? ` of your ${p.goal} goal` : ''} (${c.online} online, ${c.paper} on paper).\n\n${petitionUrl(p)}`,
        heading: `📈 ${c.total} signature${s} so far`,
        html: ctx.emailQuote(p.title)
          + `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#444;">${c.online} online · ${c.paper} on paper${p.goal ? ` · goal ${p.goal}` : ''}</p>`
          + ctx.emailButton('Open your petition →', petitionUrl(p)),
      },
    });
  }

  // Email the organizer when a near-duplicate is detected so they can review.
  async function notifyDuplicate(p, newSig, existingSig) {
    const acct = ctx.getAccount(p.ownerAccountId);
    if (!acct || !ctx.updateOn('notifyOrganizers') || !ctx.acctEmail(acct)) return;
    await ctx.send(p.ownerAccountId, {
      title: `Possible duplicate signature on "${p.title}"`,
      body: 'A new signature looks similar to an existing one.',
      url: petitionUrl(p),
      tag: `pd-${p.id}`,
      push: false,
      email: {
        subject: `Possible duplicate signature on "${p.title}"`,
        text: `A new signature may be a duplicate of an existing one:\n\n`
          + `NEW:      ${newSig.name} — ${newSig.address}\n`
          + `EXISTING: ${existingSig.name} — ${existingSig.address}\n\n`
          + `If one is a duplicate, open the petition and remove it from the organizer panel.\n\n`
          + `${petitionUrl(p)}`,
        heading: '⚠️ Possible duplicate signature',
        html: ctx.emailQuote(p.title)
          + `<p style="margin:0 0 10px;font-size:14px;line-height:1.6;color:#444;">A new signature looks similar to an existing one:</p>`
          + `<table style="font-size:13px;border-collapse:collapse;margin:0 0 14px">`
          + `<tr><td style="padding:4px 10px 4px 0;color:#888">New:</td><td style="padding:4px 0"><b>${ctx.escHtml(newSig.name)}</b> — ${ctx.escHtml(newSig.address)}</td></tr>`
          + `<tr><td style="padding:4px 10px 4px 0;color:#888">Existing:</td><td style="padding:4px 0"><b>${ctx.escHtml(existingSig.name)}</b> — ${ctx.escHtml(existingSig.address)}</td></tr></table>`
          + `<p style="margin:0 0 14px;font-size:13px;line-height:1.6;color:#666;">If one is a duplicate, you can remove it from the organizer panel.</p>`
          + ctx.emailButton('Review signatures →', petitionUrl(p)),
        unsubscribe: false,
      },
    });
  }

  // ---------------------------------------------------------------- organizer news
  // A signer can ask to hear when the same organizer starts another petition:
  // a box on the sign form, off unless ticked. Signing doesn't prove the email
  // address, so the ask is confirmed from the receipt, unless the address is the
  // signer's own confirmed account address. The organizer may email that list once
  // per new petition (and once a week at most); every email can stop that
  // organizer's, or all of them. Only the organizer ever sees the addresses, in
  // their CSV export.

  const NEWS_GAP = 7 * 24 * 3600000;

  function signedKey(...parts) {
    return crypto.createHmac('sha256', ctx.LINK_SECRET()).update(['news', ...parts].join('|')).digest('base64url').slice(0, 22);
  }
  // Stops are kept by this, not by the address, so they outlive an erased signature.
  const emailKey = (email) => signedKey('email', email);
  // An organizer in a link, a collector in the organizer's console. Never the
  // account id: that signs them in.
  const ownerKey = (owner) => signedKey('owner', owner);
  const collectorRef = (aid) => signedKey('collector', aid);

  function askNews(sig, ticked) {
    if (!ticked || !sig.email) return;
    sig.newsAsked = sig.ts;
    if (sig.viaVerifiedAccount) sig.newsConfirmed = sig.ts;
  }

  function newsConfirmUrl(p, sig) {
    return `${ctx.PUBLIC_URL}/public/petition-news?p=${p.id}&s=${sig.id}&k=${signedKey('confirm', p.id, sig.id)}`;
  }
  function newsStopUrl(email, owner, all) {
    const e = emailKey(email), o = ownerKey(owner);
    return `${ctx.PUBLIC_URL}/public/petition-news-stop?e=${e}&o=${o}${all ? '&all=1' : ''}&k=${signedKey('stop', e, o, all ? 'all' : '')}`;
  }

  // When this address last said no to this organizer (or to every organizer).
  function stoppedAt(email, owner) {
    const st = store.newsStops[emailKey(email)];
    return st ? Math.max(st.all || 0, st[ownerKey(owner)] || 0) : 0;
  }

  // Who hears about petition p: people who signed the organizer's other
  // petitions and confirmed they want to, and haven't said stop since. Not
  // people who already signed p, nor the organizer. One entry per address, from
  // their latest ask.
  function newsList(p) {
    const owner = p.ownerAccountId;
    const ownAcct = ctx.getAccount(owner);
    const own = ownAcct && ctx.acctEmail(ownAcct);
    const signedHere = new Set(activeSigs(p).map(s => s.email).filter(Boolean));
    const latest = new Map();
    for (const q of Object.values(store.petitions)) {
      if (q.id === p.id || q.ownerAccountId !== owner) continue;
      for (const s of activeSigs(q)) {
        if (!s.email || !s.confirmed || !s.newsConfirmed || s.email === own || signedHere.has(s.email)) continue;
        const prev = latest.get(s.email);
        if (!prev || s.newsConfirmed > prev.sig.newsConfirmed) latest.set(s.email, { sig: s, from: q });
      }
    }
    return [...latest.values()].filter(r => stoppedAt(r.sig.email, owner) < r.sig.newsConfirmed);
  }

  // The organizer's view: how many hear about this petition, and how many of
  // its own signers will hear about the next one.
  function newsSummary(p) {
    const owner = p.ownerAccountId;
    return {
      list: newsList(p).length,
      fromHere: activeSigs(p).filter(s => s.email && s.newsConfirmed && stoppedAt(s.email, owner) < s.newsConfirmed).length,
      sent: p.newsSent || null,
      nextAllowed: (store.newsSent[owner] || 0) + NEWS_GAP,
      paused: !ctx.setting('petitionEmails'),
    };
  }

  function newsEmail(p, r, note) {
    const esc = ctx.escHtml;
    const named = organizerName(p);
    const owner = named || 'its organizer';
    const stopOne = newsStopUrl(r.sig.email, p.ownerAccountId, false);
    const stopAll = newsStopUrl(r.sig.email, p.ownerAccountId, true);
    const why = `You signed “${r.from.title}” and asked to hear when ${owner} starts another petition.`;
    const subject = (named ? `${named} started a new petition: ${p.title}` : `A new petition from an organizer you follow: ${p.title}`).slice(0, 150);
    const text = `${why}\n\n${p.title}\n${p.target ? `A petition to ${p.target}\n` : ''}${p.summary ? `\n${p.summary}\n` : ''}`
      + `${note ? `\nA note from ${named || 'the organizer'}:\n${note}\n` : ''}`
      + `\nRead it and decide: ${petitionUrl(p)}\n\n—\n${ctx.BRAND_NAME} · ${ctx.PUBLIC_URL}\n`
      + `Stop emails about ${named ? `${named}’s` : 'this organizer’s'} petitions: ${stopOne}\nStop all petition emails: ${stopAll}\n`;
    const html = ctx.emailShell(named ? `📜 A new petition from ${esc(named)}` : '📜 A new petition',
      `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#444;">${esc(why)}</p>`
      + ctx.emailQuote(p.title)
      + (p.target ? `<p style="margin:0 0 10px;font-size:13px;color:#8a887f;">A petition to ${esc(p.target)}</p>` : '')
      + (p.summary ? `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#444;">${esc(p.summary)}</p>` : '')
      + (note ? `<div style="margin:14px 0 16px;padding:12px 16px;border:1px solid #e5e1d8;border-radius:10px;">`
        + `<div style="font-size:12px;color:#8a887f;margin-bottom:5px;">A note from ${esc(named || 'the organizer')}</div>`
        + `<div style="font-size:14px;line-height:1.6;color:#3a3a3a;">${esc(note).replace(/\n/g, '<br>')}</div></div>` : '')
      + ctx.emailButton('Read it and decide →', petitionUrl(p)),
      `You’re getting this because you signed “${esc(r.from.title)}” and asked to hear about ${named ? `${esc(named)}’s` : 'its organizer’s'} new petitions.<br>`
      + `<a href="${stopOne}" style="color:#8a887f;">Stop emails about ${named ? `${esc(named)}’s` : 'this organizer’s'} petitions</a> &middot; `
      + `<a href="${stopAll}" style="color:#8a887f;">Stop all petition emails</a><br>`);
    return { subject, text, html, unsub: stopOne };
  }

  async function sendNews(p, list, note) {
    let sent = 0;
    for (const r of list) {
      const m = newsEmail(p, r, note);
      if (await ctx.sendEmail(r.sig.email, m.subject, m.text, m.unsub, null, m.html)) sent++;
    }
    p.newsSent = { ...p.newsSent, delivered: sent };
    saveStore();
    log.log(`Petition ${p.slug}: told ${sent} of ${list.length} signers of the organizer's other petitions`);
  }

  // ---------------------------------------------------------------- payloads

  function publicPayload(p, viewer) {
    const c = counts(p);
    const all = activeSigs(p);
    const shown = all
      .filter(s => (s.source === 'paper' || s.confirmed) && s.showName !== false)
      .sort((a, b) => b.ts - a.ts)
      .slice(0, 300)
      .map(s => ({ name: s.name, comment: ctx.setting('signerComments') ? s.comment || '' : '', ts: s.ts, source: s.source }));
    const withheld = all.filter(s => (s.source === 'paper' || s.confirmed) && s.showName === false).length;

    const out = {
      id: p.id, slug: p.slug, title: p.title, summary: p.summary || '',
      body: p.body, bodyHtml: formatBody(p.body, ctx.escHtml), leadIn: leadInFor(p),
      target: p.target || '', place: p.place || '',
      goal: p.goal || 0, status: p.status, created: p.created,
      closed: p.closed || null, outcome: p.outcome || '',
      ownerName: p.ownerName || 'A neighbor', organizer: organizerName(p) || '',
      addressRequired: p.addressRequired !== false,
      commentsOn: ctx.setting('signerComments'),
      locked: sigs(p).length > 0, // includes removed — body stays frozen once anyone ever signed
      counts: c, withheld, signers: shown, updates: p.updates || [],
      url: petitionUrl(p),
      sheets: shts(p)
        .filter(s => s.public && s.publicFile)
        .map(s => ({
          id: s.id, collectorName: s.collectorName || '',
          count: s.status === 'counted' ? s.verifiedCount : null,
          ts: s.uploaded,
          // Origin-relative on purpose: the organizer's redaction tool reads the
          // image into a canvas, and an absolute URL built from PUBLIC_URL taints
          // it the moment the page is reached by any other hostname.
          image: `/public/petition-sheet?p=${p.id}&s=${s.id}`,
        })),
    };

    if (viewer) {
      const acct = ctx.getAccount(viewer);
      out.viewer = {
        accountId: viewer,
        name: acct ? acct.name : '',
        isOwner: isOwner(p, viewer),
        isCollector: isCollector(p, viewer),
        signed: all.some(s => s.accountId === viewer && s.confirmed)
          || (acct && ctx.acctEmail(acct)
            ? all.some(s => s.email === ctx.acctEmail(acct) && s.confirmed)
            : false),
      };
    }
    return out;
  }

  // Everything the organizer console needs. Never includes signer email
  // addresses or street addresses — those leave the server only through the
  // deliberate CSV export.
  function adminPayload(p, viewer) {
    const owner = isOwner(p, viewer);
    const all = activeSigs(p);
    const removed = sigs(p).filter(s => s.removed);
    // A collector gets their own sheets and nothing about anyone else. No
    // account id ever leaves here: they sign people in.
    const out = {
      sheets: shts(p).filter(s => owner || s.collectorId === viewer).map(s => ({
        id: s.id, mine: s.collectorId === viewer, collectorName: s.collectorName || '',
        uploaded: s.uploaded, status: s.status, claimedCount: s.claimedCount || 0,
        verifiedCount: s.verifiedCount || 0, note: s.note || '',
        mime: s.mime, public: !!s.public,
        image: `/public/petition-sheet?p=${p.id}&s=${s.id}&account=${viewer}&original=1`,
      })).sort((a, b) => b.uploaded - a.uploaded),
      collectUrl: `/p/${p.slug}/collect`,
    };
    if (!owner) return out;
    return {
      ...out,
      inviteUrl: `${petitionUrl(p)}?join=${p.inviteCode}`,
      collectors: Object.entries(p.collectors || {}).map(([aid, c]) => ({
        ref: collectorRef(aid), name: c.name, added: c.added,
        collected: shts(p).filter(s => s.collectorId === aid && s.status === 'counted')
          .reduce((n, s) => n + (s.verifiedCount || 0), 0),
      })),
      pendingConfirm: Object.values(store.pending).filter(x => x.petitionId === p.id).length,
      unconfirmed: all.filter(s => s.source === 'web' && !s.confirmed).length,
      signedInPerson: all.filter(s => s.inPerson).length,
      selfReported: all.filter(s => s.inPerson && !s.collectedBy).length,
      drawnSignatures: all.filter(s => s.sigFile && !s.signatureTyped).length,
      removedSignatures: removed.map(s => ({
        id: s.id, name: s.erased ? 'Deleted at the signer’s request' : s.name, ts: s.ts, erased: !!s.erased,
        removedAt: s.removedAt, removeReason: s.removeReason || '',
      })),
      recordUrl: `/p/${p.slug}/record?account=${viewer}`,
      exportUrl: `/public/petition-export?p=${p.id}&account=${viewer}`,
    };
  }

  // ---------------------------------------------------------------- QR codes

  function qrSvg(text, px) {
    if (!qrcode) return '';
    try {
      const qr = qrcode(0, 'M');
      qr.addData(text);
      qr.make();
      const n = qr.getModuleCount();
      let d = '';
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
      }
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="-2 -2 ${n + 4} ${n + 4}" shape-rendering="crispEdges" role="img" aria-label="QR code linking to this petition">`
        + `<rect x="-2" y="-2" width="${n + 4}" height="${n + 4}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
    } catch (e) {
      log.error('QR failed:', e.message);
      return '';
    }
  }

  // ------------------------------------------------------------- print sheet

  function printSheet(p, collector, rows) {
    const esc = ctx.escHtml;
    const url = petitionUrl(p);
    const qr = qrSvg(url, 108);
    const rowHtml = Array.from({ length: rows }, (_, i) => `<tr>
        <td class="num">${i + 1}</td><td></td><td></td><td></td><td></td>
      </tr>`).join('');

    // <body class="sheet"> — not a bare <body> — so the site-wide "experimental"
    // banner nginx injects into web pages does not print onto the sheet. The
    // sheet carries its own, correctly worded notice instead.
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>Signature sheet — ${esc(p.title)}</title>
  <style>
  *,*::before,*::after{margin:0;padding:0;box-sizing:border-box}
  body{font:14px/1.5 Georgia,"Times New Roman",serif;color:#111;background:#e9e7e1;padding:24px 12px}
  .page{background:#fff;max-width:8.5in;margin:0 auto 20px;padding:0.55in 0.6in;box-shadow:0 2px 18px rgba(0,0,0,.14)}
  .toolbar{max-width:8.5in;margin:0 auto 14px;display:flex;gap:.5rem;flex-wrap:wrap;align-items:center;
    font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
  .toolbar .btn{padding:.55rem 1.1rem;border:1.5px solid #3b6b4a;border-radius:9px;background:#3b6b4a;color:#fff;
    font-weight:600;font-size:.9rem;cursor:pointer;text-decoration:none;font-family:inherit}
  .toolbar .btn.ghost{background:#fff;color:#3b6b4a}
  .toolbar .hint{color:#5c5a52;font-size:.85rem}
  .head{display:flex;gap:14px;align-items:flex-start;border-bottom:2px solid #111;padding-bottom:10px;margin-bottom:12px}
  .head h1{font-size:19px;line-height:1.25;margin-bottom:4px}
  .head .to{font-size:12.5px;color:#333}
  .qr{flex:0 0 auto;text-align:center;font:10px/1.3 system-ui,sans-serif;color:#333}
  .qr svg{display:block;margin-bottom:2px}
  .statement{border:1px solid #111;padding:10px 12px;margin-bottom:12px;font-size:13px;line-height:1.55}
  .statement p{margin:0 0 7px}.statement ul{margin:0 0 7px;padding-left:15px}
  .statement li{margin-bottom:5px}.statement>:last-child{margin-bottom:0}
  .statement b{display:block;margin-bottom:5px;font-size:12px;letter-spacing:.04em;text-transform:uppercase;font-family:system-ui,sans-serif}
  table{width:100%;border-collapse:collapse;font-size:12px}
  th{font:600 10.5px/1.3 system-ui,sans-serif;text-transform:uppercase;letter-spacing:.05em;text-align:left;
    padding:4px 6px;border:1px solid #111;background:#f1efe9}
  td{border:1px solid #999;height:0.42in;padding:2px 6px}
  td.num{width:0.3in;text-align:center;color:#777;font-size:10px;border-color:#999}
  th.c-name{width:26%}th.c-sign{width:26%}th.c-addr{width:30%}th.c-date{width:12%}
  .collector{display:flex;gap:16px;margin:14px 0 10px;font-size:12px;font-family:system-ui,sans-serif}
  .collector div{flex:1;border-bottom:1px solid #111;padding-bottom:2px}
  .collector span{color:#666;font-size:10.5px;text-transform:uppercase;letter-spacing:.04em}
  .foot{margin-top:12px;padding-top:9px;border-top:1px solid #bbb;font:10.5px/1.5 system-ui,sans-serif;color:#444}
  .foot b{color:#111}
  .warn{margin-top:7px;color:#7a3b12}
  @media print{
    body{background:#fff;padding:0}
    .toolbar{display:none}
    .page{box-shadow:none;margin:0;max-width:none;padding:0.4in 0.5in}
    /* A long petition pushes the table onto a second sheet — repeat the column
       headings there and never split a signature row across the fold. */
    thead{display:table-header-group}
    tr{page-break-inside:avoid}
    .statement{page-break-inside:avoid}
    .collector,.foot{page-break-inside:avoid}
    @page{size:letter portrait;margin:0.35in}
  }
  </style></head><body class="sheet">
  <div class="toolbar">
    <button class="btn" onclick="window.print()">Print this sheet</button>
    <a class="btn ghost" href="${url}">Back to the petition</a>
    <span class="hint">Tip: print several copies — one sheet holds ${rows} signatures.</span>
  </div>
  <div class="page">
    <div class="head">
      <div style="flex:1">
        <h1>${esc(p.title)}</h1>
        ${p.target ? `<div class="to">A petition to <b>${esc(p.target)}</b></div>` : ''}
        <div class="to">Sign online instead: <b>${esc(url.replace(/^https?:\/\//, ''))}</b></div>
      </div>
      ${qr ? `<div class="qr">${qr}Scan to sign online</div>` : ''}
    </div>

    <div class="statement">${leadInFor(p) ? `<b>${esc(leadInFor(p))}</b>` : ''}${formatBody(p.body, esc)}</div>

    <table>
      <thead><tr>
        <th class="c-num"></th>
        <th class="c-name">Print your name</th>
        <th class="c-sign">Signature</th>
        <th class="c-addr">Street address${p.place ? `, ${esc(p.place)}` : ''}</th>
        <th class="c-date">Date</th>
      </tr></thead>
      <tbody>${rowHtml}</tbody>
    </table>

    <div class="collector">
      <div><span>Sheet collected by</span><br>${collector ? esc(collector) : '&nbsp;'}</div>
      <div><span>Date collected</span><br>&nbsp;</div>
      <div><span>Sheet number</span><br>&nbsp;</div>
    </div>

    <div class="foot">
      <b>When the sheet is full:</b> photograph or scan it and upload it at
      <b>${esc(url.replace(/^https?:\/\//, ''))}</b> so it joins the running total.
      Keep the paper — the organizer needs the originals to deliver.
      <div class="warn"><b>Please note:</b> ${esc(ctx.legal.paper)} Signers are
      telling ${p.target ? esc(p.target) : 'the recipient'} what they think.</div>
    </div>
  </div>
  </body></html>`;
  }

  // --------------------------------------------------------- signed record
  // What the organizer actually delivers: the statement, then every signer with
  // the signature they drew. Printed on paper this is the digital equivalent of
  // the sheets, which is why it carries the same "not an official form" notice.
  function signedRecord(p, viewer) {
    const esc = ctx.escHtml;
    const list = activeSigs(p).filter(s => s.confirmed).sort((a, b) => a.ts - b.ts);
    const acct = a => encodeURIComponent(viewer);
    const rows = list.map((s, i) => `<tr>
        <td class="n">${i + 1}</td>
        <td>${esc(s.name)}${s.showName === false ? '<br><span class="q">asked not to be listed publicly</span>' : ''}</td>
        <td class="sig">${s.sigFile
          ? `<img src="/public/petition-signature?p=${p.id}&s=${s.id}&account=${acct()}" alt="Signature of ${esc(s.name)}">`
          : '<span class="q">no drawing</span>'}${s.signatureTyped ? '<br><span class="q">typed, not drawn</span>' : ''}</td>
        <td>${esc(s.address || '')}</td>
        <td class="d">${new Date(s.ts).toLocaleDateString('en-US')}</td>
        <td class="d">${s.inPerson ? `in person<br><span class="q">${esc(s.collectorName || '')}${s.collectedBy ? '' : ' (self-reported)'}</span>` : s.source === 'paper' ? 'paper sheet' : 'online'}</td>
      </tr>`).join('');
    const c = counts(p);

    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>Signed record — ${esc(p.title)}</title>
  <style>
  *,*::before,*::after{margin:0;padding:0;box-sizing:border-box}
  body{font:13px/1.5 Georgia,"Times New Roman",serif;color:#111;background:#e9e7e1;padding:24px 12px}
  .page{background:#fff;max-width:8.5in;margin:0 auto;padding:.55in .6in;box-shadow:0 2px 18px rgba(0,0,0,.14)}
  .toolbar{max-width:8.5in;margin:0 auto 14px;display:flex;gap:.5rem;flex-wrap:wrap;align-items:center;
    font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
  .toolbar .btn{padding:.55rem 1.1rem;border:1.5px solid #3b6b4a;border-radius:9px;background:#3b6b4a;color:#fff;
    font-weight:600;font-size:.9rem;cursor:pointer;text-decoration:none;font-family:inherit}
  .toolbar .btn.ghost{background:#fff;color:#3b6b4a}
  .toolbar .warn{color:#7a3b12;font-size:.83rem}
  h1{font-size:19px;line-height:1.25;margin-bottom:4px}
  .to{font-size:12.5px;color:#333;margin-bottom:10px}
  .statement{border:1px solid #111;padding:10px 12px;margin-bottom:14px;font-size:12.5px;line-height:1.55}
  .statement p{margin:0 0 6px}.statement ul{margin:0 0 6px;padding-left:15px}
  .statement li{margin-bottom:4px}.statement>:last-child{margin-bottom:0}
  .statement b{display:block;margin-bottom:5px;font-size:11px;letter-spacing:.04em;text-transform:uppercase;font-family:system-ui,sans-serif}
  table{width:100%;border-collapse:collapse}
  th{font:600 10px/1.3 system-ui,sans-serif;text-transform:uppercase;letter-spacing:.05em;text-align:left;
    padding:5px 6px;border:1px solid #111;background:#f1efe9}
  td{border:1px solid #aaa;padding:5px 6px;vertical-align:middle;font-size:12px}
  td.n{width:.3in;text-align:center;color:#777;font-size:10px}
  td.d{font-size:10.5px;color:#444;white-space:nowrap}
  td.sig{width:2.1in}
  td.sig img{max-width:100%;height:auto;max-height:.55in;display:block;mix-blend-mode:multiply}
  .q{font:400 9.5px/1.3 system-ui,sans-serif;color:#888}
  .foot{margin-top:14px;padding-top:9px;border-top:1px solid #bbb;font:10.5px/1.55 system-ui,sans-serif;color:#444}
  .foot b{color:#111}
  .warnbox{margin-top:7px;color:#7a3b12}
  @media print{body{background:#fff;padding:0}.toolbar{display:none}
    .page{box-shadow:none;margin:0;max-width:none;padding:.4in .5in}
    tr{page-break-inside:avoid}thead{display:table-header-group}
    @page{size:letter portrait;margin:.35in}}
  </style></head><body class="record">
  <div class="toolbar">
    <button class="btn" onclick="window.print()">Print / save as PDF</button>
    <a class="btn ghost" href="${petitionUrl(p)}">Back to the petition</a>
    <span class="warn">This page shows every signer's address and signature. Don't leave it open on a shared screen.</span>
  </div>
  <div class="page">
    <h1>${esc(p.title)}</h1>
    <div class="to">A petition to <b>${esc(p.target)}</b> · organized by ${esc(p.ownerName)} ·
      ${c.total} signature${c.total === 1 ? '' : 's'} (${c.online} signed on screen, ${c.paper} on paper)
      · printed ${new Date().toLocaleDateString('en-US')}</div>
    <div class="statement">${leadInFor(p) ? `<b>${esc(leadInFor(p))}</b>` : ''}${formatBody(p.body, esc)}</div>
    <table><thead><tr>
      <th></th><th>Name</th><th>Signature</th><th>Address</th><th>Date</th><th>How</th>
    </tr></thead><tbody>${rows || '<tr><td colspan="6" style="text-align:center;color:#888;padding:18px">No signatures yet.</td></tr>'}</tbody></table>
    <div class="foot">
      <b>${c.total}</b> signature${c.total === 1 ? '' : 's'} in total.
      Signatures marked <i>in person</i> were witnessed by the named collector; signatures marked
      <i>online</i> were confirmed by a link sent to the signer's own email address.
      ${shts(p).filter(s => s.status === 'counted').length
        ? `A further ${shts(p).filter(s => s.status === 'counted').reduce((n, s) => n + (s.verifiedCount || 0), 0)} signature(s) were collected on paper sheets held by the organizer.`
        : ''}
      <div class="warnbox"><b>Please note:</b> ${esc(ctx.legal.paper)}</div>
    </div>
  </div>
  </body></html>`;
  }

  // ---------------------------------------------------------------- routing

  async function handle(req, res) {
    const urlPath = (req.url || '').split('?')[0];
    const q = new URL(req.url || '/', 'http://x').searchParams;

    const isPetitionPath = urlPath === '/petitions'
      || urlPath.startsWith('/p/')
      || urlPath.startsWith('/public/petition');
    if (!isPetitionPath) return false;

    // ---- pages -------------------------------------------------------

    // GET /petitions and GET /p/<slug> both serve the single-page app (servePage:
    // the page itself, or an internal redirect nginx maps to petitions.html).
    if ((req.method === 'GET' || req.method === 'HEAD') && urlPath === '/petitions') {
      return servePage(req, res), true;
    }

    const printMatch = urlPath.match(/^\/p\/([a-z0-9-]+)\/print$/);
    if (req.method === 'GET' && printMatch) {
      const p = bySlug(printMatch[1]);
      if (!p) { html(res, 404, ctx.pageShell('Not found', '<h1>No such petition</h1><p>That petition does not exist, or its address has changed.</p>')); return true; }
      const rows = Math.min(30, Math.max(5, parseInt(q.get('rows') || '12', 10) || 12));
      let collector = '';
      const viewer = viewerAccount(req, q.get('account'));
      if (viewer && isCollector(p, viewer)) collector = (ctx.getAccount(viewer) || {}).name || '';
      html(res, 200, printSheet(p, collector, rows));
      return true;
    }

    // GET /p/<slug>/record — the organizer's deliverable: every signature with
    // its drawing, laid out to print. Owner only, and no-store.
    const recordMatch = urlPath.match(/^\/p\/([a-z0-9-]+)\/record$/);
    if (req.method === 'GET' && recordMatch) {
      const p = bySlug(recordMatch[1]);
      if (!p) { html(res, 404, ctx.pageShell('Not found', '<div class="icon">🔍</div><h1>No such petition</h1>')); return true; }
      const viewer = viewerAccount(req, q.get('account'));
      if (!isOwner(p, viewer)) {
        html(res, 403, ctx.pageShell('Not yours',
          '<div class="icon">🔒</div><h1>Organizer only</h1><p>This page lists signers with their addresses and signatures, so only the person who started the petition can open it. Use the link in your organizer console.</p>'
          + `<a class="btn primary" href="${petitionUrl(p)}">Back to the petition</a>`));
        return true;
      }
      html(res, 200, signedRecord(p, viewer));
      return true;
    }

    // GET /p/<slug>/collect — kiosk mode for a collector's own phone or tablet
    const collectMatch = urlPath.match(/^\/p\/([a-z0-9-]+)\/collect$/);
    if ((req.method === 'GET' || req.method === 'HEAD') && collectMatch) {
      if (!bySlug(collectMatch[1])) {
        html(res, 404, ctx.pageShell('Not found', '<div class="icon">🔍</div><h1>No such petition</h1>'));
        return true;
      }
      return servePage(req, res), true;
    }

    const pageMatch = urlPath.match(/^\/p\/([a-z0-9-]+)$/);
    if ((req.method === 'GET' || req.method === 'HEAD') && pageMatch) {
      if (!bySlug(pageMatch[1])) {
        html(res, 404, ctx.pageShell('Not found',
          '<div class="icon">🔍</div><h1>No such petition</h1><p>That petition does not exist, or its address has changed.</p>'
          + `<a class="btn primary" href="${ctx.PUBLIC_URL}/petitions">See all petitions</a>`));
        return true;
      }
      return servePage(req, res), true;
    }

    // ---- JSON API ----------------------------------------------------

    // GET /public/petitions — the list
    if (req.method === 'GET' && urlPath === '/public/petitions') {
      const viewer = viewerAccount(req, q.get('account'));
      const list = Object.values(store.petitions)
        .filter(p => !p.hidden)
        .map(p => {
          const c = counts(p);
          return {
            id: p.id, slug: p.slug, title: p.title, summary: p.summary || '',
            target: p.target || '', goal: p.goal || 0, status: p.status,
            created: p.created, ownerName: p.ownerName || 'A neighbor',
            counts: c, url: petitionUrl(p),
            mine: isCollector(p, viewer),
          };
        })
        .sort((a, b) => (a.status === b.status ? b.counts.total - a.counts.total : a.status === 'open' ? -1 : 1));
      json(res, 200, { petitions: list, canCreate: !!viewer && ctx.setting('petitions'), paused: !ctx.setting('petitions') });
      return true;
    }

    // GET /public/petition?slug= — one petition (+ organizer view when entitled)
    if (req.method === 'GET' && urlPath === '/public/petition') {
      const p = q.get('slug') ? bySlug(q.get('slug')) : store.petitions[q.get('id') || ''];
      if (!p) { json(res, 404, { error: 'No such petition.' }); return true; }
      const viewer = viewerAccount(req, q.get('account'));
      const payload = publicPayload(p, viewer);
      if (viewer && isCollector(p, viewer)) payload.admin = adminPayload(p, viewer);
      if (isOwner(p, viewer)) payload.admin.news = newsSummary(p);
      json(res, 200, payload);
      return true;
    }

    // POST /public/petition-create
    if (req.method === 'POST' && urlPath === '/public/petition-create') {
      const body = await readBody(req);
      if (body.website) { json(res, 200, { ok: true }); return true; }

      if (!ctx.setting('petitions')) {
        json(res, 403, { error: 'Starting new petitions is paused right now.' });
        return true;
      }
      const viewer = viewerAccount(req, body.accountId);
      const acct = viewer && ctx.getAccount(viewer);
      // An organizer needs a confirmed way to be reached (a phone notification
      // alone is a device, not a contact).
      if (!acct || acct.verified === false || !ctx.reachable(viewer, acct)) {
        json(res, 403, { error: 'Sign up and confirm your email before starting a petition — a petition carries your name as the organizer.' });
        return true;
      }
      const ipHash = ctx.hashIp(ctx.clientIp(req));
      if (throttled(createLog, ipHash, 3, 24 * 3600000)) {
        json(res, 429, { error: 'That is three petitions from this connection today. Give it a day.' });
        return true;
      }

      const title = ctx.cleanText(body.title, 140, true);
      const summary = ctx.cleanText(body.summary, 300, false);
      const text = ctx.cleanText(body.body, 4000, false);
      const target = ctx.cleanText(body.target, 140, true);
      const place = ctx.cleanText(body.place, 80, true) || ctx.PLACE;
      const goal = Math.min(100000, Math.max(0, parseInt(body.goal, 10) || 0));

      if (title.length < 10) { json(res, 400, { error: 'Give the petition a title of at least 10 characters.' }); return true; }
      if (text.length < 40) { json(res, 400, { error: 'Write out what you are asking for — at least 40 characters. This is the text people put their name to, and it cannot be changed once someone signs.' }); return true; }
      if (!target) { json(res, 400, { error: `Say who the petition is addressed to — for example, ${ctx.examples.target}.` }); return true; }

      const p = {
        id: id16(), slug: uniqueSlug(title), title, summary, body: text, target, place, goal,
        ownerAccountId: viewer, ownerName: acct.name || 'A neighbor',
        status: 'open', created: Date.now(),
        addressRequired: body.addressRequired !== false,
        collectors: {}, inviteCode: id16(), updates: [], ipHash,
        // A letter opens with its own salutation — the undersigned line would
        // read as a second, competing opening above it.
        leadIn: /^\s*(dear|to the|to whom)\b/i.test(text)
          ? '' : `We, the undersigned${place ? `, residents of ${place}` : ''}, state:`,
      };
      store.petitions[p.id] = p;
      store.signatures[p.id] = [];
      store.sheets[p.id] = [];
      saveStore();
      // No account id here: it is the organizer's sign-in credential.
      log.log(`Petition created: ${p.slug}`);

      // Tell the people who asked to hear about everything new (the host's
      // announce: everyone who follows everything, a topic, a chat group).
      setImmediate(async () => {
        if (!ctx.updateOn('notifyPetitions')) return;
        await ctx.announce({
          title: `New petition: ${title}`,
          body: summary ? summary.slice(0, 150) : 'A neighbor started a petition. Read it and decide for yourself.',
          url: petitionUrl(p),
          tag: `p-${p.id}`,
          exclude: viewer,
          chat: `📜 *New petition:* ${title}\n${summary ? `\n_${summary.slice(0, 150)}_\n` : ''}\nRead it and decide for yourself: ${petitionUrl(p)}`,
          email: {
            subject: `New petition: ${title}`,
            text: `A neighbor started a petition:\n\n${title}\n${summary ? '\n' + summary + '\n' : ''}\nRead it and decide for yourself: ${petitionUrl(p)}`,
            heading: '📜 A neighbor started a petition',
            html: ctx.emailQuote(title)
              + (summary ? `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#444;">${ctx.escHtml(summary)}</p>` : '')
              + ctx.emailButton('Read it →', petitionUrl(p)),
          },
        });
      });

      json(res, 200, { ok: true, slug: p.slug, url: petitionUrl(p), inviteUrl: `${petitionUrl(p)}?join=${p.inviteCode}` });
      return true;
    }

    // POST /public/petition-sign
    if (req.method === 'POST' && urlPath === '/public/petition-sign') {
      const body = await readBody(req);
      if (body.website) { json(res, 200, { ok: true, pending: true }); return true; }
      const p = bySlug(body.slug || '');
      if (!p) { json(res, 404, { error: 'No such petition.' }); return true; }
      if (p.status !== 'open') { json(res, 400, { error: 'This petition is closed — it is no longer collecting signatures.' }); return true; }

      const ipHash = ctx.hashIp(ctx.clientIp(req));
      if (throttled(signLog, ipHash, 8, 3600000)) {
        json(res, 429, { error: 'Too many signatures from this connection in the last hour.' });
        return true;
      }

      const name = ctx.cleanText(body.name, 80, true);
      const email = ctx.cleanText(body.email, 120, true).toLowerCase();
      const address = ctx.cleanText(body.address, 160, true);
      const comment = ctx.setting('signerComments') ? ctx.cleanText(body.comment, 280, false) : '';
      const showName = body.showName !== false;

      // Name and address are what the recipient needs in order to weigh the
      // petition: who you are and that you live here. An email is optional — it
      // buys the signer a receipt and the organizer a way to reach them, and it
      // no longer gates the count.
      if (name.length < 2 || !name.includes(' ')) { json(res, 400, { error: 'Please give your full name — a petition is signed, not voted on anonymously.' }); return true; }
      if (email && !validEmail(email)) { json(res, 400, { error: 'That email address does not look right. Leave it blank if you would rather not give one.' }); return true; }
      if (p.addressRequired !== false && address.length < 5) {
        // Plain text, not escaped — the client puts this in textContent.
        json(res, 400, { error: `Please give your street address. ${p.target || 'The recipient'} needs to know the signers are ${p.place ? `from ${p.place}` : 'local'}. It is never shown publicly.` });
        return true;
      }
      if (!body.signature) { json(res, 400, { error: 'Please sign in the box before submitting.' }); return true; }

      const existing = alreadySigned(p, { email, name, address });
      if (existing) {
        json(res, 200, { ok: true, already: true, confirmed: !!existing.confirmed });
        return true;
      }

      const viewer = viewerAccount(req, body.accountId);
      const vAcct = viewer && ctx.getAccount(viewer);
      const sigId = id16();
      const drew = savePngDataUrl(body.signature, uploadPath(p.id, `sig-${sigId}.png`));
      if (!drew) { json(res, 400, { error: 'That signature did not come through. Please sign again.' }); return true; }

      store.signatures[p.id] = store.signatures[p.id] || [];
      const sig = {
        id: sigId, name, email, address, comment, showName,
        accountId: viewer || null,
        source: 'web', confirmed: true, ts: Date.now(), ipHash,
        sigFile: `sig-${sigId}.png`, signatureTyped: !!body.signatureTyped,
        // Recorded, not enforced: the organizer can see at a glance which
        // signatures came from an address the host had already proved.
        viaVerifiedAccount: !!(vAcct && vAcct.verified !== false && ctx.acctEmail(vAcct) === email),
      };
      askNews(sig, body.news);
      store.signatures[p.id].push(sig);
      if (!saveStore()) {
        // Roll back rather than claim a signature we could not record.
        store.signatures[p.id] = store.signatures[p.id].filter(x => x.id !== sigId);
        unlinkQuiet(uploadPath(p.id, `sig-${sigId}.png`));
        json(res, 500, { error: 'We could not record your signature just now. Please try again in a minute — nothing was saved.' });
        return true;
      }

      setImmediate(() => sendReceipt(p, sig).catch(e => log.error('receipt:', e.message)));
      setImmediate(() => notifyOwner(p).catch(() => {}));
      // Check for near-duplicates and alert the organizer so they can review.
      const nearDup = findNearDuplicate(p, { email, name, address });
      if (nearDup && nearDup.id !== sig.id) {
        setImmediate(() => notifyDuplicate(p, sig, nearDup).catch(e => log.error('dup-notify:', e.message)));
      }
      json(res, 200, { ok: true, confirmed: true, counts: counts(p) });
      return true;
    }

    // GET /public/petition-confirm?t=<token>.<sig>
    if (req.method === 'GET' && urlPath === '/public/petition-confirm') {
      const raw = String(q.get('t') || '');
      const [token, sig] = raw.split('.');
      const pend = token && store.pending[token];
      if (!pend || !sig || sig !== confirmSig(token)) {
        html(res, 400, ctx.pageShell('Link expired',
          '<div class="icon">⏳</div><h1>That link has expired</h1><p>Confirmation links last seven days. Sign again on the petition page and a fresh one will be sent.</p>'
          + `<a class="btn primary" href="${ctx.PUBLIC_URL}/petitions">See petitions</a>`));
        return true;
      }
      const p = store.petitions[pend.petitionId];
      if (!p) { html(res, 404, ctx.pageShell('Not found', '<div class="icon">🔍</div><h1>That petition is gone</h1><p>Nothing was recorded.</p>')); return true; }

      delete store.pending[token];
      store.signatures[p.id] = store.signatures[p.id] || [];
      if (!store.signatures[p.id].some(s => s.email === pend.email)) {
        const sigId = id16();
        let sigFile = null;
        if (pend.hasSignature) {
          try {
            fs.renameSync(uploadPath(p.id, `pending-${token}.png`), uploadPath(p.id, `sig-${sigId}.png`));
            sigFile = `sig-${sigId}.png`;
          } catch (e) { log.error('signature attach failed:', e.message); }
        }
        store.signatures[p.id].push({
          id: sigId, name: pend.name, email: pend.email, address: pend.address,
          comment: pend.comment, showName: pend.showName, accountId: pend.accountId,
          source: 'web', confirmed: true, ts: Date.now(), ipHash: pend.ipHash,
          sigFile, signatureTyped: !!pend.typed,
        });
      } else if (pend.hasSignature) {
        unlinkQuiet(uploadPath(p.id, `pending-${token}.png`));
      }
      saveStore();
      setImmediate(() => notifyOwner(p).catch(e => log.error('owner notify:', e.message)));

      const c = counts(p);
      html(res, 200, ctx.pageShell('Signature confirmed',
        `<div class="icon">✅</div><h1>Signed — thank you</h1>`
        + `<blockquote>${ctx.escHtml(p.title)}</blockquote>`
        + `<p>Your signature is counted. That makes <b>${c.total}</b>${p.goal ? ` of ${p.goal}` : ''}.</p>`
        + `<p style="margin-top:.7rem">The surest way to add more is to ask someone in person — you can print a paper sheet from the petition page.</p>`
        + `<a class="btn primary" href="${petitionUrl(p)}">Open the petition →</a>`));
      return true;
    }

    // POST /public/petition-collect-sign — a neighbor signs on the collector's
    // own phone or tablet, with the collector standing there. This is the paper
    // sheet in digital form: no email round-trip, because the thing vouching for
    // the signature is the named collector who watched it being written.
    // Anyone may collect, signed in or not. The organizer and invited collectors
    // are named from their accounts; anyone else types their name once on the
    // device, and it goes on each signature as its witness (marked self-reported
    // on the organizer's record), at a pace for one connection.
    if (req.method === 'POST' && urlPath === '/public/petition-collect-sign') {
      const body = await readBody(req);
      if (body.website) { json(res, 200, { ok: true }); return true; }
      const p = bySlug(body.slug || '');
      if (!p) { json(res, 404, { error: 'No such petition.' }); return true; }
      if (p.status !== 'open') { json(res, 400, { error: 'This petition is closed.' }); return true; }
      const viewer = viewerAccount(req, body.accountId);
      const invited = isCollector(p, viewer);
      const witness = invited ? '' : ctx.cleanText(body.collectorName, 60, true);
      if (!invited && witness.length < 2) {
        json(res, 400, { error: 'Give your own name first — it goes on each signature you collect.' });
        return true;
      }
      // Generous but bounded: a good afternoon at the market, not a bot.
      const ipHash = ctx.hashIp(ctx.clientIp(req));
      const limit = invited ? 80 : 40;
      if (throttled(signLog, invited ? `collect:${viewer}` : `collect-ip:${ipHash}`, limit, 3600000)) {
        json(res, 429, { error: `That is ${limit} signatures in an hour from here. Take a break, then carry on.` });
        return true;
      }

      const name = ctx.cleanText(body.name, 80, true);
      const address = ctx.cleanText(body.address, 160, true);
      const email = ctx.cleanText(body.email, 120, true).toLowerCase();
      const comment = ctx.setting('signerComments') ? ctx.cleanText(body.comment, 280, false) : '';
      const showName = body.showName !== false;

      if (name.length < 2 || !name.includes(' ')) { json(res, 400, { error: 'Full name, please — first and last.' }); return true; }
      if (email && !validEmail(email)) { json(res, 400, { error: 'That email address does not look right. Leave it blank if they would rather not give one.' }); return true; }
      if (p.addressRequired !== false && address.length < 5) { json(res, 400, { error: 'Street address, please.' }); return true; }
      if (!body.signature) { json(res, 400, { error: 'Have them sign in the box before you submit.' }); return true; }
      if (alreadySigned(p, { email, name, address })) {
        json(res, 200, { ok: true, already: true });
        return true;
      }

      const sigId = id16();
      const saved = savePngDataUrl(body.signature, uploadPath(p.id, `sig-${sigId}.png`));
      if (!saved) { json(res, 400, { error: 'That signature did not come through. Ask them to sign again.' }); return true; }

      const acct = (invited && ctx.getAccount(viewer)) || {};
      store.signatures[p.id] = store.signatures[p.id] || [];
      store.signatures[p.id].push({
        // Digital record — we hold the drawing. inPerson/collectedBy carry the
        // provenance for the organizer's record; they don't change the bucket.
        id: sigId, name, email, address, comment, showName,
        source: 'web', confirmed: true, ts: Date.now(),
        sigFile: `sig-${sigId}.png`, signatureTyped: !!body.signatureTyped,
        collectedBy: invited ? viewer : null, collectorName: invited ? acct.name || 'A collector' : witness,
        inPerson: true, ipHash,
      });
      askNews(store.signatures[p.id][store.signatures[p.id].length - 1], body.news);
      if (!saveStore()) {
        store.signatures[p.id] = store.signatures[p.id].filter(x => x.id !== sigId);
        unlinkQuiet(uploadPath(p.id, `sig-${sigId}.png`));
        json(res, 500, { error: 'That signature could not be recorded. Please have them sign again — nothing was saved.' });
        return true;
      }

      // A receipt only if they volunteered an address to send it to.
      const sig = store.signatures[p.id][store.signatures[p.id].length - 1];
      setImmediate(() => sendReceipt(p, sig).catch(() => {}));
      setImmediate(() => notifyOwner(p).catch(() => {}));
      const nearDup = findNearDuplicate(p, { email, name, address });
      if (nearDup && nearDup.id !== sig.id) {
        setImmediate(() => notifyDuplicate(p, sig, nearDup).catch(e => log.error('dup-notify:', e.message)));
      }
      json(res, 200, { ok: true, counts: counts(p) });
      return true;
    }

    // GET /public/petition-signature?p=&s=&account= — organizer only. Signature
    // drawings are never public, never shown on the petition page, and never
    // handed to collectors: a collector saw the one person in front of them, not
    // everybody else's.
    if (req.method === 'GET' && urlPath === '/public/petition-signature') {
      const p = store.petitions[q.get('p') || ''];
      const sig = p && sigs(p).find(s => s.id === q.get('s'));
      if (!p || !sig || !sig.sigFile) { json(res, 404, { error: 'No such signature.' }); return true; }
      if (!isOwner(p, viewerAccount(req, q.get('account')))) {
        json(res, 403, { error: 'Only the organizer can view signatures.' });
        return true;
      }
      let data;
      try { data = fs.readFileSync(uploadPath(p.id, sig.sigFile)); }
      catch { json(res, 404, { error: 'That file is missing.' }); return true; }
      res.writeHead(200, {
        'Content-Type': 'image/png', 'Content-Length': data.length,
        'Cache-Control': 'private, no-store',
        'X-Robots-Tag': 'noindex, nofollow, noimageindex',
      });
      res.end(data);
      return true;
    }

    // POST /public/petition-join — become a signature collector via invite code
    if (req.method === 'POST' && urlPath === '/public/petition-join') {
      const body = await readBody(req);
      const p = bySlug(body.slug || '');
      if (!p) { json(res, 404, { error: 'No such petition.' }); return true; }
      const viewer = viewerAccount(req, body.accountId);
      const acct = viewer && ctx.getAccount(viewer);
      if (!acct || acct.verified === false) { json(res, 403, { error: 'Sign up and confirm your contact first — collectors are named on the sheets they hand in.' }); return true; }
      if (!body.code || body.code !== p.inviteCode) { json(res, 403, { error: 'That collector link is not valid for this petition.' }); return true; }
      if (!isOwner(p, viewer)) {
        p.collectors = p.collectors || {};
        if (!p.collectors[viewer]) p.collectors[viewer] = { name: acct.name || 'A neighbor', added: Date.now() };
        saveStore();
      }
      json(res, 200, { ok: true });
      return true;
    }

    // POST /public/petition-update — owner edits
    if (req.method === 'POST' && urlPath === '/public/petition-update') {
      const body = await readBody(req);
      const p = store.petitions[body.id || ''] || bySlug(body.slug || '');
      if (!p) { json(res, 404, { error: 'No such petition.' }); return true; }
      const viewer = viewerAccount(req, body.accountId);
      if (!isOwner(p, viewer)) { json(res, 403, { error: 'Only the organizer can change this petition.' }); return true; }

      if (body.goal !== undefined) p.goal = Math.min(100000, Math.max(0, parseInt(body.goal, 10) || 0));
      if (body.summary !== undefined) p.summary = ctx.cleanText(body.summary, 300, false);
      // The statement itself is frozen the moment anyone signs: people put their
      // name to specific words, and those words must not move under them.
      if (body.body !== undefined) {
        if (sigs(p).length > 0) { json(res, 400, { error: 'The petition text cannot change once it has signatures — people signed those exact words. Post an update instead.' }); return true; }
        const t = ctx.cleanText(body.body, 4000, false);
        if (t.length < 40) { json(res, 400, { error: 'The petition text is too short.' }); return true; }
        p.body = t;
      }
      if (body.update) {
        const u = ctx.cleanText(body.update, 800, false);
        if (u.length > 3) (p.updates = p.updates || []).unshift({ ts: Date.now(), text: u });
      }
      if (body.status && ['open', 'closed'].includes(body.status)) {
        p.status = body.status;
        p.closed = body.status === 'closed' ? Date.now() : null;
      }
      if (body.outcome !== undefined) p.outcome = ctx.cleanText(body.outcome, 500, false);
      if (body.removeCollector && p.collectors) {
        const aid = Object.keys(p.collectors).find(a => collectorRef(a) === body.removeCollector);
        if (aid) delete p.collectors[aid];
      }
      // Soft-remove a signature — the record stays for audit but drops out of
      // counts, the public list, the signed record and the CSV export.
      if (body.removeSignature) {
        const sigId = body.removeSignature;
        const reason = String(body.removeReason || 'other').slice(0, 60);
        const list = store.signatures[p.id] || [];
        const sig = list.find(s => s.id === sigId && !s.removed);
        if (!sig) { json(res, 404, { error: 'Signature not found or already removed.' }); return true; }
        sig.removed = true;
        sig.removedAt = Date.now();
        sig.removedBy = actorRef(viewer);
        sig.removeReason = reason;
        saveStore();
        json(res, 200, { ok: true, counts: counts(p) });
        return true;
      }
      // Restore a previously removed signature.
      if (body.restoreSignature) {
        const sigId = body.restoreSignature;
        const list = store.signatures[p.id] || [];
        const sig = list.find(s => s.id === sigId && s.removed);
        if (!sig) { json(res, 404, { error: 'No removed signature with that ID.' }); return true; }
        if (sig.erased) { json(res, 400, { error: 'That signature was deleted at the signer’s request.' }); return true; }
        delete sig.removed;
        delete sig.removedAt;
        delete sig.removedBy;
        delete sig.removeReason;
        saveStore();
        json(res, 200, { ok: true, counts: counts(p) });
        return true;
      }
      // Names read off a paper sheet by the organizer, one per line.
      if (body.transcribe) {
        const lines = String(body.transcribe).split('\n').map(l => ctx.cleanText(l, 80, true)).filter(l => l.length >= 2);
        store.signatures[p.id] = store.signatures[p.id] || [];
        for (const line of lines.slice(0, 200)) {
          store.signatures[p.id].push({
            id: id16(), name: line, email: '', address: '', comment: '',
            showName: true, source: 'paper', confirmed: true, ts: Date.now(),
            transcribedBy: viewer,
          });
        }
      }
      saveStore();
      json(res, 200, { ok: true });
      return true;
    }

    // POST /public/petition-sheet-upload — multipart photo/scan of a full sheet
    if (req.method === 'POST' && urlPath === '/public/petition-sheet-upload') {
      const ctype = String(req.headers['content-type'] || '');
      const bm = ctype.match(/boundary="?([^";]+)"?/);
      if (!bm) { json(res, 400, { error: 'Expected a file upload.' }); return true; }
      let buf;
      const tooLarge = () => {
        res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8', Connection: 'close' });
        res.end(JSON.stringify({ error: 'That file is larger than 12 MB. A phone photo at normal quality is fine.' }));
        return true;
      };
      // Said up front: answer before reading any of it.
      if (Number(req.headers['content-length']) > MAX_UPLOAD + 64 * 1024) return tooLarge();
      try { buf = await readRaw(req, MAX_UPLOAD + 64 * 1024); }
      catch { return tooLarge(); }

      const parts = parseMultipart(buf, bm[1]);
      const field = n => { const x = parts.find(pt => pt.name === n && pt.filename === null); return x ? x.data.toString('utf8') : ''; };
      const file = parts.find(pt => pt.filename);

      const p = bySlug(field('slug'));
      if (!p) { json(res, 404, { error: 'No such petition.' }); return true; }
      const viewer = viewerAccount(req, field('accountId'));
      if (!isCollector(p, viewer)) { json(res, 403, { error: 'Only the organizer and the people they have invited as collectors can upload sheets.' }); return true; }
      if (!file || !file.data.length) { json(res, 400, { error: 'No file arrived. Try again.' }); return true; }
      if (file.data.length > MAX_UPLOAD) return tooLarge();

      const kind = sniff(file.data);
      if (!kind) { json(res, 400, { error: 'That file is not a photo or PDF. JPEG, PNG, WebP and PDF work.' }); return true; }

      const sheetId = id16();
      const dir = path.join(UPLOAD_DIR, p.id);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(dir, `${sheetId}.${kind.ext}`), file.data, { mode: 0o600 });

      const acct = ctx.getAccount(viewer) || {};
      store.sheets[p.id] = store.sheets[p.id] || [];
      store.sheets[p.id].push({
        id: sheetId, collectorId: viewer, collectorName: acct.name || 'A neighbor',
        file: `${sheetId}.${kind.ext}`, mime: kind.mime, size: file.data.length,
        uploaded: Date.now(), status: 'pending',
        claimedCount: Math.min(60, Math.max(0, parseInt(field('count'), 10) || 0)),
        note: ctx.cleanText(field('note'), 200, false),
        public: false,
      });
      saveStore();

      // Let the organizer know a sheet is waiting to be counted.
      if (!isOwner(p, viewer) && ctx.updateOn('notifyOrganizers')) {
        const owner = ctx.getAccount(p.ownerAccountId);
        if (owner && ctx.acctEmail(owner)) {
          const who = acct.name || 'A collector';
          setImmediate(() => ctx.send(p.ownerAccountId, {
            title: `${who} handed in a sheet`,
            body: p.title,
            url: petitionUrl(p),
            tag: `ps-${p.id}`,
            push: false,
            email: {
              subject: `${who} handed in a sheet — ${p.title}`,
              text: `${who} uploaded a signature sheet for "${p.title}" claiming ${field('count') || 'some'} signatures.\n\nCheck it and record the count: ${petitionUrl(p)}`,
              heading: '📄 A sheet is waiting to be counted',
              html: ctx.emailQuote(p.title)
                + `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#444;">${ctx.escHtml(who)} uploaded a sheet. Paper signatures join the public total once you have checked them against the photo.</p>`
                + ctx.emailButton('Review the sheet →', petitionUrl(p)),
              unsubscribe: false,
            },
          }).catch(() => {}));
        }
      }
      json(res, 200, { ok: true, sheetId });
      return true;
    }

    // GET /public/petition-sheet?p=&s=[&account=][&original=1]
    // Serves the redacted public copy to anyone when the organizer has published
    // one; the untouched original only to the organizer and its collector.
    if (req.method === 'GET' && urlPath === '/public/petition-sheet') {
      const p = store.petitions[q.get('p') || ''];
      const sheet = p && shts(p).find(s => s.id === q.get('s'));
      if (!p || !sheet) { json(res, 404, { error: 'No such sheet.' }); return true; }
      const viewer = viewerAccount(req, q.get('account'));
      const entitled = isOwner(p, viewer) || (sheet.collectorId && sheet.collectorId === viewer);
      const wantsOriginal = q.get('original') === '1';

      let file, mime;
      if (entitled && (wantsOriginal || !sheet.publicFile)) {
        file = uploadPath(p.id, sheet.file); mime = sheet.mime;
      } else if (sheet.public && sheet.publicFile) {
        file = uploadPath(p.id, sheet.publicFile); mime = 'image/png';
      } else {
        json(res, 403, { error: 'This sheet has not been published. It holds neighbors’ names and addresses.' });
        return true;
      }
      let data;
      try { data = fs.readFileSync(file); }
      catch { json(res, 404, { error: 'That file is missing.' }); return true; }
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': data.length,
        'Cache-Control': entitled && wantsOriginal ? 'private, no-store' : 'private, max-age=300',
        'X-Robots-Tag': 'noindex, nofollow, noimageindex',
        'Content-Disposition': 'inline',
      });
      res.end(data);
      return true;
    }

    // POST /public/petition-sheet-count — organizer records the verified count
    if (req.method === 'POST' && urlPath === '/public/petition-sheet-count') {
      const body = await readBody(req);
      const p = store.petitions[body.p || ''];
      const sheet = p && shts(p).find(s => s.id === body.s);
      if (!p || !sheet) { json(res, 404, { error: 'No such sheet.' }); return true; }
      const viewer = viewerAccount(req, body.accountId);
      if (!isOwner(p, viewer)) { json(res, 403, { error: 'Only the organizer can confirm a sheet’s count.' }); return true; }

      if (body.remove) {
        for (const f of [sheet.file, sheet.publicFile]) {
          if (f) { try { fs.unlinkSync(uploadPath(p.id, f)); } catch {} }
        }
        store.sheets[p.id] = shts(p).filter(s => s.id !== sheet.id);
      } else if (body.status === 'rejected') {
        sheet.status = 'rejected';
        sheet.verifiedCount = 0;
      } else {
        sheet.verifiedCount = Math.min(60, Math.max(0, parseInt(body.verifiedCount, 10) || 0));
        sheet.status = 'counted';
      }
      saveStore();
      json(res, 200, { ok: true, counts: counts(p) });
      return true;
    }

    // POST /public/petition-sheet-publish — publish a redacted copy.
    // The browser flattens the original plus the organizer's black boxes onto a
    // canvas and posts the PNG; the unredacted original never becomes public.
    if (req.method === 'POST' && urlPath === '/public/petition-sheet-publish') {
      // The PNG may be up to 8 MB, which is about 11 MB as base64.
      const body = await readBody(req, PUBLISH_BODY_CAP);
      if (body[TOO_LARGE]) { json(res, 413, { error: 'The redacted image came out too large.' }); return true; }
      const p = store.petitions[body.p || ''];
      const sheet = p && shts(p).find(s => s.id === body.s);
      if (!p || !sheet) { json(res, 404, { error: 'No such sheet.' }); return true; }
      const viewer = viewerAccount(req, body.accountId);
      if (!isOwner(p, viewer)) { json(res, 403, { error: 'Only the organizer can publish a sheet.' }); return true; }

      if (body.unpublish) {
        sheet.public = false;
        if (sheet.publicFile) { try { fs.unlinkSync(uploadPath(p.id, sheet.publicFile)); } catch {} sheet.publicFile = null; }
        saveStore();
        json(res, 200, { ok: true, published: false });
        return true;
      }

      const m = String(body.image || '').match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
      if (!m) { json(res, 400, { error: 'Expected a redacted PNG.' }); return true; }
      const png = Buffer.from(m[1], 'base64');
      if (png.length > 8 * 1024 * 1024) { json(res, 413, { error: 'The redacted image came out too large.' }); return true; }
      if (!sniff(png) || sniff(png).ext !== 'png') { json(res, 400, { error: 'That is not a PNG.' }); return true; }
      if (!(parseInt(body.boxes, 10) > 0)) {
        json(res, 400, { error: 'Cover the names and addresses first. A sheet goes public only with those columns blacked out.' });
        return true;
      }

      const dir = path.join(UPLOAD_DIR, p.id);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      sheet.publicFile = `${sheet.id}-public.png`;
      fs.writeFileSync(path.join(dir, sheet.publicFile), png, { mode: 0o600 });
      sheet.public = true;
      sheet.redactions = parseInt(body.boxes, 10);
      saveStore();
      json(res, 200, { ok: true, published: true });
      return true;
    }

    // GET|POST /public/petition-news?p=&s=&k= — a signer confirms they want to
    // hear about the organizer's new petitions (the button in their receipt).
    // GET only shows the button, so a mail scanner opening links confirms nothing.
    if ((req.method === 'GET' || req.method === 'POST') && urlPath === '/public/petition-news') {
      const p = store.petitions[q.get('p') || ''];
      const sig = p && sigs(p).find(s => s.id === q.get('s'));
      if (!sig || !sig.email || !sig.newsAsked || q.get('k') !== signedKey('confirm', p.id, sig.id)) {
        html(res, 400, ctx.pageShell('Link not valid', '<div class="icon">⏳</div><h1>That link doesn’t work</h1><p>It may have been mistyped, or the signature it belongs to has been removed.</p>'));
        return true;
      }
      const owner = ctx.escHtml(organizerName(p) || 'the organizer');
      if (req.method === 'POST' && !sig.newsConfirmed) {
        sig.newsConfirmed = Date.now();
        saveStore();
      }
      if (sig.newsConfirmed) {
        html(res, 200, ctx.pageShell('You’re on the list',
          `<div class="icon">✅</div><h1>You’ll hear about ${owner}’s next petition</h1>`
          + '<p>Only when they start a new one, and every email has a link to stop them.</p>'
          + `<a class="btn primary" href="${petitionUrl(p)}">Back to the petition</a>`));
        return true;
      }
      html(res, 200, ctx.pageShell('Confirm',
        `<div class="icon">📜</div><h1>Hear about ${owner}’s new petitions?</h1>`
        + `<p>You signed <b>${ctx.escHtml(p.title)}</b>. Confirm, and you’ll get an email when ${owner} starts another petition. Every one has a link to stop them.</p>`
        + `<form method="post" style="margin-top:1.1rem"><button class="btn primary" type="submit">Yes, keep me posted</button></form>`));
      return true;
    }

    // GET|POST /public/petition-news-stop?e=&o=[&all=1]&k= — stop one
    // organizer's news, or all of it. GET asks; POST stops: the page's button,
    // or a mail client's one-click unsubscribe (RFC 8058).
    if ((req.method === 'GET' || req.method === 'POST') && urlPath === '/public/petition-news-stop') {
      const e = q.get('e') || '', o = q.get('o') || '', all = q.get('all') === '1';
      if (!e || !o || q.get('k') !== signedKey('stop', e, o, all ? 'all' : '')) {
        html(res, 400, ctx.pageShell('Link not valid', '<div class="icon">⏳</div><h1>That link doesn’t work</h1><p>It may have been cut short. Use the link at the bottom of the email again.</p>'));
        return true;
      }
      const mine = Object.values(store.petitions).find(x => ownerKey(x.ownerAccountId) === o);
      const owner = ctx.escHtml((mine && organizerName(mine)) || 'this organizer');
      const what = all ? 'any more petition emails' : `emails about ${owner}’s new petitions`;
      if (req.method === 'POST') {
        const st = store.newsStops[e] || (store.newsStops[e] = dict());
        st[all ? 'all' : o] = Date.now();
        saveStore();
        html(res, 200, ctx.pageShell('Stopped',
          `<div class="icon">✅</div><h1>Done</h1><p>You won’t get ${what}.</p>`
          + '<p class="note">Changed your mind? Tick the box again the next time you sign one of their petitions.</p>'));
        return true;
      }
      const other = new URL(req.url, ctx.PUBLIC_URL);
      other.searchParams.set('k', signedKey('stop', e, o, all ? '' : 'all'));
      if (all) other.searchParams.delete('all'); else other.searchParams.set('all', '1');
      html(res, 200, ctx.pageShell('Stop emails',
        `<div class="icon">✋</div><h1>Stop ${what}?</h1>`
        + `<form method="post" style="margin-top:1.1rem"><button class="btn primary" type="submit">Stop them</button></form>`
        + `<p class="note">${all ? 'Or only stop' : 'Or stop'} <a style="color:var(--green)" href="${ctx.escHtml(other.pathname + other.search)}">${all ? `${owner}’s` : 'all petition emails'}</a>.</p>`));
      return true;
    }

    // POST /public/petition-news-send { id, note?, test?, dryRun? } — the
    // organizer emails the people who asked to hear about their new petitions
    // (newsList). Organizer only; once per petition; a test copy goes to the
    // organizer's own confirmed address.
    if (req.method === 'POST' && urlPath === '/public/petition-news-send') {
      const body = await readBody(req);
      const p = store.petitions[body.id || ''];
      if (!p) { json(res, 404, { error: 'No such petition.' }); return true; }
      const viewer = viewerAccount(req, body.accountId);
      if (!isOwner(p, viewer)) { json(res, 403, { error: 'Only the organizer can email their signers.' }); return true; }
      const summary = newsSummary(p);
      if (body.dryRun) { json(res, 200, summary); return true; }
      if (summary.paused) { json(res, 403, { error: 'Emailing signers is turned off on this site right now.' }); return true; }
      if (p.status !== 'open') { json(res, 400, { error: 'This petition is closed. Reopen it first.' }); return true; }
      const note = ctx.cleanText(body.note, 600, false);
      const list = newsList(p);

      if (body.test) {
        const acct = ctx.getAccount(viewer);
        const to = acct && ctx.acctEmail(acct);
        if (!to) { json(res, 400, { error: 'Your account has no confirmed email to send a test to.' }); return true; }
        if (throttled(signLog, `newstest:${viewer}`, 5, 3600000)) { json(res, 429, { error: 'That is five tests this hour. Send the real one, or try later.' }); return true; }
        const sample = list[0] || { sig: { email: to }, from: Object.values(store.petitions).find(x => x.ownerAccountId === p.ownerAccountId && x.id !== p.id) || p };
        const m = newsEmail(p, { sig: { ...sample.sig, email: to }, from: sample.from }, note);
        const ok = await ctx.sendEmail(to, `Test: ${m.subject}`, m.text, null, null, m.html);
        json(res, ok ? 200 : 502, ok ? { ok: true, to } : { error: 'The test email could not be sent. Try again.' });
        return true;
      }

      if (p.newsSent) { json(res, 409, { error: `You already emailed your signers about this petition, on ${new Date(p.newsSent.at).toDateString()}.` }); return true; }
      if (Date.now() < summary.nextAllowed) {
        json(res, 429, { error: `You can email your signers once a week. Next: ${new Date(summary.nextAllowed).toDateString()}.` });
        return true;
      }
      if (!list.length) { json(res, 400, { error: 'Nobody has asked to hear about your new petitions yet.' }); return true; }
      // Kept with its note: the site's own address sent it, so admins see what went out.
      p.newsSent = { at: Date.now(), to: list.length, note };
      store.newsSent[p.ownerAccountId] = p.newsSent.at;
      saveStore();
      setImmediate(() => sendNews(p, list, note).catch(e => log.error('petition news:', e.message)));
      json(res, 200, { ok: true, sending: list.length });
      return true;
    }

    // GET /public/petition-export — the organizer's own copy, for delivery.
    // This is the only route that emits addresses or email addresses.
    if (req.method === 'GET' && urlPath === '/public/petition-export') {
      const p = store.petitions[q.get('p') || ''];
      if (!p) { json(res, 404, { error: 'No such petition.' }); return true; }
      const viewer = viewerAccount(req, q.get('account'));
      if (!isOwner(p, viewer)) { json(res, 403, { error: 'Only the organizer can export the signatures.' }); return true; }

      // Typed by anyone, opened in a spreadsheet: a leading = + - @ is text, not a formula.
      const cell = v => `"${String(v == null ? '' : v).replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;
      const rows = [['Name', 'Street address', 'Email', 'Comment', 'Signed (UTC)', 'How',
        'Signature', 'Witnessed by', 'Shown publicly', 'Your new petitions'].map(cell).join(',')];
      const news = s => (!s.newsAsked ? 'no'
        : !s.newsConfirmed ? 'asked, not confirmed'
          : stoppedAt(s.email, p.ownerAccountId) >= s.newsConfirmed ? 'stopped' : 'yes');
      for (const s of activeSigs(p).filter(s => s.confirmed).sort((a, b) => a.ts - b.ts)) {
        rows.push([s.name, s.address || '', s.email || '', s.comment || '',
          new Date(s.ts).toISOString(),
          s.inPerson ? 'in person' : s.source === 'paper' ? 'paper sheet' : 'online',
          s.sigFile ? (s.signatureTyped ? 'typed' : 'drawn') : 'none',
          s.collectorName ? `${s.collectorName}${s.inPerson && !s.collectedBy ? ' (self-reported)' : ''}` : '',
          s.showName === false ? 'no' : 'yes', news(s)].map(cell).join(','));
      }
      const csv = '﻿' + rows.join('\r\n') + '\r\n';
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${p.slug}-signatures.csv"`,
        'Cache-Control': 'private, no-store',
      });
      res.end(csv);
      return true;
    }

    // /public/petition-admin/* — the same tools Community Forum's admin page has, for
    // a host's administrators (isAdmin), when options.adminRoutes is not false
    // (a host with an admin page of its own turns them off). The account comes
    // from an Authorization: Bearer header or a POST body, never from a cookie
    // (another site could make an administrator's browser use it) and never
    // from the address (it would end up in logs and browser history).
    if (ADMIN_ROUTES && urlPath.startsWith('/public/petition-admin/')) {
      const route = urlPath.slice('/public/petition-admin/'.length);
      const body = req.method === 'POST' ? await readBody(req) : {};
      const token = bearerToken(req) || (typeof body.accountId === 'string' ? body.accountId : '');
      if (!token || !ctx.isAdmin(token)) { json(res, 403, { error: 'Administrators only.' }); return true; }
      if (req.method === 'GET' && route === 'list') { json(res, 200, { petitions: adminList() }); return true; }
      if (req.method === 'GET' && route === 'signers') {
        const list = adminSignatures(q.get('id') || '');
        json(res, list ? 200 : 404, list ? { signers: list } : { error: 'No such petition.' });
        return true;
      }
      if (req.method === 'POST' && route === 'status') {
        const p = adminSetStatus(body.id || '', body.status);
        json(res, p ? 200 : 400, p || { error: 'No such petition, or the status is not open or closed.' });
        return true;
      }
      if (req.method === 'POST' && route === 'remove-signature') {
        const c = adminRemoveSignature(body.id || '', body.sigId || '', body.reason, `admin:${actorRef(token)}`);
        json(res, c ? 200 : 404, c ? { counts: c } : { error: 'No such signature.' });
        return true;
      }
      json(res, 404, { error: 'not found' });
      return true;
    }

    json(res, 404, { error: 'not found' });
    return true;
  }

  // --- For a host's admin page (Community Forum's has a Petitions tab) ---

  function adminList() {
    return Object.values(store.petitions)
      .map(p => ({ id: p.id, slug: p.slug, title: p.title, status: p.status, created: p.created, closed: p.closed || null,
        organizer: p.ownerName, goal: p.goal || 0, counts: counts(p), url: petitionUrl(p), newsSent: p.newsSent || null }))
      .sort((a, b) => b.created - a.created);
  }

  // Signers as the admin sees them: enough to find the one asked about, no
  // addresses or emails (the organizer's export has those).
  function adminSignatures(id) {
    const p = store.petitions[id];
    if (!p) return null;
    return sigs(p).map(s => ({ id: s.id, name: s.name, source: s.source, ts: s.ts,
      confirmed: s.source !== 'web' || !!s.confirmed, removed: !!s.removed, erased: !!s.erased, removeReason: s.removeReason || null }));
  }

  function adminSetStatus(id, status) {
    const p = store.petitions[id];
    if (!p || !['open', 'closed'].includes(status)) return null;
    p.status = status;
    p.closed = status === 'closed' ? Date.now() : null;
    saveStore();
    return adminList().find(x => x.id === id);
  }

  // Same soft removal the organizer has: the record stays for audit.
  // The admin takes a name off when its owner asks, and the privacy page
  // promises that deletes it: name, address, email, comment and drawing go for
  // good. What's left keeps the organizer's list of removals honest, and can't
  // be restored.
  function adminRemoveSignature(id, sigId, reason, by) {
    const p = store.petitions[id];
    const sig = p && sigs(p).find(x => x.id === sigId);
    if (!sig) return null;
    if (sig.sigFile) unlinkQuiet(uploadPath(p.id, sig.sigFile));
    const keep = { id: sig.id, source: sig.source, ts: sig.ts };
    for (const k of Object.keys(sig)) delete sig[k];
    Object.assign(sig, keep, { name: '', erased: true, removed: true, removedAt: Date.now(), removedBy: by,
      removeReason: String(reason || 'request').slice(0, 60) });
    saveStore();
    return counts(p);
  }
  // ---------------------------------------------------------------- the page

  // The page, filled in once from the site settings.
  const navHtml = (current) => site.nav.map((n) =>
    `<a href="${escHtml(n.href)}"${n.href === current ? ' aria-current="page"' : ''}>${escHtml(n.label)}</a>`).join('');
  const pageData = {
    site,
    title: site.name,
    wordmarkHtml: site.wordmark ? `${escHtml(site.wordmark.lead || '')}<em>${escHtml(site.wordmark.em || '')}</em>` : brandHtml(site),
    wordmarkLabel: site.wordmark?.label || `${site.name} home`,
    navHtml: navHtml('/petitions'),
    hasNav: site.nav.length > 0,
    footerHtml: site.footerLinks.map((l) => `<a href="${escHtml(l.href)}">${escHtml(l.label)}</a>`).join(' &middot; '),
    signin: { url: site.signin.url || '#', label: site.signin.label || 'Sign in' },
    hasSignin: !!site.signin.url,
  };
  let pageHtml = null;
  function page() {
    if (pageHtml === null || options.development) {
      pageHtml = render(fs.readFileSync(options.pageTemplate || path.join(WEB, "petitions.html"), "utf8"), pageData);
    }
    return pageHtml;
  }
  page(); // a bad template or setting fails at start-up

  // GET /petitions, /p/<slug>, /p/<slug>/collect: the same single page. With
  // page.accel set, nginx serves the file through an internal redirect.
  function servePage(req, res) {
    if (options.page && options.page.accel) {
      res.writeHead(200, { 'X-Accel-Redirect': options.page.accel, 'Content-Type': 'text/html; charset=utf-8' });
      return res.end();
    }
    const body = page();
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-cache',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    return res.end(req.method === 'HEAD' ? undefined : body);
  }

  // ---------------------------------------------------------------- start

  loadStore();
  prunePending();
  let timer = null;

  return {
    handle,
    // The hourly-ish clean-up of unconfirmed signatures. Call once when the
    // server is listening; stop() ends it and writes the store.
    start() {
      if (!timer) {
        timer = setInterval(prunePending, 6 * 3600000);
        timer.unref?.();
      }
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      saveStore();
    },
    adminList,
    adminSignatures,
    adminSetStatus,
    adminRemoveSignature,
    emailAccount,
    // The page with the site's words filled in, e.g. to write the file nginx
    // serves with page.accel.
    renderPage: () => page(),
    site,
    dir: DATA_DIR,
  };
}

module.exports = { createPetitions, DEFAULT_SITE };
