# Agency for Claude Code

A Claude Code mod that adds an [Agency](../../README.md) agent's prompt to
Claude Code's system prompt.

> Status: pre-release and not published. The mod proves that Agency's renderer
> serves Claude Code. It loads Agency only from the folder you name, and this
> repository's fixture is the only supported one.

## What it does

Before each turn of the main agent, the mod renders the default agent of the
Agency folder you configured. It adds the result to the end of Claude Code's
system prompt:

| Rendered part        | Section id in Claude Code |
| -------------------- | ------------------------- |
| The agent's preamble | `agency:preamble`         |
| Each named section   | `agency:<section name>`   |

The mod changes nothing else in the prompt. It does not act on subagents or
teammates.

When a render fails, the mod shows a notice with the reason and leaves the
system prompt as Claude Code composed it.

## Requirements

- A Claude Code release that supports mods. The mod API is early access.
- Node.js 24 or newer on `PATH`. The mod runs its renderer as a Node script,
  because a mod itself cannot read files or load packages.

## Try it

Build the mod from the repository root:

```sh
mise run build
```

Start Claude Code with the mod loaded for one session, pointed at the fixture:

```sh
claude --plugin-dir harness/claude --settings '{"pluginConfigs":{"agency":{"options":{"root":"'"$PWD"'/harness/claude/fixture"}}}}'
```

Ask for the Agency fixture marker. The fixture agent tells Claude to answer
`AGENCY-FIXTURE-7Q2`.

## Option

| Option | Meaning                                                                                                                                                                                                                              |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `root` | Absolute path to a folder laid out like the fixture: its `home/` and `project/` each hold an `.agents/agency/` folder, and stand in for your home directory and your project. It has no default, and the mod does nothing without it |

## License

[MIT](LICENSE)
