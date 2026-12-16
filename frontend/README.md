# Millennium frontend

Next.js (App Router) + React + TypeScript. It talks to the Django backend
through a same-origin `/api/*` proxy (configured in `next.config.ts`), so the
browser sees one origin and session cookies stay first-party.

For the full stack (backend + database + this app) run `make dev` from the repo
root. To work on just the frontend against a running backend:

```bash
npm ci             # install exactly what package-lock.json records
npm run dev        # dev server at http://localhost:3000
npm run lint       # eslint
npm run typecheck  # tsc --noEmit over the whole tsconfig (covers *.test.tsx)
npm run test       # Vitest + React Testing Library
npm run build      # production build
npm run test:e2e   # Playwright smoke suite (see the root Makefile `make e2e`)
```

Set `BACKEND_URL` (see `.env.local.example`) to point the proxy at your backend;
under Docker Compose it defaults to the `backend` service.

The typed API client under `src/lib/api/generated/` is generated from the
backend's OpenAPI schema. Regenerate it from the repo root with
`make frontend-snapshot-schema` (refresh the schema) then `make frontend-gen-api`
(regenerate the client). Both the schema and the client are committed, and CI
fails if they drift from the backend serializers.

## Node and npm

Use the Node major in the root `.node-version`. fnm picks it up when it switches
versions on `cd`; otherwise run `fnm install` and `fnm use` from the repo root.
CI reads the same file and takes the newest release of that major. The Docker
stages use the matching `node:<major>-alpine` (dev) and `node:<major>-slim`
(build and runtime) tags.

npm must be 11.19.0 or later; the npm bundled with current Node releases of that
major qualifies. `engines.npm` in `package.json` together with
`engine-strict=true` in `.npmrc` makes an older npm stop with `EBADENGINE`
before it installs anything. This was checked on npm 10.8, 10.9, 11.16 and
11.17. npm 7 removes `node_modules` before refusing, and npm 6 may not refuse
at all.

Moving to a new Node major is one change: `.node-version`, the three `FROM`
tags in the `Dockerfile`, and `@types/node`. Docker reuses a cached base tag, so
after a base change rebuild with `--pull`, and renew the Compose dependency and
build-cache volumes:

```bash
docker compose -f infra/docker-compose.yml build --pull frontend
docker compose -f infra/docker-compose.yml up -d --no-deps --force-recreate --renew-anon-volumes frontend
```

## Dependency installation policy

The committed `.npmrc` holds no credentials. It sets:

- `strict-allow-scripts=true`: a dependency with install scripts that the
  `allowScripts` map in `package.json` does not cover fails the install with
  `ESTRICTALLOWSCRIPTS` instead of running its scripts.
- `dangerously-allow-all-scripts=false`: keeps a user-level npm config from
  switching that review off. An environment variable
  (`npm_config_dangerously_allow_all_scripts`) or a command-line flag still
  overrides the project file, so never set either.
- `allow-git`, `allow-remote`, `allow-directory` and `allow-file` to `none`:
  dependencies from git, tarball URLs, local directories or local tarballs are
  refused (`EALLOWGIT`, `EALLOWREMOTE`, `EALLOWDIRECTORY`, `EALLOWFILE`).
- `engine-strict=true`: enforces `engines`, including the npm floor above.

`allowScripts` denies the two packages npm flags as having install scripts:
`unrs-resolver@1.12.2`, whose postinstall downloads a native binding only when
the platform package is missing, and `fsevents@2.3.3` (macOS only), which the
registry flags although the published package ships a prebuilt binary. Both
load without their hooks. No hook is approved.

- When a hooked package changes version, `npm ci` stops with
  `ESTRICTALLOWSCRIPTS` on any platform that installs it, and the lockfile
  test below fails on every platform, until that exact version has an entry.
  Read the new hook first, add a provisional entry for the new version (deny
  it unless the package needs its hook), then run a clean install, the build
  and the tests, and keep the entry only if they pass. Approve or deny one
  exact version at a time.
- Keep the `"npm": false` entry. It keeps the map nonempty, which stops user or
  global script approvals from applying here. `npm install-scripts prune` can
  remove it, so do not run that blindly.
- Do not get past a refusal with `--force`, `--ignore-scripts`,
  `--dangerously-allow-all-scripts` or a global approval.

Two gaps remain in npm itself: `npm ci` still links a local directory dependency
that is already recorded in `package-lock.json`, and a Linux runner never
evaluates the install hook of a macOS-only package such as fsevents.
`src/lockfile-sources.test.ts` runs with `npm run test` in CI and covers both.
It fails when:

- an `npm-shrinkwrap.json` exists (npm would install from it instead of the
  lock);
- a locked package does not come from https://registry.npmjs.org/ with a
  complete integrity hash (sha512 today; a few old packages only have sha1). A
  bundled package counts when the registry tarball that bundles it has one;
- a package with an install script has no exact-version `allowScripts`
  decision, whatever platform the runner is on.

The test blocks the merge. It runs after `npm ci` in its CI job, so it does not
stop that job's own install.

CI installs without a package-manager cache, so every run downloads its
packages.
