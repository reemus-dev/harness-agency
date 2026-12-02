# Agency reference

What Agency supports on each harness: every settings key, template variable,
template tag, command, and environment variable.

One agent file can serve both harnesses. A feature marked "no" for a harness is
accepted there and has no effect, unless its row says otherwise.

For Pi's behaviour in depth, see [the Pi README](../harness/pi/README.md). For
the Claude Code mod, see [its README](../harness/claude/README.md).

## Folders

| Folder                                            | Holds                                                                               |
| ------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `~/.agents/agency`, or the one `AGENCY_DIR` names | Global `settings.yaml`, `agents/`, and `templates/`. On Pi, also sessions and state |
| `.agents/agency` in the project                   | Project `settings.yaml`, `agents/`, and `templates/`                                |

Project settings, agents, and templates replace global ones of the same name.

## Settings

A key that belongs to one harness carries that harness's prefix, `pi.` or
`claude.`. A key without a prefix means the same on every harness.

Each harness skips the other harness's keys without checking them. Any other key
it does not know is an error, such as `models` without its prefix.

### Top-level keys

| Key                      | Pi  | Claude Code | Meaning                                                       |
| ------------------------ | --- | ----------- | ------------------------------------------------------------- |
| `defaultAgent`           | yes | yes         | The agent a session starts with                               |
| `pi.defaultAgent`        | yes | no          | Replaces `defaultAgent` on Pi. `null` means no agent          |
| `claude.defaultAgent`    | no  | yes         | Replaces `defaultAgent` on Claude Code. `null` means no agent |
| `disableAgents`          | yes | yes         | Agent ids to leave out                                        |
| `agents`                 | yes | yes         | Settings for each agent, by id                                |
| `pi.tools`               | yes | no          | The default for each agent's `pi.tools`                       |
| `pi.skills`              | yes | no          | The default for each agent's `pi.skills`                      |
| `claude.excludeSections` | no  | yes         | The default for each agent's `claude.excludeSections`         |

### Agent keys

These sit under `agents.<id>`.

| Key                      | Pi  | Claude Code | Meaning                                                                                                          |
| ------------------------ | --- | ----------- | ---------------------------------------------------------------------------------------------------------------- |
| `name`                   | yes | yes         | Display name. Claude Code shows it in the status line                                                            |
| `description`            | yes | no          | What the agent is for. Pi shows it to an agent that can spawn this one                                           |
| `mode`                   | yes | partly      | `primary`, `subagent`, or `all`. Claude Code has no subagents, so there a `subagent` agent cannot be the default |
| `harnesses`              | yes | yes         | The harnesses the agent is for. A harness outside the list does not see the agent. Absent means every harness    |
| `metadata`               | yes | yes         | Free-form data that Agency does not read                                                                         |
| `pi.models`              | yes | no          | Model targets. Required on Pi                                                                                    |
| `pi.variants`            | yes | no          | Named alternative model targets                                                                                  |
| `pi.tools`               | yes | no          | Tools to add to or remove from the active set                                                                    |
| `pi.skills`              | yes | no          | Skill selection                                                                                                  |
| `pi.extensions`          | yes | no          | Extension selection for a subagent                                                                               |
| `pi.flags`               | yes | no          | Extra `pi` flags for a subagent                                                                                  |
| `pi.env`                 | yes | no          | Environment variables for a subagent                                                                             |
| `claude.excludeSections` | no  | yes         | Ids of Claude Code's prompt sections to drop. `"*"` drops every section. A `claude_section` tag still places one |

Settings merge by whole value: an agent's key replaces the top-level default,
and a project's key replaces the global one.

## Template variables

