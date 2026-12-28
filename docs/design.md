# Anita — design

Browser extension (Chrome first, then Firefox) that tracks changes in a child's
school diary on NIT (app.nit.school): homework changes and marks.

## Data source

- `GET https://api.nit.school/api/v1/dashboard/diary?date=<Date.toDateString()>`
  returns one week: `data[]` days → `subjects[]` lessons.
- Required headers (as the web app sends them): `Authorization: Bearer <access_token>`,
  `X-NIT-REQUESTED-USER-ID: <childId>`, `X-NIT-REQUESTED-SCHOOL-ID: <schoolId>`,
  `X-NIT-CLIENT: web`, `X-NIT-LOCALE: uk`, `Alias: user-diary`.
- Auth: the extension signs in on its own, like app.nit.school does: `POST https://is.nit.school/connect/token`
  with `grant_type=password`, `client_id=nit` and the site's scope. It keeps only the tokens, never the password.
  Access tokens live 15 min. Refresh tokens rotate (each use invalidates the old one), so the extension cannot
  share the browser tab's session without logging one of them out: it has its own.
- No-password mode: without an own session, a content script on app.nit.school passes the
  site's access token (never its refresh token) to the background, which syncs while it is
  valid and otherwise waits for the next visit without showing an error.
- Lesson fields used: `subject`, `number`, `homework`, `homeworkId`, `homeworkUpdatedAt`,
  `lessonContent`, `marks[]`.
- Mark fields used: `id`, `point`, `letterMark`, `leveledMark`, `customMark`, `absense`,
  `notes`, `journalDayColumnName`, `day`. The mark `id` is a Mongo ObjectId: its first
  4 bytes give the time the mark was created (often later than the lesson date).

## Polling

Every 30 min: by default the last 3 weeks and the next week (marks are often added late);
configurable in the popup (1–12 back, 0–4 ahead). Snapshots remember `coveredFrom`, how far
back they have data: entries older than that are a baseline when the range widens, except
marks created after the previous sync.

## Change detection

Snapshot of every homework (by `homeworkId`) and every mark (by `id`) is stored.

- **Homework added**: new `homeworkId`.
- **Homework changed**: same `homeworkId`, different text or `homeworkUpdatedAt`.
  Keep old text to show a diff.
- **Mark added**: new mark `id`.
- **Mark changed**: same `id`, any of `point`, `letterMark`, `leveledMark`, `customMark`,
  `absense`, `notes`, `journalDayColumnName` differs. Show `old → new`.
- **Mark removed**: an `id` seen before is gone from a week that was fetched again.
- First run: baseline snapshot; items changed in the last 7 days are shown as unread.

Each detected change is a feed item: `{id, kind, childId, lessonDate, subject, before,
after, detectedAt, read, selected}`.

## Item state

Two independent flags per item:

- **read / unread**: an unread item shows a blue dot. It can be marked read and **marked
  unread again**. "Mark all read" button.
- **selected** (checkbox): independent of read. Persisted. Used later for exporting the
  homework the child does on a given day. Filter "Selected", "Clear selection".

## Popup

Header (name, last update, refresh, settings) → filters: All / Unread / Marks /
Homework / Selected → feed grouped by detection day → footer (selected count, clear
selection, mark all read). Toolbar badge = unread count.

## Open questions

- Several children: switcher or one feed with the child's name.
- Export format for selected homework (later).
