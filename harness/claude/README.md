# Agency for Claude Code

A Claude Code mod that renders an [Agency](../../README.md) agent into Claude
Code's system prompt.

## What it does

Before each turn of the main agent, the mod renders Agency's default agent for
Claude Code and arranges it with the sections Claude Code composed. It reads the
same folders as Agency on Pi: the global folder, `~/.agents/agency` or the one
`AGENCY_DIR` names, and `.agents/agency` in the session's project. Claude Code
loads no mod in a folder until you trust it. A `-p` session treats every folder
as trusted, so there the mod reads the project's folder unasked.

An agent file that uses no Claude Code tag is added after Claude Code's own
sections. Three tags and one setting change that:

| In the agent file or settings        | Effect                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------- |
| `{{% claude_section "id" %}}`        | Puts that section of Claude Code's prompt here, even an excluded one    |
| `{{% claude_sections_remaining %}}`  | Puts here every section that is neither placed nor excluded             |
| `{{% claude_cache_boundary %}}`      | Ends the part of the prompt that Claude Code caches across sessions     |
| `claude.excludeSections` in settings | Drops the sections it lists, or every section with `"*"`, unless placed |

The agent's own text becomes sections named `agency:text:<n>`, and each named
section becomes `agency:<section name>`.

The mod does not act on subagents or teammates. With no default agent it does
nothing. When a render fails, it shows a notice with the reason and leaves the
system prompt as Claude Code composed it.

The status line opens with the active agent's name. When your status command
pads its first row to the terminal's width, the name takes its columns from the
row's widest gap, so text aligned to the right edge stays in view.

## When an edit takes effect

Claude Code records the system prompt at a conversation's first request and
sends that record on every later turn. So an edit to an agent or to settings
reaches the prompt in a new session, or after `/clear` or `/compact`. Resuming a
session sends the recorded prompt.

To send each turn's render while you work on a prompt, start Claude Code with
`--system-prompt-snapshot off`. Each change then rewrites the prompt cache for
the whole conversation.

## `/ag-prompt`

`/ag-prompt` compares the system prompt the session sent with a fresh render,
and says whether they differ. It prints:

- a table of every section Claude Code composed, with its id, side, size, and
  whether Agency kept, placed, or excluded it. Section ids differ by model and
  change between releases, so read them here before you name one in a tag or in
  `claude.excludeSections`
- each name in a tag or in `claude.excludeSections` that matched no section
- the prompt's text, which depends on what the session sent:
  - When the sent prompt holds the fresh render, one view shows it section by
    section, then any text that follows the sections. Claude Code adds text
    there as it sends, and so does an edit that removed the end of the agent.
  - When the two differ, the sent prompt comes as the blocks Claude Code
    recorded, which carry no section ids, and the fresh render follows.
  - Before the first request, and in a session that keeps no transcript, only
    the fresh render is shown.

Claude Code draws the first 100,000 characters of one row and says how many it
left out.

In the fullscreen terminal layout and in the desktop app, the prompt's text
starts closed. Click `▸ Prompt text` to open it, and `▾ System prompt` to close
the whole report to one line. The terminal's main screen reports no click, so
the report starts open there.

## Requirements

- A Claude Code release that supports mods. The mod API is early access.
- Node.js 24 or newer on `PATH`. The mod runs its renderer as a Node script,
  because a mod itself cannot read files or load packages.

## Install

```text
/plugin marketplace add reemus-dev/harness-agency
/plugin install agency@harness-agency
```

## Try it

Start Claude Code in the fixture's project, with this checkout's mod built and
loaded for one session, and the fixture as the global Agency folder:

```sh
cd harness/claude/fixture/project
AGENCY_DIR="$PWD/../agency" mise run dev:claude
```

Ask for the Agency fixture marker. The fixture agent tells Claude to answer
`AGENCY-FIXTURE-7Q2`. The status line opens with `fixture`, and `/ag-prompt`
lists the sections of the prompt.

## License

[MIT](LICENSE)
