# Agency

Agency gives coding agents swappable agent definitions and subagents. This npm
workspace holds three packages:

| Package                       | Folder           | Holds                                                        |
| ----------------------------- | ---------------- | ------------------------------------------------------------ |
| `@reemus/pi-agency`           | `harness/pi`     | the Pi extension in `src/` and the `pi-agency` CLI in `cli/` |
| `@reemus/claude-agency`       | `harness/claude` | the Claude Code mod                                          |
| `@reemus/harness-agency-core` | `core`           | everything that needs no harness. Private, never published   |

## Where code goes

`core` imports no harness package, and a lint rule enforces that:

- `config/` loads settings and agent definitions
- `prompt/` renders an agent's prompt from variables the harness supplies
- `utils/` holds helpers that know nothing about Agency

Harness packages import the first two from `@reemus/harness-agency-core` and a
helper from `@reemus/harness-agency-core/utils/<module>`. A helper stays in a
harness package only when it needs that harness's types or packages.

Each harness declares its own settings keys, `harness/pi/src/config.ts` and
`harness/claude/src/config.ts`, and the core loads them from their prefixed
form. The core builds the template variables every harness shares. Pi adds its
own in `harness/pi/src/prompt/`, and Claude Code adds none.

## Where facts go

Each kind of fact has one home. Other files link to it:

| File                          | Owns                                                                                                                                                        |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `README.md`                   | what Agency is, how to install it, and what it requires                                                                                                     |
| `harness/pi/README.md`        | how Agency behaves on Pi, for its users. It is the public contract                                                                                          |
| `harness/claude/README.md`    | how the mod behaves, for its users                                                                                                                          |
| `docs/reference.md`           | every settings key, variable, tag, command, and environment variable against each harness. Update it with any change to one                                 |
| `AGENTS.md`                   | what a change anywhere in the workspace needs: where code goes, what each runtime allows, builds, and commands                                              |
| `harness/pi/AGENTS.md`        | the Pi package's internals: layout, design decisions with their reasons, accepted limitations, and Pi's constraints. Read it before you change `harness/pi` |
| each package's `CHANGELOG.md` | what each release changed                                                                                                                                   |

## Design constraints

Each part's runtime decides what its code may use:

| Part            | Runs in                                                      | So the code                                                                                         |
| --------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Pi extension    | Pi's process: Node or Bun. A compiled Pi runs on Bun         | uses Node APIs only, never `Bun.*`, and imports Pi only by package name                             |
| Claude Code mod | Claude Code's sandbox: no Node, no DOM, I/O only through `$` | imports nothing from the other parts, and runs shared code as a Node script through `$.process.run` |
| CLI             | Node, from its shebang, with no Pi beside it                 | imports nothing from Pi, and ships as JavaScript, since Node won't strip types under `node_modules` |

- A compiled Pi keeps its code inside its executable, so the extension and the
  preflight helper import Pi only by package name, never a file from Pi's
  install folder. Where Pi exports nothing for a job, they go through what it
  does export: `harness/pi/src/prompt/pi-prompt.ts` has Pi's runner render a
  prompt. Tests may read Pi's files, since the installed package has them.
- The CLI reaches Pi only by running the `pi` on `PATH`. Children start that
  way. For the jobs that need Pi's own code, deciding project trust, checking
  extra Pi flags, and applying extension exclusions, `cli/pi-preflight.ts` has
  that `pi` load `cli/pi-preflight-helper.ts` as its only extension and answer.
  A module the CLI imports must therefore not import Pi, and the build fails if
  one does.
- The mod API is early access and may change between Claude Code releases
  without notice.

## Builds

Both published packages ship built JavaScript. `mise run build` writes each
package's `dist/` with the core and every dependency inlined:

| Package          | Output                                     | May import                    |
| ---------------- | ------------------------------------------ | ----------------------------- |
| `harness/pi`     | `dist/extension.mjs`, `dist/preflight.mjs` | Pi's packages, Node built-ins |
| `harness/pi`     | `dist/cli.mjs`                             | Node built-ins                |
| `harness/claude` | `dist/script.mjs`                          | Node built-ins                |

