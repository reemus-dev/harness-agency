# Changelog

> Sorted from newest to oldest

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
