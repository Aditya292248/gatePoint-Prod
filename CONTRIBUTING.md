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

To work on one package, filter by its name, e.g. `pnpm --filter @gatepoint/gateway test`.

## Package notes

### `gateway/`: Express + Prisma service

Turbo runs `prisma generate` before the gateway's typecheck, test and build. If you run a gateway script directly, run `pnpm --filter @gatepoint/gateway generate` first.

To run the gateway itself, see the quickstart in the [README](README.md#quickstart). If you change `prisma/schema.prisma`, add a migration under `prisma/migrations/` in the same PR. Generate it against a local development database (from `gateway/`). `migrate dev` also needs permission to create a temporary shadow database:

```bash
pnpm exec prisma migrate dev --name <short_description>
```

Prisma cannot express partial indexes in `schema.prisma`, so hand-written SQL such as the `Policy_tenantId_policyIdentifier_enabled_key` index from `20261103120000` lives only in migrations. CI builds its test database with `prisma migrate deploy`, so a migration that does not apply to an empty database fails the build.

### `packages/policy/`: the policy engine (`@gatepoint/policy`)

Pure TypeScript with vitest tests; it must not import Prisma, Express or gateway code (a lint rule and `src/boundary.test.ts` check this). The gateway imports its built `dist/`, so run `pnpm --filter @gatepoint/policy build` before running gateway scripts directly. See [its README](packages/policy/README.md) for how evaluation works.

### `partner-sdk/`: the partner SDK (`@gatepoint/sdk`)

The SDK has no test suite yet; its build is the required check. `partner-sdk/dist/` is a build output and is not committed.

### `web-ui/`: React + Vite dashboard

`pnpm --filter @gatepoint/web dev` serves it at http://localhost:5173. Its production build is the required check.

### `create-gatepoint-app/`: scaffolder CLI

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

## Releasing

Releases use [changesets](https://github.com/changesets/changesets). Only `@gatepoint/sdk` and `create-gatepoint-app` are published; the root, `@gatepoint/gateway` and `@gatepoint/web` are private.

- If your PR changes a published package, run `pnpm changeset`, pick the packages and bump type, and commit the generated file in `.changeset/`.
- On every push to `main`, the release workflow opens or updates a "Version Packages" PR that applies pending changesets (`pnpm version-packages`): it bumps versions and writes each package's `CHANGELOG.md`. Merge it to cut a release. The workflow needs **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests** enabled. PRs it opens with the default token do not trigger CI, so close and reopen the PR (or push to it) to run the checks.
- `create-gatepoint-app` records the SDK version it is published with (its `workspace:*` devDependency on `@gatepoint/sdk` becomes an exact version at publish), and projects it generates outside a checkout depend on `^` that version. When an SDK release changes what generated projects need, add `create-gatepoint-app` to the same changeset so the CLI is republished with the new version.
- Publishing to npm is off until a maintainer creates the `@gatepoint` npm organization and adds an `NPM_TOKEN` repository secret (an npm automation token with publish rights). With the secret set, merging the "Version Packages" PR publishes the new versions.

## Reporting bugs and requesting features

Use the issue templates under **Issues → New issue**.

## Security issues

Do not open a public issue for a vulnerability. Follow [SECURITY.md](SECURITY.md) to report it privately.

## License

By contributing, you agree that your contributions are licensed under the [Apache License 2.0](LICENSE).
