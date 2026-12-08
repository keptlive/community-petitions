"use strict";
// The organizer's edits, the export, paper sheets and their redacted copies.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startPetitions } = require("./helpers.cjs");

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ORGANIZER = "organizer-token-0001";

async function upload(app, slug, bytes, { token = ORGANIZER, type = "image/png", name = "sheet.png" } = {}) {
  const form = new FormData();
  form.append("slug", slug);
  form.append("accountId", token);
  form.append("count", "3");
  form.append("file", new Blob([bytes], { type }), name);
  const r = await fetch(app.base + "/public/petition-sheet-upload", { method: "POST", body: form });
  return { status: r.status, json: await r.json().catch(() => null) };
}

test("the petition text: only the organizer edits it, and it is frozen once someone signs", async (t) => {
  const app = await startPetitions(t);
  const { slug } = (await app.create()).json;
  const id = (await app.get(`/public/petition?slug=${slug}`, { token: ORGANIZER })).json.id;
  const text = "We ask the Town to clear the Main Street sidewalk before seven on every snow day, all winter.";
  assert.equal((await app.post("/public/petition-update", { id, accountId: "collector-token-0003", body: text })).status, 403);
  assert.equal((await app.post("/public/petition-update", { id, body: text })).status, 403, "no account, no edit");
  assert.equal((await app.post("/public/petition-update", { id, accountId: ORGANIZER, body: text })).status, 200);
  await app.sign(slug);
  const late = await app.post("/public/petition-update", { id, accountId: ORGANIZER, body: text + " Also Elm Street." });
  assert.equal(late.status, 400);
  assert.match(late.json.error, /signed those exact words/);
  assert.equal((await app.get(`/public/petition?slug=${slug}`)).json.body, text);
  // An update is still possible after signatures.
  assert.equal((await app.post("/public/petition-update", { id, accountId: ORGANIZER, update: "We meet the Board on Monday." })).status, 200);
});

test("the organizer's removal of a signature records who, without their account id", async (t) => {
  const app = await startPetitions(t);
  const { slug } = (await app.create()).json;
  await app.sign(slug);
  const owner = (await app.get(`/public/petition?slug=${slug}`, { token: ORGANIZER })).json;
  const store = () => JSON.parse(fs.readFileSync(path.join(app.dir, "petitions.json"), "utf8"));
  const sigId = store().signatures[owner.id][0].id;
  const r = await app.post("/public/petition-update", { id: owner.id, accountId: ORGANIZER, removeSignature: sigId, removeReason: "duplicate" });
  assert.equal(r.status, 200);
  const rec = store().signatures[owner.id][0];
  assert.equal(rec.removed, true);
  assert.equal(rec.removedBy, "olive@example.org");
  assert.ok(!JSON.stringify(rec).includes(ORGANIZER));
});

test("the export: spreadsheet formulas typed by signers stay text", async (t) => {
  const app = await startPetitions(t);
  const { slug } = (await app.create()).json;
  assert.equal((await app.sign(slug, { name: "=HYPERLINK(\"http://x.test\") Sam", address: "+1 Example Lane", comment: "@SUM(A1)" })).status, 200);
  const id = (await app.get(`/public/petition?slug=${slug}`, { token: ORGANIZER })).json.id;
  const csv = await app.get(`/public/petition-export?p=${id}`, { token: ORGANIZER });
  assert.equal(csv.status, 200);
  const row = csv.text.split("\r\n")[1];
  assert.ok(row.startsWith('"\'=HYPERLINK(""http://x.test"") Sam"'), row);
  assert.ok(row.includes('"\'+1 Example Lane"'), row);
  assert.ok(row.includes('"\'@SUM(A1)"'), row);
});

test("paper sheets: photos or PDFs only, 12 MB at most, from the organizer or a collector", async (t) => {
  const app = await startPetitions(t);
  const { slug } = (await app.create()).json;
  const png = Buffer.concat([PNG_HEAD, Buffer.alloc(2000)]);
  assert.equal((await upload(app, slug, png, { token: "unconfirmed-token-02" })).status, 403);
  assert.equal((await upload(app, slug, Buffer.from("name,address\nSam,1 Example Lane\n"), { type: "text/csv", name: "x.csv" })).status, 400);
  assert.equal((await upload(app, slug, Buffer.concat([PNG_HEAD, Buffer.alloc(12 * 1024 * 1024)]))).status, 413, "just over 12 MB");
  assert.equal((await upload(app, slug, Buffer.concat([PNG_HEAD, Buffer.alloc(14 * 1024 * 1024)]))).status, 413, "refused before reading");
  const ok = await upload(app, slug, png);
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  const files = fs.readdirSync(path.join(app.dir, "uploads"), { recursive: true }).filter((f) => f.endsWith(".png"));
  assert.equal(files.length, 1);
  assert.equal(fs.statSync(path.join(app.dir, "uploads", files[0])).mode & 0o777, 0o600);
});

test("a redacted copy: up to 8 MB of PNG (more than a JSON body's 2 MB), written 0600", async (t) => {
  const app = await startPetitions(t);
  const { slug } = (await app.create()).json;
  assert.equal((await upload(app, slug, Buffer.concat([PNG_HEAD, Buffer.alloc(2000)]))).status, 200);
  const owner = (await app.get(`/public/petition?slug=${slug}`, { token: ORGANIZER })).json;
  const s = owner.admin.sheets[0].id;
  const image = (n) => "data:image/png;base64," + Buffer.concat([PNG_HEAD, Buffer.alloc(n)]).toString("base64");
  const big = await app.post("/public/petition-sheet-publish", { p: owner.id, s, image: image(3 * 1024 * 1024), boxes: 2, accountId: ORGANIZER });
  assert.equal(big.status, 200, JSON.stringify(big.json));
  const pub = fs.readdirSync(path.join(app.dir, "uploads", owner.id)).find((f) => f.endsWith("-public.png"));
  assert.ok(pub, "the public copy");
  assert.equal(fs.statSync(path.join(app.dir, "uploads", owner.id, pub)).mode & 0o777, 0o600);
  const tooBig = await app.post("/public/petition-sheet-publish", { p: owner.id, s, image: image(9 * 1024 * 1024), boxes: 2, accountId: ORGANIZER });
  assert.equal(tooBig.status, 413);
  const unboxed = await app.post("/public/petition-sheet-publish", { p: owner.id, s, image: image(100), boxes: 0, accountId: ORGANIZER });
  assert.equal(unboxed.status, 400);
});
