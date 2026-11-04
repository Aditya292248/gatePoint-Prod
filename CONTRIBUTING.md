# Contributing to Gatepoint

Thanks for helping out. This guide covers local setup, the checks to run before opening a pull request, and how we review changes.

By participating you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Prerequisites

- Node.js 20 or newer, with npm
- PostgreSQL. The gateway needs it at runtime; its unit tests do not.

There is no root workspace install. Each package has its own `package.json` and lockfile, so run the commands below inside the package you are changing.

## Package setup and checks

### `gateway/`: Express + Prisma service

```bash
cd gateway
npm ci
npx prisma generate
npm test            # vitest unit tests, no database required
npx tsc --noEmit    # type check
```

To run the gateway itself, see the quickstart in the [README](README.md#quickstart). If you change `prisma/schema.prisma`, add a migration under `prisma/migrations/<timestamp>_<name>/migration.sql` in the same PR. There is no baseline migration yet, so `prisma migrate dev` fails; generate the SQL from the schema change instead:

```bash
git show main:gateway/prisma/schema.prisma > /tmp/old.prisma
npx prisma migrate diff --from-schema-datamodel /tmp/old.prisma --to-schema-datamodel prisma/schema.prisma --script
```

### `partner-sdk/`: the partner SDK (npm package `conduit`, renamed in a follow-up)

```bash
cd partner-sdk
npm ci
npm run build       # tsc, output to dist/
```

The SDK has no test suite yet; `npm run build` is the required check. `partner-sdk/dist/` is committed, so if you change `src/`, rebuild and commit the updated `dist/` in the same PR.

### `web-ui/`: React + Vite dashboard

```bash
cd web-ui
npm ci
npm run dev         # http://localhost:5173
npm run build       # production build, the required check
```

### `create-agent-gateway-app/`: scaffolder CLI

```bash
cd create-agent-gateway-app
npm ci
npm test            # node --test
```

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
