# Agency reference

What Agency supports on each harness: every settings key, template variable,
template tag, command, tool, and environment variable.

One agent file can serve both harnesses. A settings key or tag marked "no" for a
harness is accepted there and has no effect. A variable, command, or tool marked
"no" does not exist there.

For Pi's behaviour in depth, see [the Pi README](../harness/pi/README.md). For
the Claude Code mod, see [its README](../harness/claude/README.md).

## Folders

| Folder                                            | Holds                                                                                                                                |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `~/.agents/agency`, or the one `AGENCY_DIR` names | Global `settings.yaml`, `agents/`, and `templates/`. On Pi, also sessions and state                                                  |
| `.agents/agency` in the project                   | Project `settings.yaml`, `agents/`, and `templates/`. On Pi, read only in a [trusted project](../harness/pi/README.md#project-trust) |

A project's settings key, agent file, or template replaces the global one of the
same name.

## Settings

A key that belongs to one harness carries that harness's prefix, `pi.` or
`claude.`. A key without a prefix means the same on every harness.

Each harness skips the other harness's keys without checking them. Any other key
it does not know is an error, such as `models` without its prefix. Invalid YAML,
or an error at the top level of either file, stops Agency from loading any
settings. An error in an agent's merged settings leaves only that agent out.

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
| `unwrapProse`            | yes | yes         | The default for each agent's `unwrapProse`                    |

A harness's own `defaultAgent` wins wherever it is written, so a global
`pi.defaultAgent` beats a project's `defaultAgent` on Pi. On Pi,
`AGENCY_AGENT_ID` and an agent chosen with `/ag-set` come before either.

### Agent keys

These sit under `agents.<id>`.

| Key                      | Pi  | Claude Code | Meaning                                                                                                                                      |
| ------------------------ | --- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                   | yes | yes         | Display name. Claude Code shows it in the status line                                                                                        |
| `description`            | yes | no          | What the agent is for. Pi shows it in the `/ag-set` selector and to an agent that can spawn this one                                         |
| `mode`                   | yes | partly      | Required. `primary`, `subagent`, or `all`. Agency does not act on Claude Code's subagents, so there a `subagent` agent cannot be the default |
| `harnesses`              | yes | yes         | The harnesses the agent is for. A harness outside the list does not see the agent. Absent means every harness                                |
| `metadata`               | yes | yes         | Free-form data that Agency does not read                                                                                                     |
| `unwrapProse`            | yes | yes         | `true` joins the wrapped lines of each paragraph in the agent file and its partials before rendering. Absent means `false`                   |
| `pi.models`              | yes | no          | Model targets. Required on Pi                                                                                                                |
| `pi.variants`            | yes | no          | Named alternative model targets                                                                                                              |
| `pi.tools`               | yes | no          | Tools to add to or remove from the active set                                                                                                |
| `pi.skills`              | yes | no          | Skill selection                                                                                                                              |
| `pi.extensions`          | yes | no          | Extension selection for a subagent                                                                                                           |
| `pi.flags`               | yes | no          | Extra `pi` flags for a subagent. `--agent-dir` makes the agent invalid                                                                       |
| `pi.env`                 | yes | no          | Environment variables for a subagent                                                                                                         |
| `claude.excludeSections` | no  | yes         | Ids of Claude Code's prompt sections to drop. `"*"` drops every section. A `claude_section` tag still places one                             |

Settings merge by whole value: an agent's key replaces the top-level default,
and a project's key replaces the global one. The Pi README gives the shape of
each `pi.` value.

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

| Tag                                           | Pi                                                                                                            | Claude Code                                                                                                                                                               |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{{% render "name" %}}`                       | Renders a partial from `templates/`, or a file by absolute path                                               | The same                                                                                                                                                                  |
| `{{% section "name" %}}`…`{{% endsection %}}` | Replaces or places the section of Pi's prompt with that name. An empty one keeps Pi's text and sets its place | Becomes a prompt section with the id `agency:<name>`, at its place. An empty one is left out                                                                              |
| `{{% claude_section "id" %}}`                 | Renders nothing                                                                                               | Puts that section of Claude Code's prompt here, even an excluded one. An id Claude Code did not give is skipped, and `/ag-prompt` lists it. The same id twice is an error |
| `{{% claude_sections_remaining %}}`           | Renders nothing                                                                                               | Puts here every section that is neither placed nor excluded. At most once                                                                                                 |
| `{{% claude_cache_boundary %}}`               | Renders nothing                                                                                               | Ends the part of the prompt that Claude Code caches across sessions. At most once                                                                                         |

On Claude Code, the three `claude_` tags cannot sit inside a `section`. Neither
they nor a `section` can sit inside a `capture` or another block that holds its
output. An agent file without the three tags is added after Claude Code's own
sections.

A section name is a quoted lowercase identifier other than `preamble`: letters,
digits, `_`, and `-`, starting with a letter. Sections do not nest, and a name
used twice is an error.

On Pi an agent file needs text of its own outside its sections. On Claude Code a
file may hold tags alone.

What a file leaves unsaid has a default:

- Without `claude_sections_remaining`, each section that is neither placed nor
  excluded keeps its side. Those Claude Code caches across sessions open the
  prompt, and the others open the part after the cache boundary.
- Without `claude_cache_boundary`, the cached part is the run of sections Claude
  Code caches that opens the prompt, whether the file placed them there or left
  them unplaced. It ends at the first of the agent's own text or the first
  section Claude Code does not cache.

## Commands and tools

| Command                        | Pi  | Claude Code | Does                                                                                                                                                        |
| ------------------------------ | --- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/ag-prompt`                   | yes | yes         | Pi: previews the prompt an agent would render. Claude Code: compares the prompt the session sent with a fresh render, and lists Claude Code's sections      |
| `/ag-prompt-last`              | yes | no          | Shows the system prompt Pi last captured                                                                                                                    |
| `/ag-prompt-current`           | yes | no          | Captures the system prompt as it is now. It asks first, because the capture runs a model turn                                                               |
| `/ag-set`                      | yes | no          | Selects an agent for the session. Shortcut `alt+a`                                                                                                          |
| `/ag-reload`                   | yes | no          | Reloads settings, agents, and templates. Shortcut `alt+shift+r`                                                                                             |
| `/ag-resources`, `/ag-context` | yes | no          | Show the session's resources and baseline context costs                                                                                                     |
| `subagent` tool                | yes | no          | Lets a primary agent start a subagent and collect its result                                                                                                |
| `pi-agency` CLI                | yes | no          | Starts and collects Pi subagents from a shell: `agents`, `agent`, `start`, `continue`, `list`, `status`, `wait`, and `stop`. `--version` prints its version |

On Claude Code an edit reaches the prompt in a new session, or after `/clear` or
`/compact`.

## Environment variables

| Variable                   | Pi  | Claude Code | Meaning                                                                                                                                                                                                                                              |
| -------------------------- | --- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENCY_DIR`               | yes | yes         | The global Agency folder, in place of `~/.agents/agency`. On Pi, Agency sets it for each child it starts                                                                                                                                             |
| `AGENCY_AGENT_ID`          | yes | no          | The agent a primary Pi session starts with, for that run alone                                                                                                                                                                                       |
| `AGENCY_SUBAGENT_ID`       | yes | no          | The agent a Pi session runs as a subagent. Agency sets it for each child it starts                                                                                                                                                                   |
| `AGENCY_SUBAGENT_PID`      | yes | no          | The process that runs a subagent. A subagent's Agency sets it at startup, and a Pi started from the subagent's shell sees that the run is not its own                                                                                                |
| `AGENCY_PARENT_SESSION_ID` | yes | no          | The session of the Pi that started a subagent. Agency sets it for each child the subagent tool starts                                                                                                                                                |
| `AGENCY_CONTROL_SOCKET`    | yes | no          | The socket a subagent's parent controls it through. Agency sets it for each child it starts                                                                                                                                                          |
| `AGENCY_END_FILE`          | yes | no          | The file a subagent writes its final status to. Agency sets it for each child it starts                                                                                                                                                              |
| `AGENCY_PI_EXTENSION`      | yes | no          | An Agency extension that subagents load in place of the installed Agency. Agency passes it to each child. The `dev:pi` and `dev:pi-agency` tasks set it                                                                                              |
| `AGENCY_PREFLIGHT_REQUEST` | yes | no          | The question the `pi-agency` CLI puts to its preflight helper, in the `pi` it runs to answer                                                                                                                                                         |
| `AGENCY_PROJECT_TRUST`     | yes | no          | Agency's project trust decision and the folder it holds for. Agency sets it for each child it starts. A subagent, and a primary session after `/reload`, `/ag-reload`, new, resume or fork, follow it. A primary session that is starting ignores it |
| `PI_CODING_AGENT_DIR`      | yes | no          | Pi's config folder. Agency sets it for each child it starts to the parent's, where the parent resolved the child's trust and extensions                                                                                                              |
| `OSC7577_TOKEN`            | yes | no          | The token a terminal gives Pi to report how to resume it. Agency sets it empty for each child it starts, so a restarted terminal does not reopen the child                                                                                           |
