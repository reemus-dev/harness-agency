# Agency

Agency gives coding agents swappable agent definitions and subagents. This npm
workspace holds three packages:

| Package                       | Folder            | Holds                                                        |
| ----------------------------- | ----------------- | ------------------------------------------------------------ |
| `@reemus/pi-agency`           | `packages/pi`     | the Pi extension in `src/` and the `pi-agency` CLI in `cli/` |
| `@reemus/claude-agency`       | `packages/claude` | the Claude Code mod                                          |
| `@reemus/harness-agency-core` | `packages/core`   | everything that needs no harness. Private, never published   |

## Where code goes

`packages/core` imports no harness package, and a lint rule enforces that:

- `config/` loads settings and agent definitions
- `prompt/` renders an agent's prompt from variables the harness supplies
- `utils/` holds helpers that know nothing about Agency

Harness packages import the first two from `@reemus/harness-agency-core` and a
helper from `@reemus/harness-agency-core/utils/<module>`. A helper stays in a
harness package only when it needs that harness's types or packages.

Each harness builds its own template variables: `packages/pi/src/prompt/` for
Pi, `packages/claude/src/render.ts` for Claude Code.

## Design constraints

Each part's runtime decides what its code may use:

| Part            | Runs in                                                      | So the code                                                                                         |
| --------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Pi extension    | Pi's process: Node, or Bun when Pi is installed with Bun     | uses Node APIs only, never `Bun.*`                                                                  |
| Claude Code mod | Claude Code's sandbox: no Node, no DOM, I/O only through `$` | imports nothing from the other parts, and runs shared code as a Node script through `$.process.run` |
| CLI             | Node, from its shebang                                       | ships as JavaScript, since Node won't strip types under `node_modules`                              |

- The mod API is early access and may change between Claude Code releases
  without notice.
- The mod loads Agency only from the folder its `root` option names. In this
  repo that is `packages/claude/fixture`.

## Builds

Both published packages ship built JavaScript. `mise run build` writes each
package's `dist/` with the core and every dependency inlined:

| Package           | Output                               | May import                    |
| ----------------- | ------------------------------------ | ----------------------------- |
| `packages/pi`     | `dist/extension.mjs`, `dist/cli.mjs` | Pi's packages, Node built-ins |
| `packages/claude` | `dist/render.mjs`                    | Node built-ins                |

- `packages/pi/package.json` points Pi and the `pi-agency` bin at `dist/`, so
  build before you run Pi or the CLI against a change. Tests run the source.
- Neither output ships Pi's packages. They are optional peers, so npm installs
  no copy beside Agency. A copy there would bind the extension to it in place of
  the running Pi.
- Pi supplies its own packages to the extension. The CLI's entry, `cli/bin.ts`,
  finds the Pi that `pi` on `PATH` runs and resolves them from there.
- The built CLI and the mod's script support Node 24 and newer.
- `packages/pi/src/package-dir.ts` is the one place that names the package
  folder. It relies on source and build output both sitting one level below that
  folder.

## Development

Install the toolchain with `mise install`, then the dependencies with
`mise run install`. `.mise.toml` is the authority for commands and tool
versions.

The mod's hooks typecheck against API types that Claude Code writes when it
loads the mod. Write them once, and again after a Claude Code update:

```sh
mise run claude:types
```

Run the complete gate, which also builds and checks what each package would
publish:

```sh
mise run check
```

Tests sit beside their source, with two exceptions:

- `tests/` holds tests that span packages, such as the check that Pi and Claude
  Code render one agent to the same prompt.
- `packages/claude/tests/` holds the mod's hook tests. They run under
  `claude plugin test`, in the mod runtime, and stand in for the engine and the
  render script.

`mise run fix` applies oxlint's safe fixes and formats. npm installs exact
versions published at least 3 days ago, set in `.npmrc`.

The end-to-end suites start real Pi sessions in Rex or Herdr tabs and call a
model. They run only when asked:

```sh
mise run build && AGENCY_E2E=1 vitest run packages/pi/cli/e2e.test.ts packages/pi/src/subagent-tool/e2e.test.ts
```

Try the mod without installing it. The settings pass its `root` option:

```sh
claude --plugin-dir packages/claude --settings '{"pluginConfigs":{"agency":{"options":{"root":"'"$PWD"'/packages/claude/fixture"}}}}'
```
