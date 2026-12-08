"use strict";
// Community Petitions as a module: mount it in any Node http server.
//
//   const { createPetitions } = require("community-petitions");
//   const petitions = createPetitions({ dir, baseUrl, getAccount, isAdmin, sendEmail, send });
//   http.createServer(async (req, res) => {
//     if (await petitions.handle(req, res)) return;
//     ...
//   });
//
// See docs/integration.md for every option.
const { createPetitions, DEFAULT_SITE } = require("./lib/petitions");
const { render, escHtml, escJs } = require("./lib/template");

module.exports = { createPetitions, DEFAULT_SITE, render, escHtml, escJs };
