# Contributing

`main` is protected. Nobody pushes to it directly, including maintainers.

1. Branch off `main` (maintainers) or fork the repo (everyone else).
2. Make your change. Run `npm ci --ignore-scripts && npm test` locally.
3. Open a pull request. The `test` check must pass.
4. A maintainer reviews and merges. If `test` fails, the PR cannot merge.

Never replace the single-statement `INSERT` in `src/numbering.js` with a
SELECT-then-INSERT, and never drop the `deleted_records` arm of the slot
query. The README explains why. Tests in `tests/numbering.test.js` guard it.

Never commit `.dev.vars`, database backups, or any secret.

## Deploys

When a PR merges to `main` and `test` passes, GitHub Actions applies any new
database migrations and deploys the Worker to parts.sjsufsae.com. There is no
manual step. Contributors never touch Cloudflare credentials; they live in the
`production` environment, which only `main` can use.

Migrations run against the real database and cannot be undone. Add new ones as
new numbered files in `migrations/`. Never edit one that has already shipped.
