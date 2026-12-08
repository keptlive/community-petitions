# HTTP routes

All JSON routes take and return JSON (`Content-Type: application/json`),
except the sheet upload (multipart). Errors are `{ "error": "…" }` with a
4xx status, and the message is written for the person using the page.

"Account" below is the sign-in token, sent in an `Authorization: Bearer`
header, the host's account cookie, or `accountId` in the body (`account` in
the query string for GET). "Organizer" means the account that started the
petition. "Collector" means the organizer or an account that joined with
the petition's invite code.

Hidden form fields named `website` are a trap for bots: a request that
fills one in gets a success answer and nothing is stored.

## Pages

| Route | Who | What |
|---|---|---|
| `GET /petitions` | anyone | The page: the list. |
| `GET /p/<slug>` | anyone | The page: one petition. `?join=<code>` makes a signed-in visitor a collector. |
| `GET /p/<slug>/collect` | anyone | The page in kiosk mode, for taking signatures in person on one device. |
| `GET /p/<slug>/print?rows=12` | anyone | The paper signature sheet (5 to 30 rows), with the collector's name when a collector asks. |
| `GET /p/<slug>/record` | organizer | Every signature with its drawing, laid out to print: the deliverable. |

## Reading

| Route | Who | Answer |
|---|---|---|
| `GET /public/petitions` | anyone | `{ petitions: [{ id, slug, title, summary, target, goal, status, created, ownerName, counts, url, mine }], canCreate, paused }`. `counts` is `{ online, paper, total }`. |
| `GET /public/petition?slug=` (or `?id=`) | anyone | One petition: its text, updates, outcome, counts and the names signers chose to show, with their comments. A collector also gets `admin` (their own sheets); the organizer gets the full `admin` tools (invite link, collectors, all sheets, removed signatures, news status). |
| `GET /public/petition-signature?p=&s=` | organizer | One signer's drawn signature (PNG). |
| `GET /public/petition-sheet?p=&s=[&original=1]` | anyone / collector | A sheet image: the redacted copy when the organizer published one; the original only to the organizer and the collector who uploaded it. |
| `GET /public/petition-export?p=` | organizer | A CSV of every signature: name, street address, email, comment, time, how, signature, witness, shown publicly, news. Cells that start with `= + - @` are made text. |

## Signing

| Route | Body | Notes |
|---|---|---|
| `POST /public/petition-sign` | `{ slug, name, address, signature, email?, comment?, showName?, news?, signatureTyped? }` | `signature` is a PNG data URL (up to 400 KB). `name` must have a space (first and last). `address` is required unless the petition does not ask for one. With `email`, a receipt is sent. `news: true` asks for the organizer's later petitions. Answers `{ ok, confirmed, counts }`, or `{ ok, already: true }` when the same person signed before. At most 8 signatures an hour from one connection. |
| `POST /public/petition-collect-sign` | `{ slug, name, address, signature, email?, comment?, showName?, collectorName? }` | A signature taken in person on a collector's device. The collector is the witness: their account name, or `collectorName` typed once on the device (marked "self-reported"). |
| `GET /public/petition-confirm?t=` | | Old-style email confirmation links (signatures are now counted at once). Shows a page. |
| `GET\|POST /public/petition-news?p=&s=&k=` | | A signer confirms they want the organizer's news. GET only shows a button, so mail scanners confirm nothing. |
| `GET\|POST /public/petition-news-stop?e=&o=[&all=1]&k=` | | Stops one organizer's news, or all. The link in every news email. |

## Organizing

| Route | Body | Who |
|---|---|---|
| `POST /public/petition-create` | `{ title, body, target, summary?, place?, goal?, addressRequired? }` | An account the host can reach (default: a confirmed email). `title` 10 to 140 characters, `body` 40 to 4000, `target` required. Three a day from one connection. Answers `{ ok, slug, url, inviteUrl }`. |
| `POST /public/petition-update` | `{ id or slug, goal?, summary?, body?, update?, status?, outcome?, removeSignature?, removeReason?, restoreSignature?, transcribe?, removeCollector? }` | Organizer. `body` can change only until the first signature. `update` posts an update under the text. `status` is `open` or `closed`, with an `outcome`. `removeSignature` sets a signature aside (it stops counting; `restoreSignature` brings it back). |
| `POST /public/petition-join` | `{ slug, code }` | A signed-in account with the invite code becomes a collector. |
| `POST /public/petition-sheet-upload` | multipart: `slug`, `count`, `note`, the file | Collector. A photo or scan of a filled sheet (JPEG, PNG, WebP or PDF, up to 12 MB). Private until published. |
| `POST /public/petition-sheet-count` | `{ p, s, verifiedCount }`, `{ p, s, status: "rejected" }` or `{ p, s, remove: true }` | Organizer. The checked count (up to 60 a sheet) joins the public total. |
| `POST /public/petition-sheet-publish` | `{ p, s, image, boxes }` or `{ p, s, unpublish: true }` | Organizer. `image` is the redacted PNG the page flattens in the browser; `boxes` must cover the names and addresses. |
| `POST /public/petition-news-send` | `{ id, note?, test?, dryRun? }` | Organizer. Emails the signers of the organizer's other petitions who asked for news: once per petition, once a week at most. `test` sends one copy to the organizer. |

## Administrators

For accounts the host's `isAdmin` accepts, when the host leaves the
`adminRoutes` option on (the default; Community Forum turns them off and
uses its own admin page). The token must come in the
`Authorization: Bearer` header, or as `accountId` in a POST body: never
from a cookie, and never from the query string (it would land in logs and
browser history).

| Route | Body | Answer |
|---|---|---|
| `GET /public/petition-admin/list` | | `{ petitions: [{ id, slug, title, status, created, closed, organizer, goal, counts, url, newsSent }] }` |
| `GET /public/petition-admin/signers?id=` | | `{ signers: [{ id, name, source, ts, confirmed, removed, erased, removeReason }] }`. No addresses or emails. |
| `POST /public/petition-admin/status` | `{ id, status: "open" \| "closed" }` | The petition as in the list. |
| `POST /public/petition-admin/remove-signature` | `{ id, sigId, reason? }` | `{ counts }`. The signature is erased: name, address, email and drawing are deleted; a stub with the time, the reason and the administrator's email stays. |
