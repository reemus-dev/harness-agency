# Changelog

> Sorted from newest to oldest

## [0.2.7]

No changes to the mod. Released with `@reemus/pi-agency` 0.2.7, which shares its version.

## [0.2.6]

Changed:

- Comments that instruct Biome, deno fmt, dprint, ESLint, markdownlint, markdown-link-check, rumdl, textlint, remark-lint, Vale, or cspell are stripped from agent files and partials, as are Prettier's `@format`, `@prettier`, `@noformat`, and `@noprettier`. The "Markdown formatting" section of the `@reemus/pi-agency` README lists them

Fixed:

- `prettier-ignore` and `oxfmt-ignore` comments are also stripped in a quote, at the start of a list item, and when the comment spans several lines. `unwrapProse` keeps the line breaks of a block under a comment that spans lines
- Fenced code keeps such comments, so a prompt can show how to use them

## [0.2.5]

No changes to the mod. Released with `@reemus/pi-agency` 0.2.5, which shares its version.

## [0.2.4]

No changes to the mod. Released with `@reemus/pi-agency` 0.2.4, which shares its version.

## [0.2.3]

No changes to the mod. Released with `@reemus/pi-agency` 0.2.3, which shares its version.

## [0.2.2]

No changes to the mod. Released with `@reemus/pi-agency` 0.2.2, which shares its version.

## [0.2.1]

No changes to the mod. Released with `@reemus/pi-agency` 0.2.1, which shares its version.

## [0.2.0]

Added:

- `unwrapProse`, set at the top level or per agent, joins the wrapped lines of each paragraph in an agent file and its partials before rendering, so a formatter's line width stays out of the prompt. Code, tables, HTML, hard breaks, and blocks under an ignore comment keep their line breaks. `oxfmt-ignore` comments are stripped like `prettier-ignore` ones

## [0.1.1]

No changes to the mod. Released with `@reemus/pi-agency` 0.1.1, which shares its version.

## [0.1.0]

First release: the mod renders Agency's default agent into Claude Code's system prompt, from the same agent files and settings as Agency on Pi.
