# Mounting community-petitions in a site

`createPetitions(options)` returns a request handler and a few helpers. Your
server calls `handle(req, res)` first; it answers petition requests and
returns `true`, or returns `false` and leaves the request to you.

```js
const { createPetitions } = require("community-petitions");
const petitions = createPetitions({ dir, baseUrl, getAccount, isAdmin, sendEmail });

http.createServer(async (req, res) => {
  if (await petitions.handle(req, res)) return;
  // ...
});
petitions.start();            // when the server is listening
process.on("SIGTERM", () => petitions.stop());
```

It answers:

- `GET /petitions`, `GET /p/<slug>`, `GET /p/<slug>/collect`: the page
- `GET /p/<slug>/print`, `GET /p/<slug>/record`: printable pages
- `/public/petition…`: the JSON API ([api.md](api.md))

Serve the fonts in `web/fonts/` at `/fonts/` (the page loads
`/fonts/fonts.css`), or your own copies of Inter and DM Serif Display.

## Options

| Option | Required | What it is |
|---|---|---|
| `dir` | yes | The private data folder (created 0700). Petitions, signatures, uploads and the two secrets live here. |
| `baseUrl` | yes | The public origin, e.g. `https://www.example.org`. Used in links in emails and on paper. |
| `site` | | Words and links for the page: [configuration.md](configuration.md). |
| `getAccount(token)` | | The account for a sign-in token, or `null`. Read: `name`, `email`, `emailVerified`, and `verified` (`false`: the account cannot start a petition). |
| `isAdmin(token)` | | `true` for an administrator. Used by `/public/petition-admin/*`. |
| `adminRoutes` | | `false` turns `/public/petition-admin/*` off, for a host whose own admin page calls `adminList()` and the rest (Community Forum does). Default on. |
| `sendEmail(message)` | | Sends one email. `message` is `{ to, subject, text, html, unsubscribe, replyTo }` (`unsubscribe` is a URL, for the `List-Unsubscribe` header). Resolves truthy when the email was accepted. Without it, no email is sent (receipts, news). |
| `send(token, message)` | | A note to one account (the organizer): see below. Without it, the module emails the account's confirmed address itself. |
| `announce(message)` | | A new petition, for the people who follow everything new. Without it, nothing is announced. |
| `setting(name)` | | Your site's switches, by name. `undefined` means on. See "Switches" below. |
| `updateOn(kind)` | | Whether one kind of automatic update is on. Default: `setting("notify") && setting(kind)`. |
| `accountCookie` | | The name of your HttpOnly cookie that holds the sign-in token, if you have one. |
| `isReachable(token, account)` | | Who may start a petition. Default: an account with a confirmed email. |
| `acctEmail(account)` | | The account's confirmed address. Default: `account.emailVerified && account.email`. |
| `clientIp(req)` | | The visitor's address. Default: the socket address, or the last `X-Forwarded-For` entry (the one your proxy added) when `trustProxy` is on. |
| `trustProxy` | | `true` behind nginx or another proxy that sets `X-Forwarded-For`. |
| `hashIp(ip)` | | How addresses are kept for rate limits. Default: HMAC-SHA256 with a random salt in `dir/ip-salt`, first 16 hex digits. |
| `linkSecret` | | The key for signed links (news confirmations and stops). A string, or a function returning one. Default: a random key in `dir/link-secret`. |
| `pageShell(title, bodyHtml)` | | The small server-rendered pages (confirmations, "not found"). Default: this module's design. |
| `emailShell(heading, bodyHtml, footerHtml)`, `emailButton(label, url)`, `emailQuote(text)` | | The HTML email design. Defaults: this module's. |
| `page.accel` | | Serve the page through nginx: the module answers with `X-Accel-Redirect: <page.accel>` and an empty body. See [deployment.md](deployment.md). |
| `pageTemplate` | | Another page template instead of `web/petitions.html`. |
| `development` | | Re-read the page template on each request. |
| `log` | | `{ log, warn, error }` for the module's few lines. Default: `console`. |

Tokens reach the module in an `Authorization: Bearer` header, in the
`accountId` field of a JSON body or the `account` query parameter (the page
sends them there), or in your `accountCookie`. Administrator routes take a
token only from the header or the body, never from a cookie, so another
site cannot make an administrator's browser use them.

### The page's sign-in

The page keeps the signed-in account in `localStorage` under
`site.storageKey`, as JSON: `{"accountId": "…", "name": "…"}`. Your sign-in
flow writes it there; Community Notify does when it is given the same
`storageKey`. If your site has a "who am I" route that answers from a
cookie with `{ accountId, name }`, set `site.meUrl` and the page asks it
when `localStorage` is empty.

