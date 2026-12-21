# Changelog

> Sorted from newest to oldest

## [0.2.7]

Tested with Pi 1.10.0 and 1.11.0. Minimum Pi version likely 1.6.1.

Added:

- When Pi loads `pi-presentable`, the heading of a `subagent` call shows the agent, tool count, assignment, and any continuation ID

Changed:

- The shortcut for `/ag-reload` is `alt+shift+l`, not `alt+shift+r`
- An agent whose `pi.flags` hold a flag Agency controls, such as `--session`, `--mode`, or `--print`, is invalid. Such a flag used to reach the subagent's `pi` command, where it could replace the session Agency follows

Fixed:

- `pi-agency` rejects a flag Agency controls after `--` when its value is missing, such as a trailing `--session`
- A Pi flag that lacks its value no longer takes the trust flag Agency adds to a subagent whose extensions it selects
- With no default model saved in Pi, a preview of an inactive agent that uses `model: default` gives `modelId` and `modelProvider` the session's model, as Pi's `model` section does. They were null

## [0.2.6]

Tested with Pi 1.10.0. Minimum Pi version likely 1.6.1.

Changed:

- Comments that instruct Biome, deno fmt, dprint, ESLint, markdownlint, markdown-link-check, rumdl, textlint, remark-lint, Vale, or cspell are stripped from agent files and partials, as are Prettier's `@format`, `@prettier`, `@noformat`, and `@noprettier`. The README's "Markdown formatting" section lists them

Fixed:

- `prettier-ignore` and `oxfmt-ignore` comments are also stripped in a quote, at the start of a list item, and when the comment spans several lines. `unwrapProse` keeps the line breaks of a block under a comment that spans lines
- Fenced code keeps such comments, so a prompt can show how to use them

## [0.2.5]

Tested with Pi 1.10.0. Minimum Pi version likely 1.6.1.

Added:

- Agency warns when an extension adds a context file after Agency has rendered a custom `project_context` section, which leaves the file out of the prompt. The README's "Extension order" section says which extensions to load before Agency and which after

Changed:

- With `base: none`, a subagent loads Agency after the extensions its agent includes, not before them. An included extension can now supply what a template reads, such as context files, but no longer changes what Agency rendered
- After a session's first turn, `/ag-resources` lists the context files loaded for the last turn, with those that extensions added, and marks each one that is not in the prompt
- The local previews of `/ag-prompt` and `/ag-context` say that they leave out every change from other extensions, such as added context files

Fixed:

- A subagent whose agent excludes extensions keeps Agency's place in the load order. Agency used to load first, so a context file that another extension adds was missing from a custom `project_context` section
- `/ag-context` counts the system prompt and tools of GPT-5.6 and newer OpenAI models, whose baseline it showed as empty
- Request capture reads Anthropic requests that add a tool's full definition during the conversation
- With `AGENCY_PI_EXTENSION` set, a subagent no longer loads a second Agency that Pi's settings name by its entry file

## [0.2.4]

Tested with Pi 1.10.0. Minimum Pi version likely 1.6.1.

Fixed:

- On Pi 1.9.1 and newer, `/ag-prompt <agent>` previews of an inactive agent name that agent's model in Pi's `model` section, not the session's

Changed:

- The README describes the `model` section Pi adds from 1.9.1, even with a custom base, and how a template places or replaces it

## [0.2.3]

Tested with Pi 1.9.0. Minimum Pi version likely 1.6.1.

Added:

- Request capture, which `/ag-context`, `/ag-prompt-current` and `/ag-prompt-last` use, reads Google AI Ultra requests (Pi's `google-interactions` API). It follows Pi's source and is untested against a live Ultra request

Changed:

- The README lists the Pi APIs whose requests Agency decodes, and says that when an API or model takes no mid-conversation instructions, the capture shows the instructions Pi merged

## [0.2.2]

Tested with Pi 1.9.0. Minimum Pi version likely 1.6.1.

Changed:

- The local previews of `/ag-prompt` and `/ag-context` say that they leave out sections other extensions add, such as Pi's `codemode` and `mcp_servers`
- The README says that from Pi 1.9.0 an agent's `pi.tools` cannot keep `codemode` or `tool_search` inactive while an MCP server needs them, and points subagents to `--exclude-tools`

## [0.2.1]

Tested with Pi 1.9.0. Minimum Pi version likely 1.6.1.

## [0.2.0]

Tested with Pi 1.8.0. The minimum stays Pi 1.6.1.

Added:

- `unwrapProse`, set at the top level or per agent, joins the wrapped lines of each paragraph in an agent file and its partials before rendering, so a formatter's line width stays out of the prompt. Code, tables, HTML, hard breaks, and blocks under an ignore comment keep their line breaks. `oxfmt-ignore` comments are stripped like `prettier-ignore` ones
- On Pi 1.8.0 and newer, a subagent's model usage counts toward the parent session's footer cost and session stats

Changed:

- A terminal that restarts no longer reopens a subagent's tab, where the subagent would run without its Agency environment as a primary session
- `--agent-dir` in an agent's `pi.flags` makes the agent invalid, and `pi-agency start` and `continue` reject it after `--`. A subagent uses its parent's Pi config folder

Fixed:

- A subagent started from a Pi with `--agent-dir` or a one-off `PI_CODING_AGENT_DIR` uses that config folder, instead of `~/.pi/agent` with trust and extensions resolved in another folder
- `pi-agency` prints one error line and a pointer to `--help` for a command line it rejects, and exits 2

## [0.1.1]

Tested with Pi 1.6.1.

Fixed:

- `pi --approve` and `pi --no-approve` decide project trust even when started from another Agency session's shell, which used to pass its own decision on
- `pi-agency start` and `continue` ask Pi for the project trust decision even in a folder without `.agents/agency`, so the child's own subagents keep the project's Pi extensions and settings
- A subagent whose Pi compacts its context before the first turn no longer fails with a timeout. The timeout now ends once Pi starts the task's run, instead of at its first turn.
- A subagent from another Agency version refuses its task and names both versions, whatever its request looks like
- `pi-agency` rejects an option placed before the command, and an empty value for an option that takes one
- The tool description says the result includes a continuation id, rather than ending with one

## [0.1.0]

Tested with Pi 1.6.1.

First release:

- Agents: reusable definitions that own the session's base instructions and can set its tools, model, thinking level, prompt sections, and skills
- The `subagent` tool, which runs an agent in a child Pi session in a Rex or Herdr tab and returns its result
- The `pi-agency` CLI, which starts, checks on, and collects the same subagents from any shell
