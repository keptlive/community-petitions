"use strict";
// The module inside a pretend host: start, sign, organize, administer.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startPetitions, PNG } = require("./helpers.cjs");

test("starting a petition needs an account with a confirmed email", async (t) => {
  const app = await startPetitions(t);
  assert.equal((await app.create({}, "")).status, 403, "no account");
  assert.equal((await app.create({}, "unconfirmed-token-02")).status, 403, "email not confirmed");
  assert.equal((await app.create({ title: "short" })).status, 400, "title too short");
  assert.equal((await app.create({ target: "" })).status, 400, "no recipient");
  const r = await app.create();
  assert.equal(r.status, 200, r.text);
  assert.match(r.json.slug, /^plow-the-main-street-sidewalk/);
  assert.equal(r.json.url, `${app.base}/p/${r.json.slug}`);
  assert.ok(r.json.inviteUrl.startsWith(r.json.url + "?join="));
});

test("a new petition is announced through the host, without the organizer", async (t) => {
  const app = await startPetitions(t);
  const r = await app.create({ summary: "Clear walks on snow days." });
  await app.settle();
  assert.equal(app.announced.length, 1);
  const a = app.announced[0];
  assert.equal(a.title, "New petition: Plow the Main Street sidewalk");
  assert.equal(a.url, r.json.url);
  assert.equal(a.exclude, "organizer-token-0001");
  assert.equal(a.email.subject, "New petition: Plow the Main Street sidewalk");
  assert.ok(a.chat.includes(r.json.url));
});

test("the host's settings can pause new petitions and announcements", async (t) => {
  const off = new Set(["petitions", "notifyPetitions"]);
  const app = await startPetitions(t, { setting: (name) => (off.has(name) ? false : undefined) });
  const r = await app.create();
  assert.equal(r.status, 403);
  assert.match(r.json.error, /paused/);
  const list = await app.get("/public/petitions");
  assert.equal(list.json.paused, true);
});