### send(token, message)

The note to an organizer: a signature tally (at most every six hours), a
sheet waiting to be counted, a possible duplicate signature.

```js
{
  title: "3 signatures on your petition",   // short form: push or chat
  body: "Plow the Main Street sidewalk\n3 online · 0 on paper",
  url: "https://www.example.org/p/plow-the-main-street-sidewalk",
  tag: "po-<petition id>",                  // replaces an older note with the same tag
  push: false,                              // present and false: email only
  chat: "📈 *Plow the…* is at 3 signatures…", // optional, for chat apps
  email: {
    subject, text, heading, html,           // html is the body, without the shell
    unsubscribe: false,                     // false: no unsubscribe footer (one-off notes)
  },
}
```

Deliver it the way your site delivers things. Community Forum sends the
email in its own design with an unsubscribe footer, a WhatsApp message to a
linked number, and a push to the organizer's devices. The standalone server
hands it to Community Notify (which picks email or phone by the member's
choice), and sends `push: false` notes by email.

### announce(message)

The same shape as `send`, plus `exclude`: the token of the organizer, who
does not need to hear about their own petition. Community Forum tells every
account that follows "everything new" and its WhatsApp announcement group;
the standalone server sends it to Community Notify's `petitions` topic.

### Switches

`setting(name)` is asked for:

| Name | Off means |
|---|---|
| `petitions` | No new petitions can be started (the list says so). Existing ones keep working. |
| `signerComments` | Signers cannot add a public comment. |
| `petitionEmails` | Organizers cannot email signers about their new petitions. |

`updateOn(kind)` is asked for `notifyOrganizers` (notes to organizers) and
`notifyPetitions` (announcements of new petitions).

## What createPetitions returns

| | |
|---|---|
| `handle(req, res)` | Promise of `true` (answered) or `false` (not a petition request). |
| `start()`, `stop()` | The clean-up timer for unconfirmed signatures; `stop()` also writes the store. |
| `adminList()` | Every petition, for an admin page: id, slug, title, status, organizer, counts, url. |
| `adminSignatures(id)` | One petition's signatures for an admin page: name, source, time, state. No addresses or emails. |
| `adminSetStatus(id, "open" \| "closed")` | Close or reopen a petition. |
| `adminRemoveSignature(id, sigId, reason, by)` | Erase a signature (a signer's request): the name, address, email, comment and drawing go; a stub stays so the count history makes sense. |
| `renderPage()` | The page with the site settings filled in (for `page.accel`). |
| `emailAccount(token, message)` | Email a `send` message to the account's confirmed address in this module's design. |
| `site`, `dir` | The settings in use and the data folder. |

## With Community Notify

[Community Notify](https://github.com/keptlive/community-notify) has
exactly the account side this module needs: `getAccount(token)` returns
`{ name, email, emailVerified, … }`, `isAdmin(token)`, `sendEmail(message)`
takes the same message, `send(token, message)` delivers by the member's own
choice, and `sendToTopic(topic, message)` announces. `server.js` wires it
up when the config has a `notify` section:

```js
const members = createNotify({ dir, baseUrl, siteName, storageKey: "riverton-account", topics: [{ id: "petitions", name: "New petitions" }] });
const petitions = createPetitions({
  dir: petitionsDir,
  baseUrl,
  site: { name: "Riverton Community", storageKey: "riverton-account", signin: { url: members.prefix + "?return=/petitions", label: "Sign in" } },
  getAccount: members.getAccount,
  isAdmin: members.isAdmin,
  sendEmail: members.sendEmail,
  send: (token, m) => (m.push === false ? petitions.emailAccount(token, m) : members.send(token, m)),
  announce: (m) => members.sendToTopic("petitions", m, { wait: false, idempotencyKey: m.tag }),
});
```

Give both the same `storageKey`, so one sign-in serves the account page and
the petitions page. See `server.js` for the whole thing.

## With Community Forum

[Community Forum](https://github.com/keptlive/community-forum) loads this
module as an optional plug-in (`FORUM_PETITIONS`). The forum hub has its
own accounts (sign-in by email, a `forum_acct` cookie), its own email
design, push and WhatsApp, and an admin page with a Petitions tab. Its
adapter, `server/petitions-host.js`, passes all of those in, keeps the
petitions data where the forum always kept it, and serves the page through
nginx (`page.accel`). Read it as a complete example of a host.
