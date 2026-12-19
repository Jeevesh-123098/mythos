# Contributing to Mythos

Thanks for helping! Mythos is deliberately small: **Node.js ≥ 22.13, `node:sqlite`, vanilla JS modules, zero npm dependencies, no build step.** Please keep it that way.

## Run it
```
npm start        # opens http://127.0.0.1:4747 in an app window
npm test         # runs the whole suite (about 10 seconds)
```
Environment variables: `MYTHOS_DATA` (data folder), `MYTHOS_PORT`, `MYTHOS_NO_OPEN=1` (don't open a window).

## Layout
- `server/core` – HTTP router, errors, SQLite wrapper
- `server/infrastructure` – migrations, seed data, search, export, backups
- `server/modules` – one file per feature, each exporting `register(router)`
- `web/js/views` – one file per screen; `web/js/lib` – shared UI helpers
- `tests` – `node:test` integration tests that start a real server (`tests/helpers.js`)

## Guidelines
- **Database changes** are a new file in `server/infrastructure/migrations/` (`world-00N.js`), added to `migrate.js`. Never edit an old migration. Migrations must not destroy user data and should be covered by an upgrade test.
- **Frontend:** build DOM with `h()`. Native `append()` turns arrays and `false` into text — spread arrays and use ternaries.
- Add a test for behaviour you add or fix, and keep `npm test` green.
- Keep user data private: never log entry text, and never send anything over the network except the user-configured AI endpoint.

## Pull requests
Small, focused PRs with a short description. Update `CHANGELOG.md` for user-visible changes.