test("signing: name, address and a drawn signature; the count goes up; a receipt is sent", async (t) => {
  const app = await startPetitions(t);
  const { slug } = (await app.create()).json;
  assert.equal((await app.sign(slug, { name: "Sam" })).status, 400, "a full name is needed");
  assert.equal((await app.sign(slug, { address: "" })).status, 400, "an address is needed");
  assert.equal((await app.sign(slug, { signature: "" })).status, 400, "a signature is needed");
  assert.equal((await app.sign(slug, { signature: "data:image/png;base64,AAAA" })).status, 400, "not a PNG");
  const r = await app.sign(slug, { email: "sam@example.org" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.counts.total, 1);
  await app.settle();
  const receipt = app.mails.find((m) => m.to === "sam@example.org");
  assert.ok(receipt, "a receipt went to the signer");
  assert.match(receipt.subject, /^You signed: /);
  assert.ok(receipt.html.includes("Riverton Community"), "in the module's own email design");
  // The same person again is not a second signature.
  const again = await app.sign(slug, { email: "sam@example.org" });
  assert.equal(again.json.already, true);
  // Only the public view: no address or email of anyone.
  const view = await app.get(`/public/petition?slug=${slug}`);
  assert.equal(view.status, 200);
  assert.ok(!view.text.includes("1 Example Lane"));
  assert.ok(!view.text.includes("sam@example.org"));
});

test("the organizer hears about signatures through the host's send, at most every six hours", async (t) => {
  const app = await startPetitions(t);
  const { slug } = (await app.create()).json;
  await app.sign(slug);
  await app.sign(slug, { name: "Pat Person", address: "2 Example Lane" });
  await app.settle();
  const notes = app.sent.filter((s) => s.tag && s.tag.startsWith("po-"));
  assert.equal(notes.length, 1, "one note, not one per signature");
  assert.equal(notes[0].token, "organizer-token-0001");
  assert.equal(notes[0].title, "1 signature on your petition");
  assert.ok(notes[0].email.html.includes("Open your petition"));
});

test("without a host send, organizer notes go by email to the account's confirmed address", async (t) => {
  const app = await startPetitions(t, { send: undefined });
  const { slug } = (await app.create()).json;
  await app.sign(slug);
  await app.settle();
  const note = app.mails.find((m) => m.to === "olive@example.org");
  assert.ok(note, "the organizer got an email");
  assert.match(note.subject, /1 signature on/);
  assert.ok(note.text.includes(`Riverton Community · ${app.base}`));
});

test("the organizer's tools and the signer export are for the organizer only", async (t) => {
  const app = await startPetitions(t);
  const { slug } = (await app.create()).json;
  await app.sign(slug, { email: "sam@example.org" });
  const owner = await app.get(`/public/petition?slug=${slug}`, { token: "organizer-token-0001" });
  assert.ok(owner.json.admin, "organizer tools");
  assert.ok(owner.json.admin.inviteUrl, "the collector invitation");
  const other = await app.get(`/public/petition?slug=${slug}`, { token: "collector-token-0003" });
  assert.equal(other.json.admin, undefined);
  assert.ok(!other.text.includes("1 Example Lane"));
  const id = owner.json.id;
  assert.ok(id, "the petition id");
  const csv = await app.get(`/public/petition-export?p=${id}`, { token: "organizer-token-0001" });
  assert.equal(csv.status, 200);
  assert.ok(csv.text.includes("1 Example Lane"), "the export has the addresses");
  assert.equal((await app.get(`/public/petition-export?p=${id}`, { token: "collector-token-0003" })).status, 403);
  assert.equal((await app.get(`/public/petition-export?p=${id}`)).status, 403);
  // The account id in the query string works too (the page sends it there).
  const viaQuery = await app.get(`/public/petition?slug=${slug}&account=organizer-token-0001`);
  assert.ok(viaQuery.json.admin);
});

test("a host's account cookie identifies the viewer", async (t) => {
  const app = await startPetitions(t, { accountCookie: "site_acct" });
  const { slug } = (await app.create()).json;
  const r = await app.get(`/public/petition?slug=${slug}`, { headers: { Cookie: "other=1; site_acct=organizer-token-0001" } });
  assert.ok(r.json.admin);
});

test("administrator routes: Bearer or body token only, never a cookie", async (t) => {
  const app = await startPetitions(t, { accountCookie: "site_acct" });
  const { slug } = (await app.create()).json;
  await app.sign(slug);
  assert.equal((await app.get("/public/petition-admin/list")).status, 403);
  assert.equal((await app.get("/public/petition-admin/list", { token: "organizer-token-0001" })).status, 403);
  assert.equal((await app.get("/public/petition-admin/list", { headers: { Cookie: "site_acct=admin-token-00000004" } })).status, 403, "a cookie is not enough");
  assert.equal((await app.get("/public/petition-admin/list?account=admin-token-00000004")).status, 403, "nor the address");
  const list = await app.get("/public/petition-admin/list", { token: "admin-token-00000004" });
  assert.equal(list.status, 200);
  assert.equal(list.json.petitions.length, 1);
  const id = list.json.petitions[0].id;
  const signers = await app.get(`/public/petition-admin/signers?id=${id}`, { token: "admin-token-00000004" });
  assert.equal(signers.json.signers.length, 1);
  const sigId = signers.json.signers[0].id;
  const removed = await app.post("/public/petition-admin/remove-signature", { id, sigId, reason: "asked" }, { token: "admin-token-00000004" });
  assert.equal(removed.status, 200);
  assert.equal(removed.json.counts.total, 0);
  const closed = await app.post("/public/petition-admin/status", { id, status: "closed", accountId: "admin-token-00000004" });
  assert.equal(closed.status, 200);
  assert.equal(closed.json.status, "closed");
  assert.equal((await app.sign(slug, { name: "Late Signer" })).status, 400, "closed petitions take no signatures");
  // The erased record keeps no name; the drawing is deleted.
  const stored = JSON.parse(fs.readFileSync(path.join(app.dir, "petitions.json"), "utf8"));
  const rec = stored.signatures[id][0];
  assert.equal(rec.name, "");
  assert.equal(rec.erased, true);
  assert.equal(rec.address, undefined);
  // Who erased it: the administrator's email, no part of their account id.
  assert.equal(rec.removedBy, "admin:ada@example.org");
  assert.ok(!JSON.stringify(stored).includes("admin-to"));
});

test("a host with its own admin page turns the administrator routes off", async (t) => {
  const app = await startPetitions(t, { adminRoutes: false });
  await app.create();
  for (const r of [
    await app.get("/public/petition-admin/list", { token: "admin-token-00000004" }),
    await app.post("/public/petition-admin/status", { id: "x", status: "closed" }, { token: "admin-token-00000004" }),
  ]) assert.equal(r.status, 404);
  // The host's own admin page still has the functions.
  assert.equal(app.petitions.adminList().length, 1);
});

test("private files: the store and the secrets are readable by the owner only", async (t) => {
  const app = await startPetitions(t);
  const { slug } = (await app.create()).json;
  await app.sign(slug);
  for (const f of ["petitions.json", "ip-salt", "link-secret"]) {
    const mode = fs.statSync(path.join(app.dir, f)).mode & 0o777;
    assert.equal(mode, 0o600, `${f} is 0600`);
  }
  // Addresses are not stored as IPs.
  const raw = fs.readFileSync(path.join(app.dir, "petitions.json"), "utf8");
  assert.ok(!raw.includes("127.0.0.1"));
});

test("the paper sheet prints with the site's legal notice", async (t) => {
  const app = await startPetitions(t, { site: { name: "Riverton Community", legal: { paper: "Not a Riverton ballot petition." } } });
  const { slug } = (await app.create()).json;
  const r = await app.get(`/p/${slug}/print`);
  assert.equal(r.status, 200);
  assert.ok(r.text.includes("Not a Riverton ballot petition."));
  assert.ok(r.text.includes("Plow the Main Street sidewalk"));
});

test("a bad body is a 400, not a crash", async (t) => {
  const app = await startPetitions(t);
  for (const body of [null, [], "text", 5]) {
    const r = await app.post("/public/petition-sign", body);
    assert.ok(r.status >= 400 && r.status < 500, `${JSON.stringify(body)} -> ${r.status}`);
  }
});

test("other paths are left to the host", async (t) => {
  const app = await startPetitions(t);
  assert.equal((await app.get("/")).text, "not here");
  assert.equal((await app.get("/public/other")).text, "not here");
  assert.ok(PNG.startsWith("data:image/png"));
});
