#!/usr/bin/env node
"use strict";
// Writes the petitions page with a site's settings filled in, for a site
// where nginx serves the page (page.accel in docs/integration.md).
//
//   node bin/render-page.js --config site.json [--out petitions.html]
//
// The config file is the standalone server's (its "site" section is used),
// or a file holding just the site settings.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createPetitions } = require("../lib/petitions");

const argv = process.argv.slice(2);
const arg = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const file = arg("--config");
if (!file) {
  console.error("usage: node bin/render-page.js --config site.json [--out petitions.html]");
  process.exit(2);
}
const config = JSON.parse(fs.readFileSync(file, "utf8"));
const site = config.site || config;
// Rendering touches no petition data: a throwaway folder is enough.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "petitions-render-"));
try {
  const page = createPetitions({ dir, baseUrl: config.baseUrl || "https://example.invalid", site, log: { log() {} } }).renderPage();
  const out = arg("--out");
  if (out) {
    fs.writeFileSync(out, page);
    console.error(`wrote ${out} (${page.length} bytes)`);
  } else process.stdout.write(page);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