- `harness/pi/package.json` points Pi and the `pi-agency` bin at `dist/`. Tests
  run the source.
- Neither output ships Pi's packages. They are optional peers, so npm installs
  no copy beside Agency. A copy there would bind the extension to it in place of
  the running Pi. This checkout's `node_modules` holds such a copy, so see
  [Run the working tree](#run-the-working-tree).
- Pi supplies its own packages to the extension and to the preflight helper.
- The built CLI and the mod's script support Node 24 and newer.
- `harness/pi/src/package-dir.ts` is the one place that names the package
  folder. It relies on source and build output both sitting one level below that
  folder.

## Development

Install the toolchain with `mise install`, then the dependencies with
`mise run install`. `.mise.toml` is the authority for commands and tool
versions. `node_modules/.bin` is not on `PATH`, so run a tool through a
`mise run` task, or with `npx`.

Run the complete gate:

```sh
mise run check
```

It runs two groups, and each also runs alone: `check:node` needs only Node, and
`check:claude` needs a Claude Code with mod support. CI,
`.github/workflows/ci.yml`, runs only `check:node`, on Linux. `check:claude`
needs Claude Code, and `test:e2e` a multiplexer and a model, so the release task
runs both locally.

The mod's hooks typecheck and lint against API types that Claude Code writes
when it loads the mod. Write them before the first `check:claude`, and again
after a Claude Code update:

```sh
mise run claude:types
```

Tests sit beside their source, with two exceptions:

- `tests/` holds tests that span packages, such as the check that Pi and Claude
  Code render one agent to the same prompt. It also holds the Vitest tests of
  the mod's script, `claude-*.test.ts`, because `claude plugin test` runs every
  test file under the mod's folder.
- `harness/claude/tests/` holds the mod's hook tests. They run under
  `claude plugin test`, in the mod runtime, and stand in for the engine and the
  script.

npm installs exact versions published at least 3 days ago, set in `.npmrc`.

Some tests need a running Rex or Herdr: the launcher contract test, and the
end-to-end suites, which start real Pi sessions in its tabs and call a model.
They run only when asked:

```sh
mise run test:e2e
```

### Release

Both packages and `plugin.json` share one version. To release one, add a
`## [<version>]` entry to each package's `CHANGELOG.md`, commit it, and run:

```sh
mise run release <version>
```

`scripts/release.sh` runs it. From a clean `main` that matches `origin/main`, it
runs `check` and `test:e2e`, sets the version, commits, and pushes an annotated
tag whose message is the two changelog entries. If the push fails, it undoes its
release commit and tag. The tag starts `.github/workflows/release.yml`, which
refuses a tag that is not on `main`, publishes each package through npm trusted
publishing, skipping a version whose page on registry.npmjs.org already exists,
and creates the GitHub release from the tag's message.

### Run the working tree

Run this checkout's Agency only through these tasks. Each runs in the folder you
call it from and passes on extra arguments:

| Task                                  | Starts                                                                                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `mise run dev:pi`                     | Pi with `harness/pi/src/index.ts` in place of the installed Agency, and every other extension as configured (`scripts/dev-pi.ts`) |
| `mise run dev:pi-agency -- <command>` | The `pi-agency` CLI from source                                                                                                   |
| `mise run dev:claude`                 | A build, then Claude Code with this checkout's mod                                                                                |

From another project, name the checkout: `mise -C <checkout> run dev:pi`.

- Pi runs the TypeScript source, so an edit reaches it on Pi's `/reload` or a
  restart, with no build. Both Pi tasks set `AGENCY_PI_EXTENSION`, and Agency
  passes it to every subagent, so subagents run the same source.
- Never load `harness/pi` or its `dist/` into Pi. Pi binds a built file inside
  the checkout to the copy of Pi in `node_modules`, not to the running Pi. It
  binds TypeScript source to the running Pi.
- The mod runs `dist/script.mjs`, so an edit outside `hooks/` needs
  `mise run build`. The task has Claude Code reload the mod when its folder
  changes.
- `harness/claude/fixture` holds a global Agency folder, `agency/`, and a
  project, `project/`. To use it, as the mod's tests do, set `AGENCY_DIR` to the
  first and start in the second.
