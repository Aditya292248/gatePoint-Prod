# Contributing to Gatepoint

Thanks for helping out. This guide covers local setup, the checks to run before opening a pull request, and how we review changes.

By participating you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Prerequisites

- Node.js 24 or newer
- pnpm, at the version pinned in the root `package.json` (`corepack enable` installs it)
- PostgreSQL. The gateway needs it at runtime; its unit tests do not.

The repository is a pnpm workspace with one lockfile. Install once at the root, then run every package's checks with turbo:

```bash
pnpm install
pnpm turbo run lint typecheck test build   # the same checks CI runs
pnpm format:check                          # CI also checks formatting; `pnpm format` fixes it
```

To work on one package, filter by its name, e.g. `pnpm --filter @conduit/gateway test`.

## Package notes

### `gateway/`: Express + Prisma service

Turbo runs `prisma generate` before the gateway's typecheck, test and build. If you run a gateway script directly, run `pnpm --filter @conduit/gateway generate` first.

To run the gateway itself, see the quickstart in the [README](README.md#quickstart). If you change `prisma/schema.prisma`, add a migration under `prisma/migrations/<timestamp>_<name>/migration.sql` in the same PR. There is no baseline migration yet, so `prisma migrate dev` fails; generate the SQL from the schema change instead (from `gateway/`):

```bash
git show main:gateway/prisma/schema.prisma > /tmp/old.prisma
pnpm exec prisma migrate diff --from-schema-datamodel /tmp/old.prisma --to-schema-datamodel prisma/schema.prisma --script
```

### `partner-sdk/`: the partner SDK (npm package `conduit`, renamed in a follow-up)

The SDK has no test suite yet; its build is the required check. `partner-sdk/dist/` is a build output and is not committed.

### `web-ui/`: React + Vite dashboard

`pnpm --filter gatepoint-web-ui dev` serves it at http://localhost:5173. Its production build is the required check.

### `create-agent-gateway-app/`: scaffolder CLI

Tests run with `node --test`.

## Branches and pull requests

- Keep PRs small and about one topic. Split unrelated fixes into separate PRs.
- Branch from `main` and use a descriptive branch name.
- Use a [Conventional Commits](https://www.conventionalcommits.org/) PR title, scoped to the package where it fits:
  - `fix(gateway): reject approvals for calls that are not pending`
  - `feat(partner-sdk): ...`
  - `chore(web-ui): ...`
  - `docs: ...`
- PRs are squash-merged, so the PR title becomes the commit message on `main`.
- Every PR names its negative-case test: the test that shows what is now rejected or prevented, not only that the happy path works. If a change has none (docs, for example), say so in the PR.
- Fill in the [pull request template](.github/pull_request_template.md) and list the checks you ran.

## Reporting bugs and requesting features

Use the issue templates under **Issues → New issue**.

## Security issues

Do not open a public issue for a vulnerability. Follow [SECURITY.md](SECURITY.md) to report it privately.

## License

By contributing, you agree that your contributions are licensed under the [Apache License 2.0](LICENSE).
