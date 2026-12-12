# Agency for Pi

Internals of `@reemus/pi-agency`: the Pi extension and the `pi-agency` CLI. The
root [`AGENTS.md`](../../AGENTS.md) holds what applies to the whole workspace.

**Key Layout**:

- `README.md` — the public contract
- `cli/` — the `pi-agency` CLI, a second parent for the same children: commands
  (`cmds/`), run records (`runs.ts`), and the preflight that asks the `pi` on
  `PATH` (`pi-preflight.ts`)
- `src/index.ts` — extension entry: command and tool registration and lifecycle
  hook wiring
- `src/config.ts` — the settings keys Pi adds to Agency's shared ones
- `src/project-trust.ts`, `src/project-trust-env.ts` — whether Agency may read a
  project's config, and the decision recorded in `AGENCY_PROJECT_TRUST` that
  children and reloads follow
- `src/package-dir.ts` — the package folder, and the Agency extension that
  subagents load (`AGENCY_PI_EXTENSION` replaces it)
- `src/prompt/` — mode-agnostic Pi side of prompt rendering: template variables
  and section layout. The shared schemas, config loading, and the renderer come
  from `@reemus/harness-agency-core`
- `src/session/` — mode-aware session runtime: `AgentRuntime`, baseline,
  persistence, resolution, commands, mode contract (`mode.ts`)
- `src/modes/` — per-mode session lifecycle. One mode per `<mode>-`prefixed file
  (`primary-activation.ts`, `subagent-activation.ts`, `subagent-session.ts`).
  Subagent owns fatal startup policy + control socket wiring
- `src/session-control/` — child-hosted Unix control socket: NDJSON protocol,
  server, and parent-side client (Pi-agnostic transport)
- `src/subagent-tool/` — parent-side orchestration: spawn preparation and the
  `subagent` tool
- `src/launchers/` — multiplexer launchers behind one contract (`launcher.ts`),
  persisted launch refs (`refs.ts`), the shared login-shell argv (`shell.ts`),
  and the registry (`registry.ts`) that picks the caller's multiplexer and
  closes recorded launches. One folder per multiplexer (`herdr/`, `rex/`)

**Placement rules** (mode taxonomy):

- `config.ts` and `prompt/` never read the session mode — keep options generic
  and let the caller decide behavior.
- `session/` may dispatch on mode but never owns one mode's behavior. Behavior
  bodies live in `modes/` and are injected (see `AgencyMode` in `mode.ts`).
- `modes/` holds each mode's behavior in a `<mode>-`prefixed file (one mode per
  file, never cross-importing between modes).
- Dependency direction: `config.ts`, `prompt/` ← `session/` ← `modes/` ←
  `index.ts`. Never import downward.
- Parent-side orchestration subsystems (spawn, launchers, tools) are domains,
  not modes: they get their own top-level folders, never a home inside `prompt/`
  or `modes/`. The child-side control socket transport is the
  `src/session-control/` domain and remains Pi-agnostic.

## Design posture

- An active agent owns base instructions through `customPrompt`. Contribute
  named sections through Pi's mutable options and let Pi assemble the prompt.
  Preserve unrelated sections, `contextFiles`, and other extensions'
  `forceSystemPrompt` values. Supply selected skills to native options even when
  no custom skills section exists.
- For section syntax, resource ownership, and preview limits, read README's
  Prompt composition and Prompt previews sections.
- Keep Pi integration direct. This package is Pi-specific, so it puts no
  harness-neutral layer over Pi's API.
- Tool modifiers adjust live declarations. Child execution restrictions belong
  in Pi's `--exclude-tools` flag, passed through agent `flags`.

## Boundaries

- Prefer user-authored agent definitions over bundled catalogs.
- Child Pi sessions need explicit non-interactive permissions. Never rely on TUI
  approval inside a child.

## Accepted limitations

Known, and kept on purpose. Don't raise them again in reviews:

- An invalid settings file stops Agency loading for the session, in every
  project when it is the global one. Settings files are small, the error names
  the file, and `/ag-reload` recovers once it is fixed.
- Unmatched skill selectors are ignored, while unmatched tool selectors warn.
  The README documents this.
- `/ag-prompt` reads `raw` and `markdown` as formats, so it can't name an agent
  with either ID.
- A manual `AGENCY_SUBAGENT_ID=<id> pi` launch doesn't allocate from `models` or
  apply `variants`, `flags`, or `env`. Those happen when a parent spawns the
  child.

## Subagents

A subagent runs an ordinary agent definition. It is a runtime topology, not a
second prompt format. User-facing behavior is in `README.md`.

### Design decisions

