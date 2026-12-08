"use strict";
// Shared test setup: a real HTTP server around createPetitions, in a fresh
// temporary folder, with a pretend host: three accounts, an administrator,
// and outboxes for email, notes to organizers and announcements.
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createPetitions } = require("../index");

// A 1x1 PNG: the smallest drawn signature the server accepts.
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const ACCOUNTS = {
  "organizer-token-0001": { name: "Olive Organizer", email: "olive@example.org", emailVerified: true },
  "unconfirmed-token-02": { name: "Uma Unconfirmed", email: "uma@example.org", emailVerified: false },
  "collector-token-0003": { name: "Cal Collector", email: "cal@example.org", emailVerified: true },
  "admin-token-00000004": { name: "Ada Admin", email: "ada@example.org", emailVerified: true },
};

const quiet = { log() {}, warn() {}, error() {} };

async function startPetitions(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cp-test-"));
  const server = http.createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const mails = [];
  const sent = [];
  const announced = [];
  const petitions = createPetitions({
    dir: path.join(dir, "data"),
    baseUrl: base,
    site: {
      name: "Riverton Community",
      place: "Riverton",
      authority: "the Town",
      nav: [{ label: "Calendar", href: "/" }, { label: "Petitions", href: "/petitions" }],
      signin: { url: "/account", label: "Sign in" },
      storageKey: "riverton-account",
    },
    getAccount: (token) => ACCOUNTS[token] || null,
    isAdmin: (token) => token === "admin-token-00000004",
    sendEmail: async (m) => (mails.push(m), true),
    send: async (token, m) => (sent.push({ token, ...m }), true),
    announce: async (m) => (announced.push(m), true),
    log: quiet,
    ...options,
  });
  server.on("request", async (req, res) => {
    if (!(await petitions.handle(req, res))) {
      res.writeHead(404);
      res.end("not here");
    }
  });
  t.after(() => {
    petitions.stop();
    server.closeAllConnections?.();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function call(method, route, body, { token, headers = {} } = {}) {
    const h = { ...headers };
    if (token) h.Authorization = "Bearer " + token;
    if (body !== undefined) h["Content-Type"] = "application/json";
    const res = await fetch(base + route, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, headers: res.headers, text, json };
  }
  // Work that the routes leave for setImmediate (emails, notes).
  const settle = () => new Promise((r) => setTimeout(r, 30));

  const app = {
    base,
    dir: path.join(dir, "data"),
    petitions,
    mails,
    sent,
    announced,
    settle,
    get: (route, opts) => call("GET", route, undefined, opts),
    post: (route, body, opts) => call("POST", route, body, opts),
    async create(fields = {}, token = "organizer-token-0001") {
      const r = await app.post("/public/petition-create", {
        accountId: token,
        title: "Plow the Main Street sidewalk",
        target: "the Town Board",
        body: "We ask the Town to clear the Main Street sidewalk before the first train on snow days.",
        goal: 50,
        ...fields,
      });
      return r;
    },
    sign(slug, fields = {}) {
      return app.post("/public/petition-sign", {
        slug,
        name: "Sam Signer",
        address: "1 Example Lane",
        signature: PNG,
        ...fields,
      });
    },
  };
  return app;
}

module.exports = { startPetitions, ACCOUNTS, PNG, quiet };
