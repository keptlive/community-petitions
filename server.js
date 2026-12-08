#!/usr/bin/env node
"use strict";
// Community Petitions as its own small server.
//
//   node server.js --dev                 local trial on http://localhost:4890:
//                                        a test organizer at /dev, emails
//                                        printed here, data in ./dev-data
//   node server.js --config site.json    a real site (docs/deployment.md)
//
// Accounts come from Community Notify when the config has a "notify" section
// (sign-in by email, notifications by email or on the phone). Without one,
// people can read and sign petitions, but nobody can start one.
//
// Environment (overrides the config file):
//   PORT, HOST                 where to listen (default 127.0.0.1:4890)
//   PETITIONS_CONFIG           the config file, instead of --config
//   PETITIONS_DATA_DIR         the private data folder
//   PETITIONS_BASE_URL         the public origin, e.g. https://www.example.org
//   PETITIONS_TRUST_PROXY=1    take the visitor's address from X-Forwarded-For
//   PETITIONS_NOTIFY_MODULE    where community-notify is (default: the package)
//   MAILGUN_API_KEY            the email key, for the notify section's Mailgun
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { createPetitions } = require("./lib/petitions");

const ROOT = __dirname;
const FONTS = path.join(ROOT, "web", "fonts");
const DEV_DIR = path.join(ROOT, "dev-data");

// The preview account. Its token is public knowledge, so it exists only in
// the memory of a server started with --dev, and --dev runs only as a local
// trial: listening on loopback, with its data in ./dev-data.
const DEV_TOKEN = "dev-test-organizer-token";
const DEV_ACCOUNT = { name: "Test Organizer", email: "organizer@example.org", emailVerified: true, devices: [] };
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

function checkDev({ dev, host = "127.0.0.1", dir }) {
  if (!dev) return;
  if (!LOOPBACK.has(String(host)) || path.resolve(String(dir || "")) !== DEV_DIR) {
    throw new Error(
      "--dev is a local trial with a public test organizer: it listens only on loopback " +
        "(HOST 127.0.0.1, ::1 or localhost) and keeps its data in ./dev-data. " +
        "Unset HOST, PETITIONS_DATA_DIR and the config's dir, or run without --dev.",
    );
  }
}

function loadConfig(argv = process.argv.slice(2), env = process.env) {
  const dev = argv.includes("--dev");
  const i = argv.indexOf("--config");
  const file = i >= 0 ? argv[i + 1] : env.PETITIONS_CONFIG;
  let config = {};
  if (file) {
    try {
      config = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      throw new Error(`Could not read the config file ${file}: ${e.message}`);
    }
  }
  const port = Number(env.PORT || config.port || 4890);
  const host = env.HOST || config.host || "127.0.0.1";
  const dir = env.PETITIONS_DATA_DIR || config.dir || (dev ? path.join(ROOT, "dev-data") : null);
  const baseUrl = env.PETITIONS_BASE_URL || config.baseUrl || (dev ? `http://localhost:${port}` : null);
  if (!dir) throw new Error("Set the data folder: dir in the config file, or PETITIONS_DATA_DIR.");
  if (!baseUrl) throw new Error("Set the public address: baseUrl in the config file, or PETITIONS_BASE_URL.");
  const trustProxy = env.PETITIONS_TRUST_PROXY === "1" || config.trustProxy === true;
  checkDev({ dev, host, dir });
  return { config, dev, port, host, dir: path.resolve(dir), baseUrl, trustProxy };
}

// Member accounts, sign-in and notifications from Community Notify.
function createMembers({ config, dir, baseUrl, trustProxy, dev }, site) {
  if (!config.notify) return null;
  const name = process.env.PETITIONS_NOTIFY_MODULE || "community-notify";
  let createNotify;
  try {
    ({ createNotify } = require(name));
  } catch {
    throw new Error(
      `The config has a "notify" section, but the community-notify module was not found ("${name}"). ` +
        "Install it, or set PETITIONS_NOTIFY_MODULE to the folder it is in.",
    );
  }
  const settings = { ...config.notify };
  // The email key stays in the environment, not in the config file.
  if (settings.mail?.mailgun) settings.mail = { ...settings.mail, mailgun: { apiKey: process.env.MAILGUN_API_KEY, ...settings.mail.mailgun } };
  if (dev) {
    settings.development = true;
    if (!settings.mail) settings.mail = { console: true };
  }
  return createNotify({
    siteName: site.name || "Community Petitions",
    trustProxy,
    ...settings,
    dir: path.join(dir, "members"),
    baseUrl,
    // The key the petitions page reads, so one sign-in serves both.
    storageKey: site.storageKey || "petitions-account",
  });
}

