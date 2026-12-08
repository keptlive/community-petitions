# What is stored, who sees it

A petition is public by design: people put their name to it. Everything
else about a signer is private, and kept as little as the petition needs.

## Where

Everything is in the data folder (`dir`), created `0700`:

| File | What | Mode |
|---|---|---|
| `petitions.json` | Petitions, signatures, sheet records, news requests | `0600`, written atomically |
| `uploads/<petition id>/sig-*.png` | Drawn signatures | `0600` |
| `uploads/<petition id>/sheet-*` | Photos of paper sheets, and redacted copies | `0600` |
| `ip-salt` | The random key for hashing visitors' addresses | `0600` |
| `link-secret` | The random key for signed links | `0600` |

Keep this folder out of anything public or shared, and back it up like the
private data it is. When the module runs inside a bigger site, give it its
own folder, not one shared with public files.

## A signature

| Field | Who sees it |
|---|---|
| Name | Everyone, if the signer leaves "show my name" on; otherwise the organizer only. Always counted. |
| Street address | The organizer only (the record and the CSV export). Never on the public page. |
| Email (optional) | The organizer only (the CSV export). Used for the receipt, and for the organizer's news only if the signer asked and confirmed. |
| Comment (optional) | Everyone, next to the name, when names are shown. |
| Drawn signature | The organizer only (the record). |
| A hash of the visitor's IP address | Nobody: it is kept for rate limits and duplicate checks. HMAC-SHA256 with the private `ip-salt`, cut to 16 hex digits. The address itself is not stored. |
| The signer's account id, if signed in | Nobody: it marks a signature that came from a confirmed account address. |

Administrators see names, how each signature came in and its state, but no
addresses or emails.

## Paper sheets

A sheet is a page of neighbors' home addresses, so an upload is private:
only the organizer and the collector who uploaded it can open it. The
organizer can publish a copy only by painting boxes over the names and
addresses in the browser; the server stores that flattened image and never
serves the original to anyone else.

## Removing a signature

The organizer can set a signature aside (with a reason, for example a
duplicate). It stops counting and leaves the public list, but the record
stays in the store, and the organizer can restore it. The record notes who
set it aside: the organizer's confirmed email (or a short hash of their
account), never their account id, which is a sign-in credential.

An administrator can erase a signature, for example when a signer asks to
be removed. Erasing deletes the name, address, email, comment and drawing;
only a stub with the time, the reason and the administrator's email stays,
so the count history still
adds up, and an erased signature cannot be restored. A signer who wants out
replies to their receipt or asks the site (the receipt says how).

A signer's "stop the organizer's news" is kept by a keyed hash of the
email address, so it outlives an erased signature without keeping the
address.

## Emails

- The receipt, to a signer who gave an email: once.
- The organizer's news: only if the signer ticked the box and confirmed it
  (or signed with their own confirmed account address); at most one email
  per new petition and one a week; every one has a link to stop it.
- Notes to the organizer about their own petition.
- Announcements of new petitions, to people who asked the host for them.

## What the module does not do

- No tracking, analytics or third-party requests. The page loads nothing
  from other sites.
- No selling, sharing or exporting of signer data, except the organizer's
  own export of their own petition's signers.
- No legal validation: a signature here is a person's statement, not a
  verified identity. Duplicate checks flag likely repeats to the organizer;
  they do not prove anything.
