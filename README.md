# Agency

**Swappable agent definitions and subagents for coding agents.** An agent is a
Markdown prompt template plus settings for its model, tools, and skills. Agency
loads those definitions and renders the prompt for the harness you run.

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

## Install

In Pi:

```sh
pi install npm:@reemus/pi-agency
```

The same package holds the `pi-agency` CLI, which runs Pi subagents from any
shell. Install the version Pi runs:

```sh
npm i -g @reemus/pi-agency
```

In Claude Code:

```text
/plugin marketplace add reemus-dev/harness-agency
/plugin install agency@harness-agency
```

## Requirements

- macOS or Linux. Windows is unsupported and untested, so it is unlikely to work
- [Pi](https://pi.dev) 1.6.1 or newer for the extension and the CLI. The CLI
  runs the `pi` on `PATH`
- Rex or Herdr for subagents, which run in its tabs
- Node.js 24 or newer on `PATH` for the CLI and the Claude Code mod
- For the mod, a Claude Code release that supports mods. The mod API is early
  access and may change between releases

## Development

Install [mise](https://mise.jdx.dev), which installs the pinned Node and npm.
Then install the toolchain and the dependencies:

```sh
mise install
mise run install
```

Run the checks that need only Node. This typechecks, lints, checks formatting,
tests, builds, and checks what each package would publish:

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
