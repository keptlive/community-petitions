"use strict";
// Server-rendered pieces: the small confirmation pages and the HTML emails.
// A host application can hand in its own pageShell and emailShell so these
// look like the rest of its site (Community Forum does); the defaults below
// are the same design.

const { escHtml } = require("./template");

// Strip control characters; the single-line variant also collapses spaces.
function cleanText(s, max, singleLine) {
  let out = String(s || "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ");
  if (singleLine) out = out.replace(/\s+/g, " ");
  return out.trim().slice(0, max).trim();
}

// "Riverton <em>Community Forum</em>" when the brand has two parts.
function brandHtml(site, tag = "em") {
  const b = site.brand || {};
  if (b.lead || b.em) return `${escHtml(b.lead || "")}${b.lead && b.em ? " " : ""}${b.em ? `<${tag}>${escHtml(b.em)}</${tag}>` : ""}`;
  return escHtml(site.name);
}

function makePageShell(site, baseUrl) {
  const home = site.homeUrl || baseUrl + "/petitions";
  const homeLabel = site.homeLabel || "Back to the petitions";
  return function pageShell(title, bodyHtml) {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} — ${escHtml(site.name)}</title>
<link href="/fonts/fonts.css" rel="stylesheet">
<style>
*,*::before,*::after{margin:0;padding:0;box-sizing:border-box}
:root{--green:#3b6b4a;--green-dark:#2d5439;--green-soft:rgba(76,132,96,0.12);--ink:#1a1a2e;--muted:#666;--faint:#999}
body{font-family:"Inter",system-ui,sans-serif;color:var(--ink);min-height:100vh;
  background:linear-gradient(135deg,#f8f6f0 0%,#e8e4da 50%,#d4e4d9 100%);background-attachment:fixed;
  display:flex;align-items:flex-start;justify-content:center;padding:10vh 1.1rem 4rem}
.card{background:rgba(255,255,255,0.82);backdrop-filter:blur(10px);border:1px solid rgba(255,255,255,0.9);
  border-radius:18px;padding:2rem 1.8rem;max-width:28rem;width:100%;box-shadow:0 10px 40px rgba(26,26,46,0.1);
  text-align:center;animation:rise .35s cubic-bezier(.22,1,.36,1) both}
.brand{font-family:"DM Serif Display",serif;font-size:1.05rem;color:var(--green-dark);margin-bottom:1.3rem}
.icon{font-size:2.6rem;line-height:1;margin-bottom:0.8rem;display:inline-block;animation:pop .5s cubic-bezier(.22,1,.36,1) .1s both}
h1{font-family:"DM Serif Display",serif;font-weight:400;font-size:1.55rem;margin-bottom:0.6rem}
p{font-size:0.95rem;line-height:1.65;color:#444}
blockquote{margin:0.9rem 0;padding:0.7rem 0.95rem;background:#f4f2ec;border-radius:10px;font-size:0.92rem;line-height:1.55;color:#3a3a3a;text-align:left}
.btn{display:inline-flex;align-items:center;justify-content:center;padding:0.6rem 1.2rem;border-radius:10px;
  font-size:0.92rem;font-weight:600;font-family:inherit;cursor:pointer;border:1.5px solid var(--green);
  background:#fff;color:var(--green);margin:0.25rem 0.25rem 0 0;text-decoration:none;
  transition:transform .18s cubic-bezier(.22,1,.36,1),box-shadow .18s ease,background-color .18s ease,color .18s ease}
.btn:hover{transform:translateY(-1px);box-shadow:0 4px 14px rgba(59,107,74,0.22)}
.btn:active{transform:scale(.96)}
.btn.primary{background:var(--green);color:#fff}
.home{display:inline-block;margin-top:1.5rem;color:var(--green);font-weight:600;font-size:0.88rem;text-decoration:none}
.home:hover{text-decoration:underline;text-underline-offset:3px}
.note{font-size:0.8rem;color:var(--faint);margin-top:1rem}
@keyframes rise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
@keyframes pop{0%{opacity:0;transform:scale(.4)}62%{transform:scale(1.12)}100%{opacity:1;transform:scale(1)}}
@media (prefers-reduced-motion:reduce){*{animation-duration:.001s!important;transition-duration:.001s!important}}
</style></head><body><div class="card">
<div class="brand">${escHtml(site.name)}</div>
${bodyHtml}
<a class="home" href="${escHtml(home)}">${escHtml(homeLabel)} &rarr;</a>
</div></body></html>`;
  };
}

// --- HTML email: one centered table, inline styles, system fonts ---

function emailButton(label, url, style) {
  const solid = style !== "outline";
  return `<a href="${url}" style="display:inline-block;margin:4px 6px 4px 0;padding:11px 20px;border-radius:9px;font-weight:600;font-size:14px;text-decoration:none;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;${solid ? "background:#3b6b4a;color:#ffffff;" : "background:#ffffff;color:#3b6b4a;border:1.5px solid #3b6b4a;"}">${label}</a>`;
}

function emailQuote(text) {
  return `<div style="margin:10px 0;padding:12px 16px;background:#f4f2ec;border-left:3px solid #3b6b4a;border-radius:0 10px 10px 0;font-size:15px;line-height:1.5;color:#3a3a3a;">&ldquo;${escHtml(text)}&rdquo;</div>`;
}

function makeEmailShell(site, baseUrl) {
  return function emailShell(heading, bodyHtml, footerHtml) {
    return `<!doctype html><html><body style="margin:0;padding:0;background-color:#f2efe8;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f2efe8;padding:28px 12px;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
<tr><td style="padding:0 8px 14px;font-family:Georgia,'Times New Roman',serif;font-size:19px;color:#2d5439;">${brandHtml(site, "i")}</td></tr>
<tr><td style="background:#ffffff;border-radius:16px;padding:26px 28px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a1a2e;box-shadow:0 1px 4px rgba(26,26,46,0.08);">
${heading ? `<h1 style="margin:0 0 12px;font-size:19px;line-height:1.35;font-weight:700;">${heading}</h1>` : ""}
${bodyHtml}
</td></tr>
<tr><td style="padding:16px 8px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:1.7;color:#8a887f;">
${footerHtml || ""}
<a href="${baseUrl}" style="color:#3b6b4a;text-decoration:none;">${escHtml(baseUrl.replace(/^https?:\/\//, ""))}</a>
</td></tr>
</table></td></tr></table></body></html>`;
  };
}

module.exports = { cleanText, brandHtml, makePageShell, emailButton, emailQuote, makeEmailShell, escHtml };
