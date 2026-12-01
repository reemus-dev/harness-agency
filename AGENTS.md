# Agency

Agency gives coding agents swappable agent definitions and subagents. This npm
workspace, open source, ships three parts:

- a Pi extension and the `pi-agency` CLI, together in `packages/pi`
- a Claude Code mod

`packages/core` holds everything that needs no harness. It is private and
imports no harness package:

- `config/` loads settings and agent definitions
- `prompt/` renders an agent's prompt from variables the harness supplies
- `utils/` holds helpers that know nothing about Agency

Harness packages import the first two from `@reemus/harness-agency-core` and a
helper from `@reemus/harness-agency-core/utils/<module>`. A helper stays in a
harness package only when it needs that harness's types or packages.

## Design constraints

Each part's runtime decides what its code may use:

| Part            | Runs in                                                      | So the code                                                                                         |
| --------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Pi extension    | Pi's process: Node, or Bun when Pi is installed with Bun     | uses Node APIs only, never `Bun.*`                                                                  |
| Claude Code mod | Claude Code's sandbox: no Node, no DOM, I/O only through `$` | imports nothing from the other parts, and runs shared code as a Node script through `$.process.run` |
| CLI             | Node, from its shebang                                       | ships as JavaScript, since Node won't strip types under `node_modules`                              |

- Pi and Claude Code load TypeScript themselves. Run TypeScript yourself with
  `tsx`.
- The mod API is early access and may change between Claude Code releases
  without notice.

## Development

Install the toolchain with `mise install`, then the dependencies with
`mise run install`. `.mise.toml` is the authority for commands and tool
versions. Run the complete gate with:

```sh
mise run check
```

`mise run fix` applies oxlint's safe fixes and formats. npm installs exact
versions published at least 3 days ago, set in `.npmrc`.