| Decision                                                                         | Why                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Resolve extension exclusions before Pi starts                                    | The parent resolves and filters package resources using its environment and the shared cwd, pins non-interactive project trust, and launches Pi directly. Discovery does not execute extensions.                                                                                                                                           |
| Account login shell constructs the child environment                             | Matches a fresh terminal environment without copying primary Pi state. Exported project setup must run during login initialization, not only through prompt hooks.                                                                                                                                                                         |
| Agency socket is the active parent-child control plane                           | It carries the task handoff, status, abort, terminal reason, and `end.resultText`. RPC stdio is exclusive with the TUI and mux send-keys is brittle.                                                                                                                                                                                       |
| The subagent tool is foreground only, no global concurrency cap                  | Parallel tool calls run different conversations concurrently. One continuation cannot run twice at once. Background spawn inside Pi remains unbuilt.                                                                                                                                                                                       |
| Parent allocates model targets only for new conversations                        | Durable locked cursors coordinate round-robin. Pi restores model/thinking on continuation while Agency reapplies the selected target env stored in `state.json`.                                                                                                                                                                           |
| `AGENCY_SUBAGENT_ID` takes a catalog id, no path form                            | The only payoff of a path form is out-of-catalog defs, which nothing needs yet. Re-adding it is additive.                                                                                                                                                                                                                                  |
| Subagent activation fails fatally                                                | A child must never silently degrade to plain Pi. Inverts the primary-session "config errors never fatal" posture.                                                                                                                                                                                                                          |
| Agent settings are centralized and strictly validated                            | `settings.yaml` owns agent fields under `agents.<filename-id>`, with optional top-level `pi.tools` and `pi.skills` defaults below agent-specific properties across scopes. Markdown files are prompt-only Liquid templates with no frontmatter parsing.                                                                                    |
| A project's Agency config needs Pi's project trust                               | It can run code when a subagent starts. Pi trusts folders it finds nothing to protect in without asking, so Agency decides when a primary session starts from its own trust flag, Pi's decision, saved decisions, and `defaultProjectTrust`. Children, reloads, resumes, and forks follow the recorded decision in `AGENCY_PROJECT_TRUST`. |
| Project settings merge shallowly per agent property                              | A project can override selected properties while inheriting the rest. Maps and arrays replace wholesale, and project prompts replace independently by filename ID.                                                                                                                                                                         |
| Every child is a real Pi session. `AGENCY_SUBAGENT_ID=<id> pi` is human-runnable | Guarantees an escape hatch: any child can be observed, resumed, or driven by hand. Tool continuation relaunches a process against the same session file.                                                                                                                                                                                   |
| `pi-agency` CLI is a second parent split across processes                        | `start` detaches with the tab open, and `wait`/`stop` close it. `run-<n>.json` hands the launch ref and paths between processes, so no parent session or caller-specific coupling is needed.                                                                                                                                               |
| The caller's multiplexer picks new launches. The launch ref closes them          | Rex wins when `REX_BLOCK` is set, Herdr otherwise. Cleanup follows the ref's `kind` and carries every scope it needs, since the closing process may run elsewhere. A new multiplexer adds a ref schema, a launcher folder, and registry entries.                                                                                           |
| Child persists its final status to `end-<n>.json` before the end event           | Results outlive the tab, socket, and child process, so later or repeated collection never depends on a live child.                                                                                                                                                                                                                         |
| A child runs in its parent's Pi config folder                                    | The parent resolves the child's trust and extensions in that folder, so Agency sets `PI_CODING_AGENT_DIR` last and refuses `--agent-dir` in agent flags and CLI extras. The tool takes it from Pi. The CLI takes it from the trust helper, so it copies no Pi default.                                                                     |
| A terminal never reopens a child                                                 | A child reopened from its argv loses its Agency environment and runs as a primary session, beside a later continuation of the same session file that no live parent can see. Children get an empty `OSC7577_TOKEN`. Resuming by hand stays supported.                                                                                      |
| Subagent usage is best-effort                                                    | The child sums its task's reply usage per model into the end event, and the parent records it with `pi.appendUsage` when Pi has it. A child torn down before it ends reports nothing, and Pi's spending outside replies, such as compaction, is not counted.                                                                               |

### Platform constraints (verified)

- `pi.registerFlag` values aren't readable in the extension factory (applied
  after resource loading) — read them at `session_start` or later.
- `-e` paths load before auto-discovered extensions, in flag order.
  `--no-extensions` suppresses discovery but `-e` still loads. Discovery
  includes Pi's built-in extensions, whose `builtin:` identifiers are not
  filesystem paths. Pi orders the `-e` paths and the discovered extensions as
  two groups, and puts built-ins last within each. So `-e builtin:<name>` loads
  before every discovered extension, but last of all when every extension is an
  `-e` path, as in a `base: none` or filtered selection. Unmodified default/all
  selections delegate extension discovery and ordering to Pi.
- `before_agent_start` handlers share mutable prompt options in load order.
  Later writes to the same field or section win. A forced prompt string
  overrides structured composition. So a child's selection never moves Agency:
  it takes the place of the first enabled one, or follows the includes when none
  is enabled.
- TUI mode stays alive after the turn. RPC mode does not. A child starts with no
  prompt on its argv. Its Agency submits the parent's task through the control
  socket, so a child without a working Agency never runs it. The child confirms
  the task when Pi starts the run: at `before_agent_start`, or at
  `session_before_compact` when Pi compacts first.
- Pi creates the session file on the first user message. Monitors must tolerate
  it missing before then.
- Interactive shutdown exits 0 regardless of `process.exitCode`. Detect child
  failure via the control plane, not the exit code.

### References

- OpenCode — `mode: primary | subagent | all` catalog model
- Prior art:
  - https://github.com/nicobailon/pi-subagents
  - https://github.com/HazAT/pi-interactive-subagents
  - https://github.com/tintinweb/pi-subagents
  - https://github.com/gotgenes/pi-packages/tree/main/packages/pi-subagents
