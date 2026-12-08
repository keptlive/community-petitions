"use strict";
// The page and the small template language that fills it in.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { render, escJs } = require("../lib/template");
const { startPetitions } = require("./helpers.cjs");

test("template: values, escaping, conditions, and a missing value is an error", () => {
  assert.equal(render("<b>{{a}}</b>", { a: "<x>&'\"" }), "<b>&lt;x&gt;&amp;&#39;&quot;</b>");
  assert.equal(render("'{{js:a}}'", { a: "it's </script>\n" }), "'it\\u0027s \\u003c/script\\u003e\\u000a'");
  assert.equal(render("{{jsh:a}}", { a: "<i>" }), escJs("&lt;i&gt;"));
  assert.equal(render("{{raw:a}}", { a: "<i>ok</i>" }), "<i>ok</i>");
  assert.equal(render("{{#if on}}yes{{else}}no{{/if}}", { on: 0 }), "no");
  assert.equal(render("{{#if s.on}}[{{#if s.in}}in{{/if}}]{{/if}}", { s: { on: 1, in: 1 } }), "[in]");
  assert.throws(() => render("{{missing}}", {}), /no value for "missing"/);
  assert.throws(() => render("{{#if a}}open", { a: 1 }), /without \{\{\/if\}\}/);
  assert.throws(() => render("{{toString}}", {}), /no value/, "no inherited properties");
});

test("the page is filled in: no placeholders left, the site's words in place", async (t) => {
  const app = await startPetitions(t);
  const { slug } = (await app.create()).json;
  assert.equal((await app.get("/p/no-such-petition")).status, 404);
  for (const route of ["/petitions", `/p/${slug}`, `/p/${slug}/collect`]) {
    const r = await app.get(route);
    assert.equal(r.status, 200, route);
    assert.match(r.headers.get("content-type"), /text\/html/);
    assert.ok(!r.text.includes("{{"), `${route}: no placeholders left`);
  }
  const page = (await app.get("/petitions")).text;
  assert.ok(page.includes("<title>Petitions — Riverton Community</title>"));
  assert.ok(page.includes(`var LS_ACCOUNT = 'riverton-account';`));
  assert.ok(page.includes('<a href="/petitions" aria-current="page">Petitions</a>'));
  assert.ok(page.includes('<a href="/account">Sign in</a>'));
  assert.ok(page.includes("No petitions yet. If something needs saying to the Town with names attached"));
  // Words of the site this code came from are kept out of the repository:
  // FORBIDDEN_WORDS="one,two" checks that the page carries none of them.
  const forbidden = (process.env.FORBIDDEN_WORDS || "").split(",").map((w) => w.trim().toLowerCase()).filter(Boolean);
  forbidden.forEach((w, i) => assert.ok(!page.toLowerCase().includes(w), `forbidden word #${i + 1} is in the page`));
});

test("the page through nginx: an internal redirect instead of the file", async (t) => {
  const app = await startPetitions(t, { page: { accel: "/_petitions" } });
  const r = await app.get("/petitions");
  assert.equal(r.headers.get("x-accel-redirect"), "/_petitions");
  assert.equal(r.text, "");
});

test("a site setting with HTML in it cannot break out of the page's script", async (t) => {
  const app = await startPetitions(t, {
    site: { name: "Riverton", storageKey: "x'</script><script>alert(1)</script>", authority: "<img src=x onerror=alert(1)>" },
  });
  const page = (await app.get("/petitions")).text;
  assert.ok(!page.includes("<script>alert(1)"));
  assert.ok(!page.includes("<img src=x"));
});

test("the shipped page has only known placeholders", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "web", "petitions.html"), "utf8");
  const tags = [...html.matchAll(/\{\{([^}]+)\}\}/g)].map((m) => m[1]);
  assert.ok(tags.length > 10);
  for (const tag of tags) assert.match(tag, /^(#if [a-z.A-Z]+|else|\/if|(js:|jsh:|raw:)?[a-zA-Z.]+)$/, tag);
});
