# Configuration

## Site settings

The `site` option of `createPetitions` (and the `site` section of the
standalone server's config file). Every setting has a default; a site
usually sets `name`, `place`, `authority`, `nav`, `signin` and `legal`.

| Setting | Default | What it is |
|---|---|---|
| `name` | `"Community Petitions"` | The site's name: page title, emails, receipts. |
| `brand` | none | `{ "lead": "Riverton", "em": "Community" }`: the email header, the second part in italics. Without it, `name`. |
| `wordmark` | none | `{ "lead": "riverton.", "em": "town", "label": "Riverton home" }`: the page header's wordmark. Without it, `brand` or `name`. |
| `place` | `""` | The place signers are from, e.g. `"Riverton"`. A petition's own place, if the organizer gives one, wins. Shown in "the Town Board needs to know the signers are from Riverton". |
| `authority` | `"the town"` | Who petitions are usually addressed to, in running text: "If something needs saying to the town with names attached…". |
| `nav` | `[]` | The header links: `[{ "label": "Calendar", "href": "/" }, { "label": "Petitions", "href": "/petitions" }]`. The `/petitions` link is marked as the current page. |
| `footerLinks` | Privacy, Terms | The links at the foot of the page, after "What we store and why:". |
| `signin` | `{ "url": "", "label": "Sign in" }` | Where people sign in or sign up. The standalone server fills in Community Notify's account page. |
| `storageKey` | `"petitions-account"` | The `localStorage` key the page reads the signed-in account from. Same as your sign-in's. |
| `storagePrefix` | `"petitions"` | The prefix of the page's own preferences in `localStorage` (text size, a collector's typed name). |
| `meUrl` | `""` | A route that answers `{ accountId, name }` from a cookie, when `localStorage` is empty. |
| `homeUrl`, `homeLabel` | `/petitions`, "Back to the petitions" | The link at the bottom of the small server-rendered pages. |
| `forum` | `false` | `true` inside Community Forum: the page then explains petitions next to the forum's discussions, and says "forum account". |
| `examples` | Main Street examples | The placeholder text in the form: `{ "title", "target", "body", "update" }`. Use local examples; they teach people what a good petition looks like. |
| `legal.list` | a generic notice | HTML under the list: what these petitions are not. |
| `legal.page` | a generic notice | HTML under each petition. |
| `legal.paper` | a generic notice | Plain text on the printed sheets and the record. |

### The legal notices

Every place has its own rules for statutory petitions (ballot access,
referendums, charter changes). The defaults say, generically, that these
petitions are not those. Replace them with the words for your place and
name the laws people would expect, for example:

```json
"legal": {
  "list": "<b>These are community petitions, not Town filings.</b> Nothing here is a designating petition, a referendum petition or any other document set by State Election Law or Town Law: those have their own forms and witness rules, and do not accept electronic signatures. If you are preparing one, use the official form and ask the Town Clerk.",
  "page": "<b>This is a community petition, not a Town filing.</b> It is not a designating petition, a referendum petition, or any other document governed by State Election Law or Town Law, and it does not carry their legal effect. It is a record of who asked for what.",
  "paper": "this is a community petition, not an official Town form. It is not a designating petition, a referendum petition, or any other filing governed by State Election Law or Town Law, and it does not carry their legal effect."
}
```

`list` and `page` are HTML you write (they are not escaped); `paper` is text
and is escaped. It starts lower case because it follows "Please note:".

## The standalone server

`node server.js --config site.json` reads a JSON file:

| Key | Default | What it is |
|---|---|---|
| `dir` | (required) | The data folder. Petitions go in `dir/petitions`, Community Notify's accounts in `dir/members`. |
| `baseUrl` | (required) | The public origin. |
| `port`, `host` | `4890`, `127.0.0.1` | Where to listen. |
| `trustProxy` | `false` | `true` behind nginx: the visitor's address comes from `X-Forwarded-For`. |
| `site` | | The site settings above. |
| `notify` | none | Community Notify's options ([its configuration](https://github.com/keptlive/community-notify/blob/main/docs/configuration.md)). With it, people can sign in and start petitions. `dir`, `baseUrl` and `storageKey` are filled in. |
| `announceTopic` | `"petitions"` | The Community Notify topic new petitions are announced to, when that topic is in `notify.topics`. |

Environment variables override the file: `PORT`, `HOST`,
`PETITIONS_CONFIG` (the file, instead of `--config`), `PETITIONS_DATA_DIR`,
`PETITIONS_BASE_URL`, `PETITIONS_TRUST_PROXY=1`, `PETITIONS_NOTIFY_MODULE`
(where community-notify is, if it is not an installed package), and
`MAILGUN_API_KEY` (the email key for `notify.mail.mailgun`; keep it out of
the file).

`--dev` is the local preview: no config needed, data in `./dev-data`, a
test organizer at `/dev`, and emails printed in the terminal. The test
organizer's token is in this repository, so `--dev` refuses to start
unless it listens on loopback (`HOST` 127.0.0.1, ::1 or localhost) and
keeps its data in `./dev-data`.
