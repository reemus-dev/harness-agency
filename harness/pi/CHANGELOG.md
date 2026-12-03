# Changelog

> Sorted from newest to oldest

## [0.1.0]

Tested with Pi 1.6.1.

First release:

- Agents: reusable definitions that own the session's base instructions and can
  set its tools, model, thinking level, prompt sections, and skills
- The `subagent` tool, which runs an agent in a child Pi session in a Rex or
  Herdr tab and returns its result
- The `pi-agency` CLI, which starts, checks on, and collects the same subagents
  from any shell
