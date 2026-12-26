# Slotlist: shared sign-up lists that never overwrite each other

## Run
Needs Node 22.13 or newer. There are no packages to install.

    npm start      # http://localhost:3000
    npm test

(Node 22 prints an "SQLite is experimental" warning. It is harmless.)

## Why the WhatsApp problem cannot happen here
Nobody sends a copy of the list. Each person sends one small request ("add me") to
one database, which applies requests one at a time.

## How each requirement is met
| Requirement | How |
|---|---|
| Lists with optional slot limit, shared by link | Create form; each list is at `/l/<random id>` |
| Many people joining at once | Every write is a `BEGIN IMMEDIATE` SQLite transaction |
| Capacity never exceeded | Status is not stored: the first N entries by join order are confirmed |
| Automatic promotion | Follows from the same rule: when someone leaves, the next person is inside the first N |
| Real-time updates | Server-Sent Events; full list is resent on every reconnect |
| Only your own entry | Secret HttpOnly cookie per browser; the server checks ownership on each edit |
| No duplicates | `UNIQUE(list, person)` and `UNIQUE(list, name)`; repeating a join changes nothing |
| Export | Organizer only: WhatsApp text, CSV, PDF |

## Files
- `store.js`: data model and rules
- `server.js`: HTTP routes, identity, live updates
- `exports.js`, `public/pdf.js`: exports
- `public/`: web page
- `test/app.test.js`: concurrency, duplicate, permission and live-update tests

## Deploy
Any host that runs Node or Docker **with a persistent disk** and HTTPS. Without a
persistent disk, lists are lost on every restart. Set `DB_PATH` to a file on that
disk and `PUBLIC_URL` to your site address.

## Limits
- No accounts. A person is a browser: opening the link in a different browser
  (including WhatsApp's built-in one vs Chrome) or clearing cookies means you can't
  edit your earlier entry, and you could join again under a different name.
  Phone OTP or Google sign-in would close this.
- One entry per person, so you can't add a friend from your phone.
- The organizer cannot edit or remove other people's entries, by design.
- No rate limiting. Add it before using this publicly.
- Built for one server with a local disk. For several machines, move to Postgres
  and lock the list row during writes.
