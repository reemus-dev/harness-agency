# Agency

**Swappable agent definitions and subagents for coding agents.** An agent is a
Markdown prompt template plus settings for its model, tools, and skills. Agency
loads those definitions and renders the prompt for the harness you run.

> Status: pre-release. Nothing is published to npm yet. The Pi extension and CLI
> are complete. The Claude Code mod builds on an early-access Claude Code API.

## What is in this repository

```text
   agent files and settings.yaml
                │
              core
   loads config, renders prompts
        ┌───────┴────────┐
   harness/pi      harness/claude
  Pi extension     Claude Code mod
  pi-agency CLI
```

| Package                       | What it gives you                                                                                                           |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `@reemus/pi-agency`           | In Pi: agents that own the system prompt, subagents in multiplexer tabs, and the `pi-agency` CLI to run them from any shell |
| `@reemus/claude-agency`       | In Claude Code: the default agent's prompt added to the system prompt                                                       |
| `@reemus/harness-agency-core` | Private. The config loader and prompt renderer, built into both packages above                                              |

The Pi extension's full reference is in
[`harness/pi/README.md`](harness/pi/README.md): configuration layout, settings,
templates, commands, subagents, and the CLI. The Claude Code mod's is in
[`harness/claude/README.md`](harness/claude/README.md).
[`docs/reference.md`](docs/reference.md) lists every settings key, template
variable, tag, command, and environment variable against each harness.

## Requirements

- [mise](https://mise.jdx.dev) to install the pinned Node and npm
- [Pi](https://pi.dev) for the extension and the CLI. The CLI runs the `pi` on
  `PATH`, and needs Node.js 24 or newer
- Claude Code for the mod, with Node.js 24 or newer on `PATH`
- macOS or Linux. Windows is unsupported and untested, so it is unlikely to work

## Development

Install the toolchain and the dependencies:

```sh
mise install
mise run install
```

Run the checks that need only Node. This typechecks, lints, tests, builds, and
checks what each package would publish:

```sh
mise run check:node
```

With a Claude Code that supports mods, have it write the mod API types once,
then run every check, the mod's hooks included:

```sh
mise run claude:types
mise run check
```

Run your working tree in Pi or Claude Code with the `dev:*` tasks, described in
[`AGENTS.md`](AGENTS.md#run-the-working-tree). That file also describes where
code goes and what each runtime allows.

## License

[MIT](LICENSE)
