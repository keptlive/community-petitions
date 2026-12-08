# community-petitions

Petitions for a town or neighborhood website: online and on paper.

A petition here is one fixed statement that people put their name to in
public. It is not a poll and not a discussion. People sign online with their
name, street address and a drawn signature. The same petition prints as a
paper signature sheet, so volunteers can also collect signatures at the door
or at the farmers market, and add the filled sheets to the same tally.

It is one Node.js module with no required dependencies. Run it as its own
small server, or mount it inside another Node site. It runs inside
[Community Forum](https://github.com/keptlive/community-forum), and it uses
[Community Notify](https://github.com/keptlive/community-notify) for
accounts and notifications when you run it on its own.

What you get:

- **A petitions page**: the list, each petition, a signing form with a
  signature pad, and the organizer's tools. One HTML file, no build step.
- **Signing online**: full name, street address (never shown publicly), a
  drawn signature, an optional email for a receipt, and an optional public
  comment. Signers choose whether their name is shown.
- **Paper sheets**: a printable signature sheet for each petition, with an
  optional QR code back to the page. Collectors upload photos of filled
  sheets; the organizer checks each one and records how many signatures it
  holds, and the count joins the public total.
- **Redaction before publishing**: uploaded sheets stay private. An
  organizer can publish a copy only after painting boxes over names and
  addresses in the browser. The original never becomes public.
- **Collectors**: the organizer can invite people with a link. A collector
  can also take signatures on their own phone or tablet (kiosk mode), as a
  named witness.
- **The organizer's deliverable**: a printable record of every signature
  with its drawing, and a spreadsheet export (CSV), for the organizer only.
- **Updates and outcomes**: the organizer posts updates under the fixed
  text, and closes the petition with an outcome.
- **The organizer's news**: signers can tick a box to hear when the same
  organizer starts another petition. The address is confirmed first (from
  the receipt), the organizer may send one email per new petition and one
  a week at most, and every email has a link to stop it.
- **Administrator tools**: list petitions, close or reopen them, remove a
  signature on request.
- **Privacy by default**: signature records sit in their own 0600 file in
  their own folder; visitors' IP addresses are only kept as salted hashes,
  for rate limits. See [docs/privacy.md](docs/privacy.md).

The legal fine print matters: these are community petitions, not
statutory ones (ballot, election, referendum). The page says so, and you
set the exact words for your place in the configuration.

## Quick start

You need Node.js 22 or newer.

```sh
git clone https://github.com/keptlive/community-petitions
cd community-petitions
npm run dev
```

Open http://localhost:4890/dev. That signs your browser in as a test
organizer (preview mode only) and opens the petitions page. Start a
petition, sign it, print a sheet. Emails are printed in the terminal.
Data goes to `./dev-data`.

For QR codes on the paper sheets, install the optional dependency:
`npm install` (it pulls in `qrcode-generator`). Without it the sheets
print without a QR code.

## Running it for real

On its own, community-petitions needs Community Notify for accounts:
people sign in by email there, and organizers hear about signatures by
email or on their phone. Put both folders side by side (or install
`community-notify` with npm), then:

```sh
cp examples/config.example.json /etc/community-petitions.json   # edit it
MAILGUN_API_KEY=... node server.js --config /etc/community-petitions.json
```

Without a `notify` section, people can read and sign petitions, but no
one can start one. See [docs/deployment.md](docs/deployment.md) for
systemd and nginx, and [docs/configuration.md](docs/configuration.md) for
every setting.

## Inside your own Node site

```js
const { createPetitions } = require("community-petitions");

const petitions = createPetitions({
  dir: "/var/lib/mysite/petitions",          // private: names and addresses
  baseUrl: "https://www.example.org",
  site: { name: "Riverton Community", place: "Riverton", authority: "the Town" },
  getAccount: (token) => accounts.get(token), // { name, email, emailVerified }
  isAdmin: (token) => accounts.isAdmin(token),
  sendEmail: (m) => mailer.send(m),           // { to, subject, text, html, unsubscribe, replyTo }
});

http.createServer(async (req, res) => {
  if (await petitions.handle(req, res)) return;
  // ... the rest of your site
});
petitions.start();
```

The module answers `/petitions`, `/p/<slug>…` and `/public/petition…` and
leaves every other request to you. Serve `web/fonts/` at `/fonts/`.
[docs/integration.md](docs/integration.md) has the whole contract,
including how Community Forum and Community Notify plug in.

## Documentation

- [docs/integration.md](docs/integration.md): mounting the module, the host
  interface, Community Notify, Community Forum
- [docs/configuration.md](docs/configuration.md): site settings, the
  server's config file and environment
- [docs/api.md](docs/api.md): every HTTP route
- [docs/privacy.md](docs/privacy.md): what is stored, who sees it, how it
  is removed
- [docs/deployment.md](docs/deployment.md): systemd, nginx, backups

## Known limitations

These are choices, not oversights; the organizer sees the signatures they
concern.

- **In-person signing without accounts.** A phone or tablet can take
  signatures in person ("collect-sign") without the signers or the person
  holding it having an account: up to 40 an hour from one connection, with
  a self-reported witness name (80 an hour for a collector the organizer
  invited). The organizer's record shows which signatures came in this way
  and who said they witnessed them.
- **Online signing does not verify the email.** An email is optional; a
  signature counts without one, and an email given is not confirmed before
  the signature counts. The organizer sees which signers confirmed.
- **Near-duplicates are flagged, not blocked.** An exact repeat (same email,
  or same name and address) is not counted twice, but a near-duplicate (a
  small spelling difference) is counted and flagged to the organizer, who
  can set it aside.

## Tests

```sh
npm test
```

The tests start real HTTP servers on 127.0.0.1 with temporary folders.
The Community Notify test runs when `../community-notify` (or the
`community-notify` package) is there, and is skipped otherwise.
`FORBIDDEN_WORDS="one,two"` also checks that the page carries none of those
words (for example the names of the site you adapted it from).

## License

MIT. See [LICENSE](LICENSE). The fonts in `web/fonts/` are under the SIL
Open Font License 1.1 (see the license files next to them).
