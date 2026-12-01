# Agency

**Swappable agent definitions and subagents for coding agents.** An agent is a
Markdown prompt template plus settings for its model, tools, and skills. Agency
loads those definitions and renders the prompt for the harness you run.

> Status: pre-release. Nothing is published to npm yet. The Pi extension and CLI
> are complete. The Claude Code mod is a proof of the shared renderer and loads
> only a fixture.

## What is in this repository

```text
   agent files and settings.yaml
                │
         packages/core
   loads config, renders prompts
        ┌───────┴────────┐
  packages/pi      packages/claude
  Pi extension     Claude Code mod
  pi-agency CLI
```

| Package                       | What it gives you                                                                                                           |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `@reemus/pi-agency`           | In Pi: agents that own the system prompt, subagents in multiplexer tabs, and the `pi-agency` CLI to run them from any shell |
| `@reemus/claude-agency`       | In Claude Code: the default agent's prompt added to the system prompt                                                       |
| `@reemus/harness-agency-core` | Private. The config loader and prompt renderer, built into both packages above                                              |

The Pi extension's full reference is in
[`packages/pi/README.md`](packages/pi/README.md): configuration layout,
settings, templates, commands, subagents, and the CLI.

## Requirements

- [mise](https://mise.jdx.dev) to install the pinned Node and npm
- [Pi](https://pi.dev) for the extension and the CLI. The CLI uses the Pi that
  `pi` on `PATH` runs, and needs Node.js 24 or newer
- Claude Code for the mod, with Node.js 24 or newer on `PATH`

## Development

Install the toolchain and the dependencies:

```sh
mise install
mise run install
```

Have Claude Code write the mod API types that the typecheck reads:

```sh
mise run claude:types
```

Run every check. This typechecks, lints, tests, builds, and checks what each
package would publish:

```sh
mise run check
```

[`AGENTS.md`](AGENTS.md) describes where code goes and what each runtime allows.

## License

[MIT](LICENSE)
