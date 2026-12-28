<img src="src/icons/128.png" width="128" height="128" alt="Anita logo">

# Anita

Browser extension (Chrome and Firefox) that shows what changed in a child's school diary on
[NIT](https://app.nit.school): new and edited homework, new, changed and removed marks.

- Feed grouped by day, filters: all / unread / marks / homework / selected.
- Each item can be marked read and unread again; the toolbar badge counts unread items.
- Clicking an item opens that day in the NIT diary (reusing an open NIT tab), steps the
  week arrows to the right week and highlights the lesson. The diary has no per-week URL,
  so the content script on app.nit.school does the stepping.
- Checkboxes select items independently of read state (for a later homework export).
  A selected homework stays selected when the teacher edits it again.
- Syncs every 30 minutes: by default the last 3 weeks and the next week (marks are often
  added late). The ⚙ settings in the popup change it: 1–12 weeks back, 0–4 ahead. Weeks
  added this way are a baseline: their old marks and homework do not show up as news.

- ⓘ in the popup: version and links to the website (`homepage_url` in `src/manifest.json`; the
  Firefox `update_url` comes from it too, so do not move the site without a release).
- Settings can delete everything Anita stores. When another NIT account is used, data of
  children it has no access to is dropped.

Design notes: [docs/design.md](docs/design.md).

## Sign-in

Two ways, the first one wins when both are available:

- **Own session (recommended).** Sign in once in the popup. The extension signs in like the
  web app does (password grant) and keeps only the session tokens, never the password. It
  refreshes its session itself and syncs every 30 minutes, also when the site is closed.
- **No password.** Just open app.nit.school while signed in there. A content script hands
  the site's short-lived access token (about 15 min) to the extension, which syncs while it
  is valid. When the site is closed the extension waits quietly for the next visit.

The site's refresh token is never used: NIT rotates refresh tokens, so sharing it would log
either the site or the extension out. That is also why the own session is a separate one.

## Layout

```
src/              the extension (loads as is in Chrome)
  background.js   periodic sync, read/selected state, badge
  lib/diff.js     snapshot + change detection (pure, unit-tested)
  lib/nit-api.js  NIT API and token calls
  lib/sync.js     one sync run
  popup/          the popup UI
scripts/build.js  dist/chrome and dist/firefox (+ zips)
scripts/make-icons.js  src/icons from design/logo.webp
test/             unit tests (node:test)
e2e/              browser runs against a NIT mock; live runs against the real NIT
```

## Commands

```
npm test               unit tests
npm run build          dist/chrome, dist/firefox and zips
npm run lint:firefox   web-ext lint
npm run e2e            Chromium (Playwright) against the mock
npm run e2e:firefox    installed Firefox (Selenium) against the mock
npm run live           Chromium with the real NIT: you sign in, it reports counts
npm run live:firefox   the same in Firefox
```

First run of the Chromium tests: `npx playwright install chromium`.

## Install

- Firefox (permanent): download `anita-firefox-<version>.xpi` from
  [Releases](../../releases), open it in Firefox (drag it into a window, or File → Open File)
  and click Add. It is signed by Mozilla (unlisted, not in the AMO catalogue).
  From 0.4.0 on, Firefox updates it by itself from `updates.json` on the website; older
  versions need the newer `.xpi` installed the same way once.
- Firefox (temporary, for development): `about:debugging` → This Firefox → Load Temporary Add-on
  → `dist/firefox/manifest.json` (until restart).
- Chrome: `chrome://extensions` → Developer mode → Load unpacked → unzipped
  `anita-chrome-<version>.zip` or `dist/chrome`.

## Website

`site/` is the public site: Ukrainian at `/`, English at `/en/`. Change both pages together.

```
npm run site           dist/site, with the latest released .xpi and .zip (needs gh)
npm run site:images    popup screenshots and preview cards in site/img
```

The `pages` workflow publishes it to GitHub Pages when `site/` changes on main and after
each release.

## Release

1. Bump `version` in `src/manifest.json` (AMO accepts each version once).
2. Commit, then tag and push: `git tag v0.1.1 && git push origin main v0.1.1`.
3. The `release` workflow runs the unit tests, lints, gets the Firefox build signed by
   Mozilla and publishes a GitHub Release with the `.xpi` and the Chrome zip.

Needs repository secrets `AMO_JWT_ISSUER` and `AMO_JWT_SECRET` (addons.mozilla.org →
Developer Hub → Manage API Keys). Signing locally: set the same variables and run
`npm run sign:firefox`.

## License

Code: [MIT](LICENSE), © 2026 ctalebap. The Anita character artwork (`design/logo.webp`,
`src/icons/`, `site/img/`) is not covered by it: all rights reserved.