// Without Community Notify, --dev still sends nothing: emails are printed.
function printedEmail(m) {
  console.log(`\n--- email to ${m.to}: ${m.subject}\n${m.text}\n---`);
  return true;
}

function createServer(opts) {
  const { dev, dir, baseUrl, trustProxy } = opts;
  checkDev(opts);
  const site = { ...(opts.config.site || {}) };
  const members = createMembers(opts, site);
  if (members && !site.signin?.url) site.signin = { label: "Sign in", ...site.signin, url: members.prefix + "?return=/petitions" };
  const announceTopic = opts.config.announceTopic || "petitions";

  const petitions = createPetitions({
    dir: path.join(dir, "petitions"),
    baseUrl,
    site,
    trustProxy,
    development: dev,
    getAccount: (token) => (dev && token === DEV_TOKEN ? DEV_ACCOUNT : members ? members.getAccount(token) : null),
    isAdmin: (token) => (dev && token === DEV_TOKEN) || (members ? members.isAdmin(token) : false),
    sendEmail: members ? (m) => members.sendEmail(m) : dev ? printedEmail : undefined,
    // The organizer: by their own choice of email or phone through Community
    // Notify; by email when the message is for email only (push: false).
    send: (token, m) =>
      dev && token === DEV_TOKEN
        ? printedEmail({ to: DEV_ACCOUNT.email, subject: m.email ? m.email.subject : m.title, text: m.email ? m.email.text : m.body })
        : !members || m.push === false
          ? petitions.emailAccount(token, m)
          : members.send(token, { title: m.title, body: m.body, url: m.url, tag: m.tag }),
    // A new petition, to everyone following the "petitions" topic (when the
    // notify config lists one).
    announce: members
      ? (m) =>
          (members.config().topics || []).some((t) => t.id === announceTopic)
            ? members.sendToTopic(announceTopic, { title: m.title, body: m.body, url: m.url, tag: m.tag }, { wait: false, idempotencyKey: m.tag })
            : null
      : undefined,
  });

  const fontsCss = fs.readFileSync(path.join(FONTS, "fonts.css"));
  const server = http.createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("X-Frame-Options", "DENY");
    try {
      if (members && (await members.handle(req, res))) return;
      if (await petitions.handle(req, res)) return;
      const route = (req.url || "/").split("?")[0];
      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Method not allowed");
      if (route === "/") return send(res, 302, "", { Location: "/petitions" });
      if (route === "/fonts/fonts.css") return send(res, 200, fontsCss, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public,max-age=86400" });
      const font = route.match(/^\/fonts\/([A-Za-z0-9-]+\.woff2)$/);
      if (font && fs.existsSync(path.join(FONTS, font[1])))
        return send(res, 200, fs.readFileSync(path.join(FONTS, font[1])), { "Content-Type": "font/woff2", "Cache-Control": "public,max-age=2592000" });
      if (route === "/healthz") return send(res, 200, JSON.stringify({ ok: true }), { "Content-Type": "application/json" });
      if (route === "/dev" && dev) {
        // Signs this browser in as the test organizer, the way a host's
        // sign-in would: the account id under the page's storage key.
        const key = JSON.stringify(petitions.site.storageKey);
        const acct = JSON.stringify(JSON.stringify({ accountId: DEV_TOKEN, name: DEV_ACCOUNT.name }));
        return send(res, 200, `<!doctype html><meta charset="utf-8"><title>Test organizer</title><script>localStorage.setItem(${key}, ${acct}.replace(/</g, ""));location.replace("/petitions");</script>`, { "Content-Type": "text/html; charset=utf-8" });
      }
      send(res, 404, "Not found");
    } catch (e) {
      console.error("community-petitions:", e);
      if (!res.headersSent) send(res, 500, "Something went wrong on our side.");
      else res.destroy();
    }
  });

  return {
    server,
    petitions,
    members,
    start() {
      members?.start();
      petitions.start();
    },
    stop() {
      petitions.stop();
      members?.stop();
    },
  };
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", ...headers });
  res.end(body);
}

if (require.main === module) {
  const opts = loadConfig();
  const app = createServer(opts);
  app.server.listen(opts.port, opts.host, () => {
    app.start();
    const where = `http://${opts.host === "0.0.0.0" ? "localhost" : opts.host}:${opts.port}`;
    console.log(`community-petitions listening on ${where}/petitions`);
    console.log(`Data folder: ${opts.dir}`);
    if (opts.dev) console.log(`Preview mode. Sign in as the test organizer: ${where}/dev`);
  });
  const stop = () => {
    app.stop();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

module.exports = { createServer, loadConfig, DEV_TOKEN, DEV_DIR };