| Variable      | Pi  | Claude Code | Value                                       |
| ------------- | --- | ----------- | ------------------------------------------- |
| `harness`     | yes | yes         | `pi` or `claude`                            |
| `harnessName` | yes | yes         | `Pi` or `Claude Code`                       |
| `isPi`        | yes | yes         | True on Pi                                  |
| `isClaude`    | yes | yes         | True on Claude Code                         |
| `cwd`         | yes | yes         | The session's working directory             |
| `date`        | yes | yes         | Today as `YYYY-MM-DD`                       |
| `platform`    | yes | yes         | The Node platform, such as `darwin`         |
| `homedir`     | yes | yes         | The user's home directory                   |
| `user`        | yes | yes         | The OS username                             |
| `modelId`     | yes | yes         | The model's id, or null on Pi with no model |

Pi adds these, which the Pi README describes: `modelProvider`,
`parentSessionId`, `contextFiles`, `skills`, `skillsXml`, `tools`,
`toolsSelected`, `toolSnippets`, `toolSelectedSnippets`, `toolGuidelines`,
`toolsSelectedGuidelines`, `promptGuidelines`, `subagents`, `subagentsXml`,
`appendSystemPrompt`, `customSystemPrompt`, `piPackagePath`, `piDocsPath`,
`piExamplesPath`, and `piReadmePath`.

A variable a harness does not have is a render error there, because templates
are strict. Put a Pi variable inside `{{% if isPi %}}`.

## Template tags

Liquid's own tags work on both harnesses.

| Tag                                 | Pi                                                              | Claude Code                                                                       |
| ----------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `{{% render "name" %}}`             | Renders a partial from `templates/`, or a file by absolute path | The same                                                                          |
| `{{% section "name" %}}`            | Replaces or places the section of Pi's prompt with that name    | Becomes a prompt section with the id `agency:<name>`, at its place                |
| `{{% claude_section "id" %}}`       | Renders nothing                                                 | Puts that section of Claude Code's prompt here, even an excluded one              |
| `{{% claude_sections_remaining %}}` | Renders nothing                                                 | Puts here every section that is neither placed nor excluded. At most once         |
| `{{% claude_cache_boundary %}}`     | Renders nothing                                                 | Ends the part of the prompt that Claude Code caches across sessions. At most once |

On Claude Code, the three `claude_` tags cannot sit inside a `section`, a
`capture`, or another block that holds its output. An agent file without them is
added after Claude Code's own sections.

What a file leaves unsaid has a default:

- Without `claude_sections_remaining`, each section that is neither placed nor
  excluded keeps its side. Those Claude Code caches across sessions open the
  prompt, and the others open the part after the cache boundary.
- Without `claude_cache_boundary`, the cached part is the run of sections Claude
  Code caches that opens the prompt, whether the file placed them there or left
  them unplaced. It ends at the first of the agent's own text or the first
  section Claude Code does not cache.

## Commands

| Command                                 | Pi  | Claude Code | Does                                                                                                                                                   |
| --------------------------------------- | --- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/ag-prompt`                            | yes | yes         | Pi: previews the prompt an agent would render. Claude Code: compares the prompt the session sent with a fresh render, and lists Claude Code's sections |
| `/ag-prompt-current`, `/ag-prompt-last` | yes | no          | Show the system prompt Pi captured                                                                                                                     |
| `/ag-set`                               | yes | no          | Selects an agent for the session                                                                                                                       |
| `/ag-reload`                            | yes | no          | Reloads settings, agents, and templates                                                                                                                |
| `/ag-resources`, `/ag-context`          | yes | no          | Show the session's resources and baseline context costs                                                                                                |
| `pi-agency` CLI                         | yes | no          | Starts and collects Pi subagents from a shell                                                                                                          |

On Claude Code an edit reaches the prompt in a new session, or after `/clear` or
`/compact`.

## Environment variables

| Variable          | Pi  | Claude Code | Meaning                                                        |
| ----------------- | --- | ----------- | -------------------------------------------------------------- |
| `AGENCY_DIR`      | yes | yes         | The global Agency folder, in place of `~/.agents/agency`       |
| `AGENCY_AGENT_ID` | yes | no          | The agent a primary Pi session starts with, for that run alone |
