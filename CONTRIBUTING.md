# Contributing to Tasklane

Thanks for your interest. Bug reports, fixes and features are all welcome.

## Before you start

- **Bugs and small fixes**: open an issue or go straight to a pull request.
- **Larger features or behaviour changes**: open an issue first so we can agree on the approach before you invest time.
- **Security problems**: do not open a public issue. See [SECURITY.md](SECURITY.md).

## Development setup

Requires Node 26 (the server runs TypeScript natively) and git.

```bash
npm install
npm run dev          # API on :8080 + Vite on :5173 with /api proxied
npm test
npm run typecheck
```

No configuration is needed for local development: the first visit to the app creates an owner
account with a password. Copy `.env.example` to `.env` only when you want to exercise an
integration (Claude, Slack, Google sign-in, email). Tests never read `.env`.

The README's Development section maps the codebase.

## Pull requests

- Branch from `main` and keep each PR to one change.
- Add or update tests in `test/` for behaviour changes. `npm test`, `npm run typecheck` and
  `npm run build` must pass; CI runs all three.
- Schema changes go in `server/db.ts` as a new additive migration. Never edit a released migration.
- Keep deployment-specific values (domains, hostnames, credentials) out of code, tests and docs.
  Everything environment-specific belongs in env vars documented in `.env.example`.
- Describe what changed and how you verified it. Screenshots help for UI changes.

## Conduct

Be respectful and constructive. This project follows the
[Contributor Covenant 2.1](https://www.contributor-covenant.org/version/2/1/code_of_conduct/).
