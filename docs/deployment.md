# Running it on a server

## On its own, with Community Notify

1. Install Node.js 22 or newer. Put `community-petitions` and
   `community-notify` side by side, for example in `/opt`, and in
   `community-petitions` run `npm install` (for QR codes on the sheets).
2. Make a user and a private data folder:

   ```sh
   useradd --system --home /var/lib/community-petitions community-petitions
   install -d -m 0700 -o community-petitions /var/lib/community-petitions
   ```

3. Copy `examples/config.example.json` to `/etc/community-petitions.json`
   and edit it: your address, your place, your legal notices, your
   administrators, your mail domain. Leave the Mailgun key out of it.
4. Copy `examples/community-petitions.service` to
   `/etc/systemd/system/`, put the Mailgun key in
   `/etc/community-petitions.env` (`MAILGUN_API_KEY=…`, mode `0600`), then
   `systemctl enable --now community-petitions`.
5. Put nginx in front: `examples/nginx.conf`. The server listens on
   127.0.0.1:4890 and trusts `X-Forwarded-For` only with `trustProxy`.

Check it: `curl -s http://127.0.0.1:4890/healthz` answers `{"ok":true}`.

## Inside another Node site

See [integration.md](integration.md). Give the module its own data folder,
call `start()` once the server listens and `stop()` on shutdown (it writes
the store). If nginx serves your static files, you can let it serve the
page too:

```nginx
location = /_petitions {
    internal;
    alias /var/www/mysite/petitions.html;   # the rendered page
    add_header Cache-Control "no-cache";
}
```

and pass `page: { accel: "/_petitions" }`. The file must be the rendered
page (placeholders filled in): `petitions.renderPage()` returns it, or from
the command line, with the same site settings as the server:

```sh
node bin/render-page.js --config /etc/community-petitions.json --out /var/www/mysite/petitions.html
```

Render it again after changing the settings or updating the module. Or
leave `page.accel` unset and let the module serve the page itself.

## Limits worth knowing

- Request bodies: JSON up to 2 MB (12 MB for a redacted sheet copy), sheet uploads up to 12 MB, drawn
  signatures up to 400 KB. Set nginx's `client_max_body_size` to at least
  13m on `/public/petition-sheet-upload` and `/public/petition-sheet-publish`
  (a redacted copy is an 8 MB PNG at most, about 11 MB as base64) and 3m elsewhere.
- Rate limits are per connection (hashed address): 8 signatures an hour,
  3 new petitions a day. Behind a proxy, set `trustProxy`, or every visitor
  looks like the proxy.
- One process: the store is one JSON file, written atomically after every
  change. Do not run two processes on the same folder.

## Backups

Back up the data folder (`petitions.json`, `uploads/`, `ip-salt`,
`link-secret`) as private data: it holds names, home addresses and email
addresses. Restoring `link-secret` keeps old news links working; restoring
`ip-salt` keeps rate limits and duplicate checks consistent.
