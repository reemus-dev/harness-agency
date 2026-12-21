# Agency

Agency is a Pi extension for switching between reusable agent definitions. An
active Agency agent can set the session's tools, model, thinking level, and base
instructions, contribute named prompt sections, and select which loaded skills
appear in the prompt.

An agent definition pairs settings under `agents.<id>` in `settings.yaml` with a
prompt-only `agents/<id>.md` file. The same definition can be selected
interactively, configured as a default, and rendered with local templates.

## Install

```sh
pi install npm:@reemus/pi-agency
```

Subagents run in Rex or Herdr tabs, so they need one of them running. To run
subagents from any shell, install the [`pi-agency` CLI](#pi-agency-cli) too.

## Current scope

Agency supports **primary-session agents**: agent definitions that own the main
Pi session's base instructions and optionally adjust tools, model, thinking
level, and skills.

Agency also supports **subagents**: the same definitions activated in a
standalone child session (`pi` started with `AGENCY_SUBAGENT_ID` set to the
agent's id), plus a `subagent` tool that lets a primary session spawn one and
collect its result. The `pi-agency` CLI starts and collects the same children
from any shell, such as Claude Code or a plain terminal. A subagent is a runtime
topology, not a separate prompt format. Child sessions expose a control socket
for status, abort, and completion.

## Configuration layout

Agency loads configuration from a global directory and the current project. The
`AGENCY_DIR` environment variable names another global directory in place of
`~/.agents/agency`, and sessions and state follow it:

```txt
~/.agents/agency/
  settings.yaml
  agents/
    planner.md
  templates/
    shared-style.md

<project>/.agents/agency/
  settings.yaml
  agents/
    reviewer.md
  templates/
    context.md
```

Rules:

- Settings files may be named `settings.yaml` or `settings.yml`. If both exist
  in one scope, `settings.yaml` wins.
- Agent files are read recursively from `agents/`. Directory symlinks are not
  traversed.
- Agent files must be Markdown files. The `.md` extension is matched
  case-insensitively.
- Template files are read from `templates/` only. Nested directories are
  ignored.
- Template files must use the lowercase `.md` extension.
- An agent's ID is its filename stem regardless of its containing directory. For
  example, both `planner.md` and `teams/planner.md` have ID `planner`.
- Agent prompt files are registered in lexicographic path order. A later prompt
  replaces an earlier prompt with the same ID and produces a warning. Project
  prompts are registered after global prompts, so a project prompt replaces the
  global prompt for that ID independently of the agent's settings.
- Agent settings live under `agents.<id>` in `settings.yaml`, where `<id>` is
  the prompt filename stem. Project settings shallow-merge over global settings
  for the same ID, one supplied property at a time.
- Project templates override global templates with the same extensionless name.

### Project trust

A project's `.agents/agency` can give an agent flags, environment variables, and
extensions that run when a subagent starts. Agency therefore reads it only in a
project Pi trusts. Pi asks about trust only when a folder holds a resource it
protects, such as `.pi/settings.json` or `.agents/skills`, and trusts any other
folder without asking. So Agency decides for itself, in this order:

1. `--approve` or `--no-approve` given to Pi.
2. Pi's own decision, when Pi found a protected resource. A "trust once" answer
   counts.
3. A decision saved for the folder or a parent, which `/trust` writes.
4. `defaultProjectTrust`, where only `always` trusts.

In a project it does not trust, Agency loads the global config alone, so an
agent the project overrides runs as the global agent, and the project's own
agents are absent. A notice says so in a primary session at startup and on
`/ag-reload`. Run `/trust` and restart Pi to load the project's config.

A primary session decides afresh each time Pi starts, so its own `--approve` or
`--no-approve` always counts. It then keeps that decision across `/reload`,
`/ag-reload`, a new session, resume, and fork. A subagent follows its parent's
decision.

## Settings

In `settings.yaml`, each key that belongs to Pi carries the `pi.` prefix, such
as `pi.models`. A key without a prefix means the same on every harness. Tables
show each key as you write it, and the text names Pi's keys without the prefix.
The [reference](../../docs/reference.md) lists every key against each harness.

Example `settings.yaml`:

```yaml
defaultAgent: planner
pi.tools: {include: [grep]}
pi.skills: {base: all}
disableAgents:
  - frontend-designer
  - code-reflector
agents:
  planner:
    name: Planner
    description: Plans grounded implementation work
    mode: primary
    pi.models:
      - model: anthropic/claude-sonnet-4-5
        thinking: high
    pi.tools:
      include: [read, grep, find, ls]
      exclude: [bash, write, edit]
    # Skills use the top-level selection.
```

`defaultAgent` controls the startup agent when the current session has no saved
Agency selection.

Values:

- `defaultAgent: <id>` selects that agent at startup.
- `defaultAgent: null` explicitly disables any inherited default and uses plain
  Pi.
- Missing `defaultAgent` means no default from that scope.
- `pi.defaultAgent` replaces `defaultAgent` on Pi, with the same values. Use it
  when Pi and another harness start with different agents.

Set `AGENCY_AGENT_ID` to select a primary-session startup agent for one Pi
process:

```bash
AGENCY_AGENT_ID=general-v1 pi
```

The environment selection is not persisted. Startup precedence is
`AGENCY_AGENT_ID`, the session's saved `/ag-set` choice, `defaultAgent`, then
Default Pi. The selected definition must have `mode: primary` or `mode: all`. If
it is unavailable, invalid, disabled, or subagent-only, Agency warns and
continues through the remaining startup choices. A blank value is treated as
unset. `AGENCY_SUBAGENT_ID` still selects subagent mode and takes precedence.

`disableAgents` removes definitions with matching agent IDs from Agency's loaded
catalog. IDs are exact, case-sensitive filename stems. Disabled agents are not
available for primary selection, prompt previews, defaults, or subagent
spawning, and do not produce invalid-definition or duplicate-ID warnings.
Unknown IDs have no effect.

Project top-level settings override global settings key-by-key. A project
`disableAgents` array replaces the global array. Omitting it inherits the global
array, while `disableAgents: []` clears it. For an entry under `agents`, each
project-supplied property replaces the corresponding global property. Maps and
arrays are replaced wholesale rather than deep-merged. Omitted properties are
inherited, and schema defaults are applied only after the effective entry is
merged.

Top-level `pi.tools`, `pi.skills`, and `unwrapProse` are optional defaults for
agent definitions. For each property, the first supplied value wins:

1. Project agent property
2. Global agent property
3. Project top-level property
4. Global top-level property
5. Preserve active tools, expose all loaded skills, and keep prose line breaks

Maps replace wholesale. An agent's `pi.tools: {}` clears inherited tool
modifiers, and `pi.skills: {base: default}` restores the loaded skill selection.
These defaults apply to Agency agents, not plain Pi sessions.

Malformed YAML or an invalid settings-file envelope, including unknown top-level
keys or a non-map `agents` value, is a file error that aborts config loading.
Invalid individual `agents.<id>` entries warn and are excluded without
preventing valid sibling entries from loading. An invalid project override owns
its ID and does not fall back to a valid global definition. If the configured
default agent is missing, disabled, invalid, or subagent-only
(`mode: subagent`), Agency warns and falls back to Default Pi.

Interactive choices made with `/ag-set` are saved in the current session branch
and take precedence over `defaultAgent`. Choosing Default Pi is also saved, so
the default is not re-applied on reload, resume, or fork.

## Agent definitions

Each definition has two parts joined by filename ID:

```txt
.agents/agency/agents/planner.md  →  settings.yaml agents.planner
```

The Markdown file is the complete prompt template:

```md
You are a planning-focused Pi coding agent.

{{% render "shared-style" %}}
```

Agency reads the entire Markdown file as prompt content. It does not parse
frontmatter. A leading `---` block, if present, is literal prompt text.

Supported `agents.<id>` settings:

| Field           | Type                                  | Meaning                                                                                                             |
| --------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `name`          | string                                | Optional display label. The filename stem remains the agent ID.                                                     |
| `description`   | string                                | Optional description, shown in the selector and to an agent that can spawn this one.                                |
| `harnesses`     | array of `pi` and `claude`            | Optional. The harnesses the agent is for. Absent means every harness.                                               |
| `mode`          | `"primary"`, `"subagent"`, or `"all"` | Required. Where the agent is usable. See [Agent modes](#agent-modes).                                               |
| `pi.models`     | non-empty model-target array          | Required. Model, thinking, and optional env targets. See [Model targets and variants](#model-targets-and-variants). |
| `pi.variants`   | map of named subagent variants        | Optional model-target pools selected by the subagent tool.                                                          |
| `pi.tools`      | include/exclude map                   | Active tool declaration modifiers. See [Tools](#tools).                                                             |
| `pi.skills`     | resource selection map                | Loaded skills exposed to the agent prompt.                                                                          |
| `pi.extensions` | resource selection map                | Extensions loaded only when Agency spawns a subagent.                                                               |
| `pi.flags`      | string array                          | Subagent spawning: extra CLI flags appended to the child spawn command. `--agent-dir` makes the agent invalid.      |
| `pi.env`        | string-to-string map                  | Subagent spawning: base environment variables merged into the child process.                                        |
| `metadata`      | free-form map                         | Arbitrary user data. The escape hatch for extra keys under strict validation.                                       |
| `unwrapProse`   | boolean                               | Optional. Joins wrapped prose lines before rendering. See [Markdown formatting](#markdown-formatting).              |

`mode` and a non-empty `models` array are required after global and project
settings merge. The remaining defaults are applied after that merge:
`variants: {}`, `extensions: {base: default}`, `flags: []`, `env: {}`, and
`metadata: {}`. Each model target defaults its `env` to `{}`. `tools` and
`skills` remain optional.

`extensions`, `flags`, and `env` apply when the agent is spawned as a subagent.

A subagent can configure its extensions through `env`, such as the mode of a
permission extension:

```yaml
pi.env:
  MY_EXT_PERMISSION_MODE: ask
```

These values apply only to Agency-spawned child processes. They do not configure
a definition when it is active in a primary session or during a manual subagent
launch.

Within a model target, `default` means Pi's global default model or thinking
level from `settings.json`. Applying an agent does not move those global
defaults. "Default Pi" restores the tools active before the session first
applied an agent, including after a resume.

### Model targets and variants

Every agent defines at least one model and thinking pair:

```yaml
pi.models:
  - model: openai/gpt-5.6-luna
    thinking: high
```

A subagent pool with multiple targets uses equal round-robin selection for each
new conversation:

```yaml
pi.models:
  - model: synthetic/hf:moonshotai/Kimi-K3
    thinking: max
  - model: kimi-code/kimi-k3
    thinking: high
  - model: opencode-go/glm-5.2
    thinking: xhigh
```

Each target can override the base agent environment for the child process:

```yaml
pi.models:
  - model: kimi-coding/k3-256k
    thinking: high
  - model: synthetic/hf:zai-org/GLM-5.2
    thinking: max
  - model: openai/gpt-5.6-sol
    thinking: high
    env:
      MY_EXT_PERMISSION_MODE: allow
pi.env:
  MY_EXT_PERMISSION_MODE: ask
```

Target values override matching base `env` values. Agency's control variables
override both. The selected target's overrides apply equally to top-level and
variant pools.

The cursor is coordinated across Agency processes sharing the same global Agency
folder. State lives in that folder, under
`state/<agent-definition-path-slug>/round-robin.json`. Each agent's default pool
and named variant pools advance independently. Single-target pools do not write
cursor state.

Variants let the primary agent select a task-appropriate model pool while
retaining the same subagent prompt and capabilities:

```yaml
pi.variants:
  large:
    description: Use for difficult synthesis and high-risk work
    models:
      - model: openai/gpt-5.6-sol
        thinking: high
```

In a fresh primary session, Agency uses the first top-level target and ignores
variants. Explicit startup `--model` and `--thinking` flags override their
matching target properties during automatic agent activation. The flags are
independent, and `--model <model>:<thinking>` overrides both.

When Pi reloads, resumes, forks, or reopens an existing session, Agency restores
the agent's prompt and tools while preserving Pi's session model and thinking
level. A later `/ag-set` or `/ag-reload` applies the complete target because it
is an explicit user action. Other Pi flags keep their existing Agency behavior.

For `mode: all`, primary use follows the first-target rule while subagent use
gets round-robin and variants. Manual subagent launches do not allocate a
target.

An agent ID must have both a Markdown prompt and an effective `agents.<id>`
settings entry. If either is missing, or if the merged settings are invalid,
Agency warns and excludes that agent. Invalid siblings remain available.
Per-agent validation is strict, so unknown fields exclude that agent. Put
arbitrary user data under `metadata`. Empty Markdown files can load, but prompt
rendering rejects empty base instructions.

### Agent modes

`mode` controls where a definition is usable:

- `subagent` hides the agent from `/ag-set` in primary sessions and from
  `defaultAgent` startup selection — it exists only to run as a subagent.
- `primary` is rejected by `AGENCY_SUBAGENT_ID` and hidden from `/ag-set` in
  subagent sessions.
- `all` allows both.

Prompt preview commands (`/ag-prompt`) list all agents regardless of mode.

### Tools

`tools` accepts optional `include` and `exclude` arrays. Agency starts from Pi's
live active tool set, adds matching includes, then removes matching exclusions.
Selectors match registered tool names with glob support. Exclusions win,
duplicates are removed, and unmatched selectors warn.

```yaml
pi.tools:
  include: [grep, find, ls]
  exclude: [powershell]
```

These modifiers control the active set, not execution permissions. Pi normally
declares active tools to the model, so including a deferred tool activates its
declaration. Presentation hooks such as codemode-only mode can hide active
declarations. Otherwise, Pi preserves each tool's direct, deferred, or codemode
exposure. Deferred and codemode tools can remain callable when excluded from the
active set, and other extensions or tool search can activate them later. From Pi
1.9.0, Pi's MCP extension activates `codemode` or `tool_search` before every
prompt while an enabled server needs it, so excluding either here does not hold.
To keep one from a subagent, use the exclusion flag below.

Omitted modifiers leave the live selection unchanged. Switching agents can
therefore inherit the previous agent's selection. Removing an exclusion does not
reactivate a tool unless it is included or activated elsewhere.

For execution restrictions in Agency-spawned children, use Pi's exclusion flag,
which takes tool names and `*` patterns:

```yaml
pi.flags: ["--exclude-tools", "powershell,grep"]
```

Pi excludes these names from runtime availability, including later registrations
and codemode calls. Agency reapplies the current definition's flags on every
continuation. Do not repeat these names in tool selectors: they are absent from
the registry and would produce unmatched-selector warnings. Primary sessions use
their existing permission configuration. Definition flags apply only to
Agency-spawned children, not manual `AGENCY_SUBAGENT_ID` launches.

### Skills and extensions

`skills` and `extensions` accept a map with required `base` and optional
`include` and `exclude` arrays. Omitted skills use top-level defaults, or all
loaded skills when no default is supplied. Omitted extensions use normal Pi
discovery. Scalar and array shorthand are not accepted.

| Base      | Skills             | Extensions                          |
| --------- | ------------------ | ----------------------------------- |
| `all`     | Every loaded skill | Normal discovery, same as `default` |
| `default` | Every loaded skill | Normal discovery                    |
| `none`    | Empty set          | Agency only                         |

Selection is `(base ∪ include) − exclude`. Exclusions win, duplicates are
removed, and Agency remains mandatory in spawned children.

```yaml
pi.skills:
  base: none
  include: ["author-*", .agents/skills/local-review/SKILL.md]
  exclude: [author-compress]
pi.extensions:
  base: default
  include: [./extensions/extra.ts, npm:pi-extra-package]
  exclude: [npm:pi-observational-memory, builtin:mcp]
```

Use `{base: none}` for an empty selection, or add `include` for explicit-only
selection. Skill selectors match loaded names with globs or exact skill-file
paths. They do not load files, and unmatched selectors are ignored. Relative
skill paths resolve from the session cwd.

Extension includes accept Pi `-e` sources unchanged. A local file loads one
extension. A package source or local package directory loads every resource it
contributes, including extensions, skills, prompt templates, and themes. Bare
names are local paths, so prefix npm packages with `npm:`. Git and URL includes
also work because Pi resolves them.

Built-in extensions use `builtin:llama.cpp`, `builtin:codemode`,
`builtin:tool-search`, and `builtin:mcp`. Discovery respects Pi settings that
disable a built-in. An explicit include can enable it, and an Agency exclusion
wins over that include.

Extension exclusions accept built-in identifiers, npm package sources, and local
files or directories. Excluding a package removes every resource it contributes
before child startup. Excluding a file removes that extension entry. npm package
matching ignores the version. Git and URL exclusions are unsupported. Relative
local sources resolve from the child cwd, and symlink aliases match by real
path.

A child loads its extensions in Pi's order: includes, then the extensions Pi
discovers, then built-in ones. Agency keeps the place it has among them. With
`base: none`, Agency loads after the includes, so an included extension cannot
change what Agency rendered. [Extension order](#extension-order) explains why
the place matters.

A built-in extension named in `include` loads with the includes, ahead of those
Pi discovers. With `base: none` or an exclusion, it loads last instead, after
Agency.

Agency rejects extension-selection CLI flags (`-e`, `--extension`,
`--no-extensions`, `-ne`), in an agent's `flags` or after `--` on the CLI, when
they meet `base: none` or a non-empty `include`/`exclude`.

Extension selection applies only to Agency-spawned children. Removing an
extension also removes its tools, commands, providers, and prompt contributions.
Continuations recompute selection from the current definition.

#### Filtered child startup

For non-empty extension exclusions, the primary process resolves enabled
resources, including built-in extensions, fresh during spawn preparation using
Pi's package resolver. It removes excluded resources and launches Pi with
explicit resource flags. Resolution does not execute extension modules or
factories. Discovery uses the primary environment and the shared working
directory, not child-specific environment overrides or the child's login-shell
configuration. It discovers normal resources rather than copying the primary's
loaded resource list. Discovery can install a configured package when it is
missing, just as normal Pi startup can. Remote includes cannot be combined with
exclusions and `--offline` because Pi does not expose its offline
temporary-cache resolver independently.

Filtered launches give Pi the parent's [project trust](#project-trust) decision,
bypassing `project_trust` extension callbacks and interactive trust prompts.
Launches without exclusions retain Pi's normal trust behavior.

`--approve` or `--no-approve` in the agent's `flags` or after `--` on the CLI
changes what Pi trusts in the child. It does not change which Agency config the
child reads, which always follows the parent's decision.

## Prompt composition

An active Agency agent owns base instructions through Pi's `customPrompt`, not
the whole assembled prompt. Ordinary Liquid output becomes that base, which must
contain non-whitespace text. Pi still generates resource sections and retains
extension contributions that Agency does not replace by name.

### Named sections

Use `section` to capture rendered content separately from the base:

```text
You are a planning-focused Pi coding agent.

{{% render "shared-style" %}}

<!-- prettier-ignore -->
{{% section "skills" %}}
{{% render "skills" %}}
{{% endsection %}}
```

The first successful live render of an active agent captures executed section
declarations in declaration order, including declarations reached through
partials. That order defines section placement until a successful reload or
agent switch. Nonempty bodies also replace content by name. Empty bodies specify
placement only, retaining Pi's native content or content supplied by another
extension:

```text
You are a planning-focused Pi coding agent.

{{% section "skills" %}}{{% endsection %}}
{{% section "project_context" %}}{{% endsection %}}
```

The base instructions form one atomic `preamble` that always stays first,
regardless of where ordinary text appears among declarations. Declared sections
follow. Names unavailable in the assembled prompt are skipped. Unlisted sections
form a catch-all at the end, retaining their relative order. There is no
explicit removal or suppression API.

Conditional content and resource selection still update on every render. Newly
executed section names absent from the captured order join the trailing
catch-all. An empty initial order is also established and stays empty until
reset. Local previews never establish or change live order.

Agency applies this layout only to the leading structured system message at
request time. Agency leaves later section updates and introductions in their
chronological position. Pi can fold them into the leading prompt during
compaction or conversion for providers without mid-conversation instruction
support. A successful reload or agent switch clears the order for the next
successful live render and can change the request prefix, causing prompt-cache
misses. A failed reload or one that keeps the existing agent retains its layout.
Session recreation starts fresh. There is no order setting or persisted layout.

Section names must be quoted lowercase identifiers matching `[a-z][a-z0-9_-]*`.
`preamble` is reserved for the base. Rendering rejects duplicate or nested
section declarations, including declarations reached through partials. Ordinary
partials can nest inside a section.

Agency removes outer blank lines from section bodies while preserving interior
whitespace and indentation. Whitespace-only sections act as empty placement
blocks and do not suppress or replace existing content. Pi adds the outer XML
wrapper, such as `<skills>...</skills>`. The `skillsXml` and `subagentsXml`
variables provide entries without an outer wrapper. Existing Liquid variables
and `render` partials remain available.

### Resource ownership

Give each resource one home. When your templates share partials that render
resources, capture their output in these named sections instead of emitting the
same resources into the base. Agency ships no partials, so the names below are
examples of ones you write:

| Your partial      | Section name      | Ownership                                                            |
| ----------------- | ----------------- | -------------------------------------------------------------------- |
| `subagents-v2`    | `subagents`       | Agency's catalog adds a new section.                                 |
| `skills`          | `skills`          | Custom skill content replaces Pi's generated section.                |
| `context-project` | `project_context` | Custom context content replaces Pi's generated section.              |
| `context-current` | `context_current` | Date, platform, and hardware supplement Pi's separate `cwd` section. |

Agency supplies selected skills to Pi's native prompt options even without a
custom `skills` section. It retains `contextFiles` metadata when overriding
`project_context`. Leave a resource section undeclared to use native generation
where available, or declare an empty block to place its native content.

Pi keeps `appendSystemPrompt` as the `addendum` section even with a custom base.
Avoid interpolating that text inline, which would duplicate it.

From Pi 1.9.1, Pi also adds a `model` section that names the model each request
goes to, even with a custom base. A template that names the model inline, such
as from `modelId`, names it twice. Declare an empty `model` block to place the
section, or a nonempty one to replace its text. No declaration removes it.

Agency leaves other extensions' `forceSystemPrompt` values intact. A forced
string overrides the composed request and bypasses structured updates.

### Extension order

Pi runs extensions one after another, in load order, and Agency renders the
agent's templates when its turn comes. So where another extension loads decides
what it can do:

- **Before Agency**, when it supplies something a template reads, such as
  context files or skills. A context file added after Agency has rendered a
  custom `project_context` section never reaches the prompt. Agency warns about
  each such file once, and again after a `/reload`.
- **After Agency**, when it changes what Agency rendered, or returns a whole
  prompt of its own. Returned earlier, that prompt lacks the agent's
  instructions and still replaces them.
- **Either side**, when it only adds a section of its own.

Pi loads the entries of `packages` in settings in the order listed, after those
of `extensions` and the extension folders. To load a package before Agency, list
both in `packages`.

## Templates

Agent prompts are [LiquidJS](https://liquidjs.com) templates with custom
delimiters. Liquid is sandboxed: templates can interpolate variables and use
Liquid tags and filters, but cannot execute JavaScript.

| Form            | Meaning                                                                                       |
| --------------- | --------------------------------------------------------------------------------------------- |
| `{{# value #}}` | Interpolate a value. Filters work: `{{# cwd \| upcase #}}`.                                   |
| `{{% tag %}}`   | [Liquid tags](https://liquidjs.com/tags/overview.html): `if`, `for`, `render`, `raw`, `case`. |

Evaluation is strict: referencing an unknown variable or filter is a render
error instead of silently producing an empty string. `if`, `unless`, and the
`default` filter tolerate missing optional values.

Literal `{{ }}` braces in prompt content need no escaping — only the sequences
`{{#` and `{{%` are template syntax. To emit those literally, wrap the content
in `{{% raw %}} ... {{% endraw %}}`.

### Markdown formatting

Place `<!-- prettier-ignore -->` immediately before a three-line section block
to keep Prettier from reflowing it. The directive applies to the next Markdown
node, so keep the three tag lines adjacent. Alternatively, separate the tag
lines with blank lines.

Agency strips HTML comments that instruct a formatter or linter from agent
templates and partials before Liquid renders them:

| Tool                                                       | Comments                                                                              |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Prettier, oxfmt                                            | `prettier-ignore`, `oxfmt-ignore`, and their `-start` and `-end` forms                |
| Prettier                                                   | `@format`, `@prettier`, `@noformat`, `@noprettier`                                    |
| Biome, deno fmt, dprint                                    | `biome-ignore`, `deno-fmt-ignore`, `dprint-ignore`, and their scoped forms            |
| ESLint, markdownlint, markdown-link-check, rumdl, textlint | `<tool>-disable`, `<tool>-enable`, and their `-file`, `-line`, and `-next-line` forms |
| markdownlint, rumdl                                        | `<tool>-capture`, `<tool>-restore`, `<tool>-configure-file`                           |
| remark-lint                                                | `lint disable`, `lint enable`, `lint ignore`                                          |
| Vale                                                       | `vale off`, `vale on`, `vale <setting> = <value>`                                     |
| cspell                                                     | any comment that starts with `cspell:` or `spell-checker:`                            |

A directive must have its lines to itself, and may sit in a quote or list item.
A `disable-line` directive may also follow text. Fenced code keeps its
directives, and all other comments stay.

A formatter that wraps prose at a line width, such as Prettier or oxfmt with
`proseWrap: always`, puts those line breaks into the prompt. Set
`unwrapProse: true` to join the lines of each paragraph with one space before
Liquid renders the agent file and its partials, as a Markdown renderer shows
them. Headings, lists, quotes, and the paragraphs inside them keep their
structure. These keep their line breaks:

- code blocks, tables, and HTML blocks
- hard breaks, a line ending in `\` or two spaces
- a line of only Liquid tags, such as `{{% render "style" %}}`
- a block after a Prettier or oxfmt ignore directive, and the blocks between
  `-start` and `-end`

Variables and harness sections that Liquid inserts are never changed.

### Partials

Templates are Markdown partials loaded from `templates/` and rendered by
extensionless name. For a file at:

```txt
~/.agents/agency/templates/shared-style.md
```

use:

```md
{{% render "shared-style" %}}
```

Template files are trimmed before registration, and empty template files are
skipped.

`render` and `include` also accept absolute filesystem paths:

```md
{{% render "/absolute/path/rules.md" %}}
```

These files are rendered as Liquid templates, with outer whitespace and
[tool directives](#markdown-formatting) removed. Frontmatter receives no special
handling. Only reference trusted files intended for inclusion in the prompt.

All [template variables](#template-variables) are available inside partials
automatically — they are provided as render globals, which cross `render`'s
scope isolation. Only locally created values (such as `{{% assign %}}` results
or loop variables) must be passed as arguments, which also lets a partial be
parameterized:

```md
{{% render "context", files: contextFiles %}}
```

## Template variables

Prompt templates receive these variables:

| Variable                  | Meaning                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------ |
| `harness`                 | `pi`. `claude` when Claude Code renders the agent.                                                     |
| `harnessName`             | `Pi`.                                                                                                  |
| `isPi`                    | True.                                                                                                  |
| `isClaude`                | False.                                                                                                 |
| `cwd`                     | Current working directory.                                                                             |
| `date`                    | Current date as `YYYY-MM-DD`.                                                                          |
| `platform`                | Node platform.                                                                                         |
| `homedir`                 | User home directory.                                                                                   |
| `user`                    | OS username.                                                                                           |
| `modelId`                 | Current model ID, or null.                                                                             |
| `modelProvider`           | Current model provider, or null.                                                                       |
| `parentSessionId`         | ID of the primary Pi session whose `subagent` tool started this session, or null in any other session. |
| `contextFiles`            | Pi context files passed to prompt building, retained when `project_context` is overridden.             |
| `skills`                  | Selected skills, also supplied to Pi's native prompt options.                                          |
| `skillsXml`               | Selected model-invocable skills rendered as Agency's custom XML, or null when none are selected.       |
| `tools`                   | All known tools.                                                                                       |
| `toolsSelected`           | Tool names selected for this agent.                                                                    |
| `toolSnippets`            | All snippets provided by Pi's prompt options, keyed by tool name. Defaults to `{}`.                    |
| `toolSelectedSnippets`    | `toolSnippets` filtered to this agent's selected tools.                                                |
| `toolGuidelines`          | All guideline arrays provided by Pi's prompt options, keyed by tool name. Defaults to `{}`.            |
| `toolsSelectedGuidelines` | `toolGuidelines` filtered to this agent's selected tools.                                              |
| `promptGuidelines`        | Pi's additional prompt guidelines as a `string[]`. Defaults to `[]`.                                   |
| `subagents`               | Spawnable Agency agents and variant descriptions as structured data.                                   |
| `subagentsXml`            | Spawnable agents and variants rendered as prompt XML, or null when none are available.                 |
| `appendSystemPrompt`      | Pi append-system-prompt text, or null. Pi includes it as `addendum`, so avoid inline duplication.      |
| `customSystemPrompt`      | Incoming Pi `customPrompt` base text, or null, before Agency replaces it.                              |
| `piPackagePath`           | Installed pi-coding-agent package root, or null.                                                       |
| `piDocsPath`              | Pi package `docs` directory, or null.                                                                  |
| `piExamplesPath`          | Pi package `examples` directory, or null.                                                              |
| `piReadmePath`            | Pi package `README.md` path, or null.                                                                  |

Example context section in an agent template with nonempty base instructions:

```text
{{% section "project_context" %}}
{{% if contextFiles.size > 0 %}}
## Project context

{{% for file in contextFiles %}}
<project_context_file path="{{# file.path #}}">
{{# file.content #}}
</project_context_file>
{{% endfor %}}
{{% endif %}}
{{% endsection %}}
```

To keep rendered whitespace tight, use Liquid's
[whitespace control](https://liquidjs.com/tutorials/whitespace-control.html)
dashes (`{{%- for ... %}}`, which greedily trim adjacent blank lines) and the
`strip` filter for values with trailing newlines, such as
`{{# skillsXml | strip #}}` or `{{# subagentsXml | strip #}}`.

## Commands

Agency registers these Pi commands:

| Command              | Behavior                                                                                                                      |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `/ag-resources`      | Show the current session resource inventory without adding model context.                                                     |
| `/ag-context`        | Show estimated baseline context costs, excluding conversation history. Use `capture` for a confirmed refresh turn.            |
| `/ag-set`            | Select Default Pi or an Agency agent. Saves the choice in the current session branch.                                         |
| `/ag-reload`         | Reload settings, agents, and templates. Re-applies the active agent when possible. Requires an idle session.                  |
| `/ag-prompt`         | Select an Agency agent, or pass an agent ID, and preview the system prompt it would render. Does not change the active agent. |
| `/ag-prompt-current` | Refresh and show the captured system prompt through a confirmed, tool-blocked turn. Requires an idle session.                 |
| `/ag-prompt-last`    | Show the last captured system prompt without a model call.                                                                    |

`/ag-resources` displays loaded skills, registered tools, enabled and disabled
subagent definitions, contributing extensions, context file paths, and
extension-provided slash commands. It uses a single UI notification, without
persisting a message or adding model context.

Before the session's first turn, the context files are those Pi found. After it,
they are the files loaded for the last turn, including those that extensions
added. **not in prompt** marks a file whose text that turn's system prompt does
not hold word for word: a template left it out or changed it, or it loaded
[too late](#extension-order). Files that an extension sends as messages, such as
those of a subfolder, are not listed.

The legend uses `●` for active/enabled, `○` for inactive/manual-only, and `⊘`
for exclusion by the current agent's selectors. A manual-only skill can also
carry `⊘`.

Tools use a bordered table with **Tool**, **Active**, **Exposure**, and
**Scripts** columns. Bold source headers and separate namespace subheaders
organize the rows. Long names wrap without truncation. Narrow terminals use
stacked fields instead of columns. The summary shows registered, active, and
inactive counts, plus the live state of `codemode` and `tool_search`.

**Active** reports membership in Pi's active tool set, not guaranteed model
visibility. **Scripts** reports eligibility for code-mode calls, subject to
permissions: active `direct` tools and all `codemode`/`deferred` tools qualify.
`model-only`, `hidden`, and the `codemode` tool itself do not. The inline `⊘`
marker reports an Agency exclude-selector match independently of active state
and script eligibility. It is not an execution block. Tools removed by Pi's
execution filters are absent from the inventory.

Source groups use Pi metadata. Skill sources identify packages or directories,
not necessarily an extension. Extension enumeration is explicitly partial:
extensions without registered tools or commands are omitted. Built-in slash
commands, skill commands, and prompt templates are not listed.

### Baseline context costs

`/ag-context` shows the estimated cost of the system prompt and tool
declarations, plus the remaining context window after that baseline. It excludes
conversation messages, tool results, thinking, and output reserves. Like
`/ag-resources`, the report uses a UI notification and adds no model context.

The report includes:

- A segmented context-window bar and a magnified baseline bar. The budget
  separates other system-prompt text, skill descriptions, subagent descriptions,
  context files, and tool definitions without counting any text twice.
- Tables with **Tokens**, **Window**, and **Resource** columns. Every percentage
  uses the full context window. Distinct category colors and Nerd Font icons
  connect the bars to section titles and bold totals. Individual entries use
  neutral text. Wide terminals show the bars and detail sections in two columns,
  with a single-column layout on narrower terminals. Long names truncate,
  preserving filenames in source paths.
- The main Agency prompt file and nested rendered partials, with inclusive
  costs. Explicit Agency sections have independent source trees labelled
  `Section: <name>`, with the originating template and its partials beneath
  each. Own text appears separately from child templates. Only emitted,
  unchanged text receives source attribution. Ordinary Liquid `capture` and
  transformed output retain their attribution exclusions and can remain
  attributed to their parent.
- Individual skill descriptions, subagent descriptions, and context files found
  in Agency or Pi prompt XML. These are alternate views of text already counted
  in the prompt, not additional costs. Listing a skill or subagent does not load
  its full prompt file. A context file owns any resource XML examples inside it.
- Tool descriptions and parameter schemas, sorted by estimated cost. Code mode's
  list of callable tools counts within the `codemode` tool description up to Pi
  1.8.0. From Pi 1.9.0, Pi puts that list in a `codemode` prompt section, which
  counts as prompt text.

Before a request has been captured, the command renders a **local preview**
using the [native Pi builder](#prompt-previews). Active registered tools are
only a provisional estimate because Pi can rewrite or hide their declarations.

Agency freezes the initial instructions and tool declarations from the first
captured request for the current agent, configuration, model, and session. Later
instruction updates and tool discovery do not grow that baseline. Unsupported
request shapes fall back to the labelled local preview.

Run `/ag-context capture` to refresh explicitly. It shares the confirmed,
tool-blocked bootstrap turn with `/ag-prompt-current`, costs a model call, and
adds the exchange to the conversation. A refresh in an existing session can
include previously activated tools and prompt additions. The baseline report
retains counts and labels.

All counts use **characters ÷ 4**, rounded up, matching Pi's rough text-token
heuristic. They are not model-tokenizer or billing counts. Child estimates round
independently and are already included in their parent totals.

### Prompt previews

Local `/ag-prompt` and `/ag-context` previews use Pi's native section builder on
isolated copies of Pi's base prompt options to show the current logical section
layout. Active-agent previews reuse the established live order. Before that
order exists, and for explicit inactive-agent previews, they derive order from
the declarations executed in the preview. They include native generated
sections. They run no other extension, so they leave out what extensions change
in a turn, such as added context files, whatever their load order. They also
leave out provider additions. An inactive agent's preview names its first model
target in Pi's `model` section, the same model its template sees. Preview
rendering leaves the active agent and live prompt options untouched. It never
establishes or changes live order.

`/ag-prompt` accepts an optional agent ID and optional preview format in any
order:

```txt
/ag-prompt planner raw
/ag-prompt raw planner
```

The preview commands render the prompt as markdown by default, which is not
whitespace-faithful (blank-line runs collapse, HTML-ish blocks lose trailing
blanks). Pass `raw` (e.g. `/ag-prompt-current raw`) to render the exact text
instead.

`/ag-prompt-current` asks for confirmation, then sends this bootstrap message so
Pi runs extension hooks and request-time layout:

```txt
do not inspect files, do not use any tools, and reply with exactly 'OK'
```

Agency blocks tool calls during that bootstrap turn.

Prompt inspection and baseline costs share one capture at
`before_provider_request`. `/ag-prompt-last` shows the latest capture without a
model call. `/ag-prompt-current` refreshes that capture through the bootstrap
turn without changing an already captured cost baseline.

Captured prompt text includes the initial instructions followed by any
chronological instruction updates, in request order. When an API or model takes
no mid-conversation instructions, Pi merges the updates into the initial
instructions, and the capture shows the merged text. Agency retains the latest
instruction text and tool declarations in memory, not whole requests or ordinary
conversation messages. Captures reset when the session starts.

Agency decodes the requests of these Pi APIs:

- `openai-responses`, `azure-openai-responses`, `openai-codex-responses`, and
  `openai-completions`
- `anthropic-messages`
- `google-generative-ai` and `google-vertex`
- `bedrock-converse-stream`
- `google-interactions`, which Pi uses for Google AI Ultra. Agency reads its
  request shape from Pi's source, and it is untested against a live Ultra
  request

Requests of other APIs, such as `mistral-conversations`, and payloads that do
not match their API report that capture is unavailable, without substituting a
local preview.

Agency also registers `alt+a` as a shortcut for `/ag-set` and `alt+shift+l` as a
shortcut for `/ag-reload`.

When an Agency agent is active, the status area shows ` <name-or-id>`.

## Runtime behavior

Switching to an agent:

- sets matching tools immediately
- sets the configured model when available
- sets the configured thinking level
- changes the prompt on the next agent turn

If an agent prompt fails to render, Agency warns and aborts that turn instead of
silently falling back to Pi's default prompt.

Returning to Default Pi restores its tools, model, and thinking level, clears
the active agent, and lets Pi use its normal system prompt again.

If an unavailable model is configured, Agency warns and keeps the Default Pi
model. If the Default Pi model cannot be restored, Agency warns.

## Subagent mode

```bash
AGENCY_SUBAGENT_ID=scout pi
```

The `AGENCY_SUBAGENT_ID` environment variable switches the session into subagent
mode. Agency resolves the definition with that id at session start, against the
normal global + project catalogs, and applies its system prompt, tools, and
skills as a primary-session selection would. Model and thinking stay as Pi
starts with them, because only a child that Agency starts gets a model target.

Activation hooks `session_start`, so it applies in interactive TUI sessions and
headless `--mode json`/`-p` print runs alike.

Subagents resolve project-scoped agents from the cwd they are launched in, just
like primary Agency sessions. Parent-spawned subagents should be launched from
the project cwd whose `.agents/agency` config they use.

### Control socket

```bash
AGENCY_CONTROL_SOCKET=/tmp/agency-child.sock AGENCY_SUBAGENT_ID=scout pi
```

When `AGENCY_CONTROL_SOCKET` is set in subagent mode, Agency starts a
child-hosted Unix socket server at that absolute path before activating the
agent. The socket uses newline-delimited JSON (NDJSON), with every object
carrying `v: 1`.

Supported requests:

```ts
type ControlRequest =
  | {v: 1; type: "request"; id: string; command: "status"}
  | {v: 1; type: "request"; id: string; command: "abort"}
  | {
      v: 1;
      type: "request";
      id: string;
      command: "start";
      data: {agencyVersion: string; promptPath: string};
    };
```

Replies:

- `status` returns `{idle, agentId, turns, toolCalls, activity}` from
  Agency-owned child state, plus `endEvent` once the child has ended.
- `abort` replies `ok: true` when the request is accepted. Acceptance is not
  completion. Clients wait for the terminal `end` event.
- `start` hands the child its task: the prompt file to submit as the user's
  message. The child submits it once its agent is active and Pi has finished
  starting up, and replies `ok: true` once Pi starts the task's run. It replies
  `ok: false` when activation failed, when it already has its task, or when an
  abort or session end comes first. A request from another Agency version fails
  with both versions in the error, before the rest of the request is read. Pi
  shows a rejected submission, such as a missing model, only in its own UI, so
  the child never replies and the parent's deadline applies. A parent launches
  the child with no prompt, so a child without a working Agency never runs the
  task.
- Invalid requests with an `id` receive `ok: false` error replies.

The child broadcasts at most one terminal event to connected clients. Agent
results are emitted only after Pi settles the run, including any automatic
retries or compaction:

```ts
type ControlEndEvent = {
  v: 1;
  type: "event";
  event: "end";
  result: "completed" | "failed";
  reason:
    | "agent_completed"
    | "agent_failed"
    | "agent_aborted"
    | "activation_failed"
    | "render_failed";
  stopReason?: string | null;
  resultText?: string;
  message?: string;
  errorMessage?: string;
  usage?: {
    provider: string;
    model: string;
    usage: {
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      totalTokens: number;
      cost: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        total: number;
      };
    };
  }[];
};
```

`usage`, on agent results, sums the usage of the model's replies to the task,
failed and aborted replies included, per provider and the model that answered.
It leaves out what Pi spends outside those replies, such as compaction.

`abort` uses a hybrid path: it calls Pi's abort immediately through the
`session_start` context and, if the child is currently running, latches a
pending abort that is enforced again at `turn_start`. Idle aborts do not poison
the next turn.

If the requested socket path cannot be used, startup is fatal. Existing stale
Unix socket paths may be unlinked and rebound. Existing non-socket paths are
rejected and preserved. On shutdown, Agency closes clients, closes the server,
and unlinks only the socket path it successfully bound.

Manual `AGENCY_SUBAGENT_ID` launches do not need `AGENCY_CONTROL_SOCKET`. They
simply run without a control channel.

### End file

When `AGENCY_END_FILE` is set to an absolute path, the child writes its final
status snapshot there (`status` reply data with a required `endEvent`) just
before broadcasting the terminal event. The result then outlives the child
process and its socket. A failed write is logged to stderr and does not hold
back the socket event.

### Failure behavior

Subagent activation failures are fatal — a child must never silently run as
plain Pi with baseline tools and prompt. An unknown id, an invalid definition, a
`mode: primary` definition, a non-absolute `AGENCY_CONTROL_SOCKET`, or an
unusable requested control socket reports an error and ends the session:

- Print/JSON mode: the error goes to stderr, every turn is aborted before any
  model call, and the process exits non-zero.
- Interactive mode: the error is shown and Pi shuts down gracefully. Note Pi's
  interactive shutdown currently exits with code 0 regardless. Parents should
  not rely on the exit code alone.
- With a control socket connected, activation and render failures are reported
  through the same terminal `end` event stream clients already wait for.

This deliberately inverts the primary-session posture, where config errors are
never fatal.

### Identity persistence and resume

Activating a subagent records the selection (agent id) in the session, so child
sessions are self-describing:

- `pi --session "$file"` without the variable opens a primary session, which
  restores the saved agent by id from the catalogs.
- `AGENCY_SUBAGENT_ID=scout pi --session "$file"` re-activates subagent mode.
  Repeated resumes append no duplicate selection entries.
- A terminal that restarts does not reopen a child Agency started. The child
  reports no resume command to it (OSC 7577), since a reopened child would run
  without its subagent environment as a primary session, and nothing would stop
  a later continuation from opening the same session file beside it.

### Commands in subagent sessions

All Agency commands stay available — a subagent session is a normal Pi session
and can be observed, resumed, and driven manually. `/ag-set` hides
`mode: primary` definitions (the mirror of primary sessions hiding
`mode: subagent`). `/ag-reload` re-resolves the subagent's definition from its
id. If that fails (e.g. the file was deleted), Agency warns and keeps the
current in-memory agent.

## Subagent tool

In a primary session, Agency registers a `subagent` tool so the model can
delegate a self-contained task to a child agent and get the result back. Its
`model-only` exposure requires direct model calls and prevents invocation from
codemode or other tools.

| Param            | Meaning                                                                   |
| ---------------- | ------------------------------------------------------------------------- |
| `agentId`        | Catalog id of a spawnable agent (`mode: subagent` or `all`)               |
| `prompt`         | Instructions for this invocation. New conversations need complete context |
| `variant`        | Optional named variant for a new conversation                             |
| `continuationId` | Optional id returned by an earlier call. Omit for a new conversation      |
| `name`           | Optional display name for the launched child                              |

The model discovers spawnable agents and their variant descriptions through the
`subagents` / `subagentsXml` template variables embedded in the agent prompt.

Behavior:

- **Foreground.** The call launches a child in a multiplexer tab, blocks until
  it finishes, and returns the child's final text. Every invocation uses a new
  process and control socket.
- **Multiplexer.** A caller inside Rex (`REX_BLOCK` set) launches children in
  Rex, even when it also runs inside Herdr. Any other caller launches in Herdr.
  Children open as unfocused tabs in a dedicated Herdr workspace (`🤖 agency`)
  or Rex session (`agency`), created on first use.
- **Shell environment.** The multiplexer starts the child through the account's
  configured login shell in the project cwd. The shell startup files construct
  the exported environment independently of the primary Pi process. Prompt-only
  hooks do not run, so project environment setup needed by noninteractive
  commands must also run during login initialization. Agency passes on Pi's
  config folder as `PI_CODING_AGENT_DIR`, since the parent resolved the child's
  project trust and extensions in it. Bash, Zsh, Sh, Dash, Ksh, and Mksh account
  shells are supported. Other shell families fail before creating any tab.
- **Model selection.** A new conversation selects from the requested variant's
  pool, or the top-level pool when no variant is supplied. Multi-target pools
  advance one durable cross-process round-robin cursor per agent definition and
  pool.
- **Continuation.** A new conversation returns a `continuationId` with
  invocation `1`. Passing that id later reopens the same Pi `session.jsonl` and
  increments the invocation number. Agency ignores `variant`, does not allocate
  another target, and supplies no model or thinking override. Pi restores both
  from the existing session. Agency reapplies the selected target's persisted
  env overrides over the current agent's base `env`. Continue an agent for
  follow-up work or verification. Omit the id when an independent perspective
  matters.
- **Concurrency.** Different continuations can run in parallel. The same
  continuation cannot have two active invocations in one Agency process.
- **Identity.** `continuationId` identifies the conversation. `agentId` selects
  the agent for the current invocation and may differ from earlier invocations.
- **Result.** Running and terminal details include `agentId`, `continuationId`,
  `invocation`, and `sessionPath`. New conversations also report their selected
  variant, model, and thinking level when applicable. Output over 50 KB or 2000
  lines is written to `response-<invocation>.md`. Smaller output remains in the
  tool result and Pi session.
- **Usage.** On Pi 1.8.0 and newer, the child's usage counts toward the parent
  session's footer cost and session stats, one entry per model with kind
  `subagent` and the agent ID as its note. A child torn down before it ends adds
  nothing.
- **Storage.** Continuation directories live under
  `<global Agency folder>/sessions/<cwd slug>/<parent session folder>/<continuationId>`,
  where the slug is Pi's own for the working directory. Prompts are stored as
  `prompt-1.md`, `prompt-2.md`, and so on beside the shared `session.jsonl`, and
  each invocation's child writes `end-1.json`, `end-2.json`, and so on.
  `state.json` stores the selected target's env overrides for later invocations.
  Durable data files use owner-only permissions.
- **Runtime files.** Control sockets, child stderr logs, and file locks live in
  `/tmp/pi-agency-<uid>`, which only your account may access. Agency stops with
  an error naming the folder when it exists with another owner or wider
  permissions.
- **Failure.** A child-side abort surfaces as `failed` / `agent_aborted`. Parent
  abort (Escape) or socket loss ends the call with an error and tears the child
  down.
- **Display.** When Pi loads `pi-presentable`, Agency automatically adds the
  agent, tool count, assignment, and any continuation ID to the call heading.
- **Parent-only.** Not registered in subagent sessions — recursion is off.
- **Cleanup.** On session shutdown, running children are killed and sockets
  closed. Continuation dirs persist for post-mortem. When a primary session
  starts, Agency deletes every continuation dir, from the tool or the CLI, that
  has not changed in 365 days, with its prompts, transcript, and saved
  responses.

## pi-agency CLI

`pi-agency` is a second parent for the same children, usable from any shell. It
splits the subagent tool's single blocking call into separate commands, so a
caller can start several subagents, check on them, and collect them later. Run
`pi-agency --help` for the command reference and a usage guide, and
`pi-agency --version` for the version.

It needs Node 24 or newer and the `pi` on your `PATH`. A child runs the Agency
that Pi loads, so install the same version in both:

```sh
npm i -g @reemus/pi-agency
pi install npm:@reemus/pi-agency
```

An agent whose `pi.extensions` has `base: none` or exclusions loads the CLI's
own copy instead. A child without Agency, or with another version, fails
`start`.

| Command                                  | Purpose                                                      |
| ---------------------------------------- | ------------------------------------------------------------ |
| `agents` / `agent <id>`                  | List spawnable agents in short form / show one in full       |
| `start <agent> [prompt] [-- <pi flags>]` | Launch a child in a multiplexer tab and print its ID         |
| `continue <id> [prompt] [-- <pi flags>]` | Send a follow-up to a collected subagent                     |
| `list` / `status <id>`                   | Subagents with open tabs / one subagent's progress in detail |
| `wait <ids...>` / `stop`                 | Collect results / abort, and close the tabs                  |

Behavior:

- **Lifecycle.** `start` launches the child, hands it the task once its Agency
  has activated the agent, and exits with the tab still open once the task has
  begun. `wait` and `stop` read the result, close the tab, and mark the
  invocation collected. `wait` on a collected subagent reprints its result from
  the end file. `continue` requires the previous invocation to be collected
  first.
- **Caller independence.** No parent session is involved. Any process can start,
  inspect, or collect any subagent by ID. `start` and `continue` pick the
  caller's multiplexer like the subagent tool, so outside Rex, Herdr must be
  running. `wait` and `stop` close the tab through the multiplexer recorded in
  the run, from any shell.
- **Project trust.** `agents`, `agent`, `start`, and `continue` read the
  project's `.agents/agency` only when Pi trusts the project: `--approve` or
  `--no-approve` after `--` on `start` and `continue`, then a saved decision,
  then `defaultProjectTrust`. The CLI cannot ask extensions that decide trust.
  In a project it does not trust, it uses the global config and says so on
  stderr. `start` and `continue` always ask Pi, since the child and its own
  subagents follow the answer. `agents` and `agent` ask only for a project with
  `.agents/agency`. Asking Pi takes about half a second.
- **Storage.** Runs live under `<cwd slug>/cli/<continuationId>` in the same
  sessions root, with the same files as tool runs plus a `run-<invocation>.json`
  record holding the agent, model, the tab's multiplexer and IDs, and paths. IDs
  resolve across all projects, so only commands that load agents or filter runs
  take `--cwd`.
- **Pi flags.** Arguments after `--` on `start` or `continue` are appended to
  the child's `pi` command after the agent's `flags`, so they win, e.g.
  `-- --model <provider/id> --thinking low`. The pool still picks a target and
  its env applies. Pi's own parser validates the flags first, rejecting values
  Pi would ignore, extra prompt arguments, and flags Agency controls
  (`--session`, `--continue`, `--resume`, `--fork`, `--mode`, `--print`,
  `--agent-dir`, and similar). Unknown CLI options are rejected rather than
  ignored, and so is any option before the command other than `--help` and
  `--version`. A rejected command line prints one error line and a pointer to
  `--help` on stderr, and exits 2.
- **Caller env.** Variables set in the caller's environment win over the agent's
  and target's env, but only for keys those declare, and only for that
  invocation; they are not stored in `state.json`. Agency's own `AGENCY_*`
  variables cannot be overridden.
- **Output.** `start` and `continue` print the ID (`--json` adds the session
  path). `wait` prints each result as it lands, using the subagent tool's size
  limit for `response-<invocation>.md`. It exits 1 if any subagent failed or was
  lost, and 124 on `--timeout`, leaving the rest running. The session path is a
  Pi session file in JSONL.

## Minimal example

Create the prompt at `.agents/agency/agents/planner.md`:

```md
You are a planning-focused coding agent.

Rules:

- Ground every claim in repository evidence.
- Prefer small implementation plans.
- Do not edit files.
```

Configure the matching ID at `.agents/agency/settings.yaml`:

```yaml
defaultAgent: planner
agents:
  planner:
    name: Planner
    description: Planning agent
    mode: primary
    pi.models:
      - model: default
        thinking: high
    pi.tools:
      include: [read, grep, find, ls]
      exclude: [bash, write, edit]
```

Tool selection does not enforce read-only execution. Configure permissions for
that restriction.

Then run `/ag-reload` or restart the session, and use `/ag-set` to switch
between Planner and Default Pi.
