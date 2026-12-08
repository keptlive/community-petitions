# Fonts

- `Inter.woff2`: Inter (variable, Latin), SIL Open Font License 1.1. See `Inter-LICENSE.txt`.
- `DMSerifDisplay-400.woff2`: DM Serif Display, SIL Open Font License 1.1. See `DMSerifDisplay-LICENSE.txt`.
- `fonts.css`: the `@font-face` rules; pages load it from `/fonts/fonts.css`.

The standalone server serves this folder at `/fonts/`. Inside a host site,
serve it (or the host's own copy of the same fonts) at the same path. Without
them the pages fall back to Georgia and the system sans-serif.
