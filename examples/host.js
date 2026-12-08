"use strict";
// The smallest host: petitions inside your own Node server, with accounts
// from a file. Replace the accounts and the email with your site's own.
//
//   node examples/host.js   ->   http://localhost:4891/petitions
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { createPetitions } = require("..");

// token -> { name, email, emailVerified }. A real site has sign-in.
const accounts = { "example-organizer-token": { name: "Example Organizer", email: "organizer@example.org", emailVerified: true } };

const petitions = createPetitions({
  dir: path.join(__dirname, "..", "dev-data", "host-example"),
  baseUrl: "http://localhost:4891",
  site: { name: "Riverton Community", place: "Riverton", authority: "the Town", storageKey: "riverton-account" },
  getAccount: (token) => accounts[token] || null,
  isAdmin: () => false,
  // Print instead of sending.
  sendEmail: async (m) => (console.log(`email to ${m.to}: ${m.subject}`), true),
});

const fonts = path.join(__dirname, "..", "web", "fonts");
http
  .createServer(async (req, res) => {
    if (await petitions.handle(req, res)) return;
    const font = (req.url || "").match(/^\/fonts\/([A-Za-z0-9-]+\.(woff2|css))$/);
    if (font && fs.existsSync(path.join(fonts, font[1]))) {
      res.writeHead(200, { "Content-Type": font[2] === "css" ? "text/css" : "font/woff2" });
      return res.end(fs.readFileSync(path.join(fonts, font[1])));
    }
    res.writeHead(404);
    res.end("Not found");
  })
  .listen(4891, "127.0.0.1", () => {
    petitions.start();
    console.log("http://localhost:4891/petitions");
    console.log('Sign in: in the browser console, localStorage.setItem("riverton-account", JSON.stringify({ accountId: "example-organizer-token" }))');
  });
