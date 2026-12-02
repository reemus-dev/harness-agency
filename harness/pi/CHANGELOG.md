# Changelog

> Sorted from newest to oldest

- (breaking) Settings keys that belong to Pi take a `pi.` prefix in
  `settings.yaml`: `pi.models`, `pi.variants`, `pi.tools`, `pi.skills`,
  `pi.extensions`, `pi.flags`, and `pi.env` under an agent, and `pi.tools` and
  `pi.skills` at the top level. The shared keys keep their names. A Pi key
  without the prefix is an error, and a `claude.` key is skipped

- (enhancement) Add the agent key `harnesses`, which lists the harnesses an
  agent is for, and `pi.defaultAgent`, which replaces `defaultAgent` on Pi

- (enhancement) `AGENCY_DIR` names the global Agency folder in place of
  `~/.agents/agency`. Sessions and state follow it, and every subagent receives
  it

- (enhancement) Add the template variables `harness`, `harnessName`, `isPi`, and
  `isClaude`. Accept the tags `claude_section`, `claude_sections_remaining`, and
  `claude_cache_boundary`, which render nothing on Pi

- (enhancement) Launch subagents in Rex when the caller runs inside Rex, in a
  dedicated `agency` session, and in Herdr otherwise. `pi-agency wait` and
  `stop` close tabs through the multiplexer recorded in the run, from any shell.
  Concurrent launches from separate processes no longer create duplicate
  workspaces

- (breaking) Expose `toolGuidelines` as Pi's complete map of guideline arrays
  keyed by tool name, rather than a flat array. Add `toolsSelectedGuidelines`
  and `toolSelectedSnippets` as selected-tool subsets of `toolGuidelines` and
  `toolSnippets`. Expose Pi's additional `promptGuidelines` as a separate array

- (breaking) Tool settings now contain only `include` and `exclude` modifiers
  for the live active set. Child execution restrictions use Pi's
  `--exclude-tools` flag through agent `flags`

- (fix) Preserve enabled Pi 0.99.1 built-in extensions in filtered child
  launches, with settings and Agency exclusions applied

- (fix) Preserve Pi's session model and thinking level when Agency restores an
  agent after reload, resume, fork, or reopening an existing session

- (enhancement) Accept Pi extension sources for subagents. Package includes load
  all package resources, while npm package and local path exclusions remove
  matching resources before child startup

- (fix) Preserve explicit Pi `--model` and `--thinking` choices during automatic
  primary agent activation. Later `/ag-set` and `/ag-reload` commands still
  apply the complete agent target

- (enhancement) Add `AGENCY_AGENT_ID` to select a non-persisted primary-session
  startup agent before the saved `/ag-set` choice and `defaultAgent`. Unusable
  IDs warn and fall through to those existing startup choices

- (enhancement) Support top-level `tools` and `skills` defaults in settings.
  Agent-specific properties take precedence over top-level defaults across
  scopes. Resource maps replace wholesale

- (breaking) Replace tool, skill, and extension scalar/list settings with maps
  requiring `base: all | default | none` and optional `include`/`exclude`
  arrays. Tool `default` preserves the currently active tools. Exclusions win

- (enhancement) Filter subagent extensions before Pi starts using native Pi
  discovery in the primary environment during spawn preparation, then launch Pi
  directly. Filtered launches pin non-interactive project trust from flags and
  saved policy, denying undecided trust instead of invoking trust callbacks or
  prompts. Agency always remains loaded

- (breaking) Centralize every agent field, including `name` and `description`,
  under `agents.<filename-id>` in `settings.yaml`. Agent Markdown files are now
  full prompt templates with no frontmatter parsing. `mode` and a non-empty
  `models` array are required

- (enhancement) Shallow-merge project agent settings over global settings per
  supplied property, replacing maps and arrays wholesale before applying
  defaults. Project prompts replace global prompts independently by filename ID

- (fix) Warn and exclude agents missing either settings or a prompt, isolate
  invalid entries from valid siblings, and treat malformed YAML or an invalid
  settings-file envelope as a file error

- (enhancement) Add `disableAgents` settings to remove selected agent IDs from
  the loaded global/project catalog

- (enhancement) Add per-agent model target pools with model-specific thinking
  levels and env overrides, named subagent variants, and durable cross-process
  round-robin allocation. New conversations select a target. Continuations let
  Pi restore model/thinking and reload the selected target env from `state.json`

- (breaking) Replace scalar agent `model`/`thinking` frontmatter with required
  non-empty `models` target arrays. Primary sessions use the first target and
  ignore variants

- (refactor) Extract the shared temp root into `constants.ts` as
  `agencyTempDirectory()` (path) and `ensureAgencyTempDirectory()` (path +
  mkdir), so every caller resolves the same `pi-agency` root, and nest the
  control socket + stderr capture under a `subagents/` subfolder
  (`$TMPDIR/pi-agency/subagents/<id>.{sock,log}`)

- (enhancement) Move durable subagent run data (`prompt.md`, `session.jsonl`)
  out of temp to a permanent, project-organized store at
  `~/.agents/agency/sessions/<cwd-slug>/<session-stem>_<sid>/<run-id>/`,
  mirroring Pi's own session-log layout so a run correlates with Pi's session
  file by plain string match. Ephemeral artifacts (control socket, stderr
  capture) stay in temp keyed by run id. Adds a non-blocking, 30-day age-based
  prune that runs on primary session start

- (refactor) Move the cross-cutting env-var name constants
  (`AGENCY_SUBAGENT_ID`, `AGENCY_CONTROL_SOCKET`) into `constants.ts`, removing
  `subagent-tool`'s cross-domain import from `session/mode.ts`

- (refactor) Merge `mode-primary/` and `mode-subagent/` into a single `modes/`
  dir with `<mode>-`prefixed files, dropping the single-file `mode-primary/` dir
  and the duplicate `activation.ts` filename

- (refactor) Use `AGENCY_SUBAGENT_ID` instead of `--subagent` to activate child
  subagent mode

- (enhancement) Capture a subagent child's stderr to `stderr.log` in its run dir
  and fold it into the error raised on startup failure, so a crash before the
  control socket binds (bad flag, extension load error) reports the underlying
  cause instead of an opaque "exited before binding" message

- (fix) Anchor the Herdr subagent workspace's placeholder `_` tab to the stable
  runs dir instead of an arbitrary child's project dir, so its cwd always exists

- (fix) Configure subagent model/thinking via Pi CLI flags to avoid persisting
  those selections globally
