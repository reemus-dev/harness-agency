# Known Issues

Findings from a full review of the extension. The first section must be fixed
before the first publish. We are aware of the rest, but they don't seem high
value enough or worthwhile actually addressing. They are recorded here so they
aren't re-discovered and re-litigated in future reviews.

## Fix before the first publish

- **Project settings bypass Pi's trust prompt for extensions.** A project's
  `.agents/agency/settings.yaml` can give an agent `--extension <path>` through
  `pi.flags`, or a source through `pi.extensions`. Agency passes it to the
  subagent's `pi` command, so the child loads that code without the prompt Pi
  shows before it trusts a project's own extensions. Opening a cloned repository
  and spawning its subagent would run the repository's code. Ask before a
  project scope adds an extension, or take extension sources from the global
  scope only.

## Correctness / robustness

| #   | Where                                                          | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `src/agent/prompt.ts` (`loadTemplates`)                        | **Template loading not fault-tolerant.** `loadTemplates` does bare `readFile` on every `*.md` path. Directory named `foo.md`, broken symlink, or unreadable file inside `templates/` → throws → `createAgentPromptRenderer` fails → `AgentRuntime.create` fails → entire extension dead for session. Agents dir (`config.ts`, `loadAgentsInDir`) handles per-file read errors gracefully; templates dir doesn't. Same pattern needed: skip + warn.                                                                                                                                                                                     |
| 2   | `src/agent/config.ts` (`loadAgencySettingsInDir`)              | **One bad settings file kills whole runtime — decided, won't fix.** `loadAgencySettingsInDir` throws on YAML/schema error → `loadAgencyConfig` rejects → runtime undefined → every command says "not loaded". Typo in _global_ `~/.agents/agency/settings.yaml` disables Agency in every project. Since the schema went `.strict()` (subagents 1a), unknown keys (`defaultAgnet:`) hit this path too — so blast radius is asymmetric vs agent files, where a typo excludes only that agent. Accepted: settings files are tiny, the startup warning names the file, and fix + `/ag-reload` recovers. Not worth a warn-and-degrade path. |
| 3   | `src/session/cmds/system-prompt.ts` (`bootstrapPromptCapture`) | **Bootstrap turn can wedge session.** `resolveBootstrapTurn` cleared only on `agent_end`. If the bootstrap turn never completes — user Esc-aborts, or active agent has broken template so `before_agent_start` fails and `turn_start` calls `ctx.abort()` — and `agent_end` doesn't fire on that path, the promise never resolves: command hangs forever, _and_ the `tool_call` handler blocks every future tool call in the session. No timeout, no abort signal. Wire `ctx.signal`/abort into the promise; verify whether Pi emits `agent_end` after abort.                                                                          |
| 4   | `src/session/cmds/system-prompt.ts` (`renderPreviewMessage`)   | **Preview renderer trusts persisted shape.** Checks `msg` is object, then calls `summarizeText(msg.prompt)` — message rehydrated from session file with older/different shape → `TypeError` in renderer. Cheap to validate `typeof msg.prompt === "string"` since other persisted entries are already versioned.                                                                                                                                                                                                                                                                                                                       |

## Smells / cleanup

| #   | Where                                         | Issue                                                                                                                                                                                                                                                                                                                                                       |
| --- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5   | `src/index.ts` (`session_start` handler)      | `Error Name` + `Error Stack` dumped into TUI notify — debug leftover. Keep message, drop stack (or gate behind env var).                                                                                                                                                                                                                                    |
| 6   | `src/index.ts` (`before_agent_start` handler) | `renderAgentSystemPrompt` returns `warnings`; main consumer destructures only `systemPrompt`. Warnings shown only by `/ag-prompt`. Either notify on render path too (config can drift post-reload) or stop returning them from the hot path. Also re-runs `resolveAgentConfig` every turn just for tools — cheap, but the warning recompute is wasted work. |

## Design notes (decided, not necessarily worth changing)

- **Skills typo silence** — unmatched skill selectors silently ignored
  (documented), unmatched tool selectors warn. Typo'd skill name silently drops
  the skill from the prompt. Parity warning would catch real mistakes; README
  says ignored is intentional.
- **Reserved tokens** — agent literally named `raw` or `markdown` unaddressable
  by id in `/ag-prompt` (`system-prompt.ts`, `parsePreviewArgs`). Edge case;
  could reject those ids at load.
- **Baseline schema evolution** — if Pi adds a thinking level, old persisted
  baseline fails `PiThinkingSchema` parse → skipped → recaptured from _live_
  state, which on resume may already be agent-mutated (`session/baseline.ts`,
  `readBaselineEntry`). The `v` field covers structural changes but not enum
  widening; consider `z.string()` + clamp instead of strict enum for the
  persisted form.
- **Windows** — `findPiOnPath` checks bare `pi` only (`prompt.ts`), no
  `.cmd`/`.exe`. Fine on darwin; note if portability ever matters.
