"use strict";
// The standalone server: --dev preview, fonts, health, and Community Notify
// as the account provider when it is installed next to this folder.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer, loadConfig, DEV_TOKEN, DEV_DIR } = require("../server.js");
const { PNG, quiet } = require("./helpers.cjs");

async function start(t, opts) {
  const app = createServer(opts);
  await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
  app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(() => {
    app.stop();
    app.server.closeAllConnections?.();
    app.server.close();
  });
  const get = (route, headers = {}) => fetch(base + route, { headers, redirect: "manual" });
  const post = (route, body, headers = {}) =>
    fetch(base + route, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { app, base, get, post };
}

function tmpdir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cp-server-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("config: --dev fills in a data folder and an address; a real site must set both", () => {
  const dev = loadConfig(["--dev"], {});
  assert.equal(dev.dev, true);
  assert.equal(dev.port, 4890);
  assert.equal(dev.baseUrl, "http://localhost:4890");
  assert.ok(dev.dir.endsWith("dev-data"));
  assert.throws(() => loadConfig([], {}), /data folder/);
  assert.throws(() => loadConfig([], { PETITIONS_DATA_DIR: "/tmp/x" }), /public address/);
  const env = loadConfig([], { PETITIONS_DATA_DIR: "/tmp/x", PETITIONS_BASE_URL: "https://www.example.org", PORT: "5000", PETITIONS_TRUST_PROXY: "1" });
  assert.equal(env.port, 5000);
  assert.equal(env.trustProxy, true);
});

test("--dev runs only on loopback with ./dev-data: its test organizer is public knowledge", (t) => {
  for (const host of ["127.0.0.1", "::1", "localhost"]) assert.equal(loadConfig(["--dev"], { HOST: host }).host, host);
  assert.throws(() => loadConfig(["--dev"], { HOST: "0.0.0.0" }), /only on loopback/);
  assert.throws(() => loadConfig(["--dev"], { HOST: "192.0.2.10" }), /only on loopback/);
  assert.throws(() => loadConfig(["--dev"], { PETITIONS_DATA_DIR: "/var/lib/petitions" }), /dev-data/);
  const file = path.join(tmpdir(t), "site.json");
  fs.writeFileSync(file, JSON.stringify({ dir: "/var/lib/petitions" }));
  assert.throws(() => loadConfig(["--dev", "--config", file], {}), /dev-data/);
  // Called directly, the same rule.
  assert.throws(() => createServer({ config: {}, dev: true, dir: tmpdir(t), baseUrl: "http://localhost:4890" }), /dev-data/);
  assert.throws(() => createServer({ config: {}, dev: true, host: "0.0.0.0", dir: DEV_DIR, baseUrl: "http://localhost:4890" }), /loopback/);
});

test("dev preview: the page, fonts, health, and the test organizer can start a petition", { skip: fs.existsSync(DEV_DIR) && "./dev-data exists (someone's local trial): not touching it" }, async (t) => {
  const dir = DEV_DIR;
  t.after(() => fs.rmSync(DEV_DIR, { recursive: true, force: true }));
  const log = console.log;
  console.log = () => {};
  t.after(() => (console.log = log));
  const s = await start(t, { config: {}, dev: true, dir, baseUrl: "http://localhost:4890", trustProxy: false });
  assert.equal((await s.get("/")).headers.get("location"), "/petitions");
  const page = await s.get("/petitions");
  assert.equal(page.status, 200);
  assert.ok(!(await page.text()).includes("{{"));
  const css = await s.get("/fonts/fonts.css");
  assert.match(await css.text(), /@font-face/);
  assert.equal((await s.get("/fonts/Inter.woff2")).headers.get("content-type"), "font/woff2");
  assert.equal((await s.get("/fonts/../server.js")).status, 404);
  assert.deepEqual(await (await s.get("/healthz")).json(), { ok: true });
  const dev = await (await s.get("/dev")).text();
  assert.ok(dev.includes(DEV_TOKEN), "the preview page stores the test organizer");
  const r = await s.post("/public/petition-create", {
    accountId: DEV_TOKEN,
    title: "A bench at the bus stop",
    target: "the Town Board",
    body: "We ask the Town to put a bench at the Main Street bus stop for people who wait there.",
  });
  assert.equal(r.status, 200);
  const { slug } = await r.json();
  const signed = await s.post("/public/petition-sign", { slug, name: "Sam Signer", address: "1 Example Lane", signature: PNG });
  assert.equal(signed.status, 200);
  // The data stays in the folder given, petitions in their own sub-folder.
  assert.ok(fs.existsSync(path.join(dir, "petitions", "petitions.json")));
});

test("not in --dev: the test organizer does not exist and /dev is not there", async (t) => {
  const dir = tmpdir(t);
  const s = await start(t, { config: {}, dev: false, dir, baseUrl: "https://www.example.org", trustProxy: false });
  assert.equal((await s.get("/dev")).status, 404);
  const r = await s.post("/public/petition-create", {
    accountId: DEV_TOKEN,
    title: "A bench at the bus stop",
    target: "the Town Board",
    body: "We ask the Town to put a bench at the Main Street bus stop for people who wait there.",
  });
  assert.equal(r.status, 403);
});

// Community Notify, when it sits next to this folder (or is installed).
let notifyPath = null;
for (const p of [process.env.PETITIONS_NOTIFY_MODULE, path.join(__dirname, "..", "..", "community-notify"), "community-notify"]) {
  if (!p) continue;
  try {
    require.resolve(p);
    notifyPath = p;
    break;
  } catch {}
}

test("with Community Notify: sign up by email, start a petition, the organizer is told", { skip: !notifyPath && "community-notify is not installed" }, async (t) => {
  const dir = tmpdir(t);
  process.env.PETITIONS_NOTIFY_MODULE = notifyPath;
  const mails = [];
  const s = await start(t, {
    config: {
      site: { name: "Riverton Community", storageKey: "riverton-account" },
      notify: {
        admins: ["clerk@example.org"],
        topics: [{ id: "petitions", name: "New petitions" }],
        mail: { send: async (m) => (mails.push(m), true) },
        log: quiet,
      },
    },
    dev: false,
    dir,
    baseUrl: "https://www.example.org",
    trustProxy: false,
  });
  const P = s.app.members.prefix;
  // The petitions page signs in through the module's account page.
  const page = await (await s.get("/petitions")).text();
  assert.ok(page.includes(`href="${P}?return=/petitions"`));
  assert.ok(page.includes("var LS_ACCOUNT = 'riverton-account';"));
  // Sign up the way a person would: email, then the six-digit code.
  async function signup(email, name) {
    const before = mails.length;
    const r = await s.post(P + "api/signin", { email, name }, { Origin: "https://www.example.org" });
    const answer = await r.json();
    assert.equal(r.status, 200, JSON.stringify(answer));
    const { id } = answer;
    const code = /(\d{3}) (\d{3})/.exec(mails[before].text);
    const done = await s.post(P + "api/signin-complete", { id, code: code[1] + code[2] }, { Origin: "https://www.example.org" });
    assert.equal(done.status, 200);
    return (await done.json()).accountId;
  }
  const olive = await signup("olive@example.org", "Olive Organizer");
  const clerk = await signup("clerk@example.org", "Town Clerk");
  const r = await s.post("/public/petition-create", {
    accountId: olive,
    title: "A bench at the bus stop",
    target: "the Town Board",
    body: "We ask the Town to put a bench at the Main Street bus stop for people who wait there.",
  });
  assert.equal(r.status, 200);
  const { slug } = await r.json();
  const before = mails.length;
  const signed = await s.post("/public/petition-sign", { slug, name: "Sam Signer", address: "1 Example Lane", signature: PNG, email: "sam@example.org" });
  assert.equal(signed.status, 200);
  await new Promise((done) => setTimeout(done, 100));
  const after = mails.slice(before);
  assert.ok(after.some((m) => m.to === "sam@example.org" && /^You signed/.test(m.subject)), "the receipt went through Notify's email");
  assert.ok(after.some((m) => m.to === "olive@example.org"), "the organizer was told (by email: no phone on the account)");
  // Notify's administrators administer petitions too.
  const list = await s.get("/public/petition-admin/list", { Authorization: "Bearer " + clerk });
  assert.equal(list.status, 200);
  assert.equal((await list.json()).petitions.length, 1);
  assert.equal((await s.get("/public/petition-admin/list", { Authorization: "Bearer " + olive })).status, 403);
  assert.equal((await s.get("/public/petition-admin/list?account=" + clerk)).status, 403, "never from the address");
});

test("the example config is valid and renders the page", (t) => {
  const dir = tmpdir(t);
  const out = path.join(dir, "page.html");
  const { execFileSync } = require("node:child_process");
  execFileSync(process.execPath, [path.join(__dirname, "..", "bin", "render-page.js"), "--config", path.join(__dirname, "..", "examples", "config.example.json"), "--out", out], { stdio: "pipe" });
  const page = fs.readFileSync(out, "utf8");
  assert.ok(!page.includes("{{"));
  assert.ok(page.includes("Riverton"));
  assert.ok(page.includes("not a Town filing"));
});
