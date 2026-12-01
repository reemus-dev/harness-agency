# Agency Subagents — Future Work

Capabilities considered but not built. Each entry: what it adds, and what it
requires or why it is parked. Shipped behavior lives in `README.md`; design
rationale in `AGENTS.md`.

## Upcoming

Committed, near-term.

### TUI rendering

Live child state in the UI. The tool already spawns, runs, and returns results
headless — this is presentation only.

- **Per-child tool-call row** — source is the socket `status` reply
  (`ControlStatus`: idle / turns / toolCalls / activity), polled. Today
  `onUpdate` fires a single "running" ping; nothing polls `status` yet.
- **Subagents widget** — aggregate live status:

  ```txt
  Subagents: 2 running, 1 finished
  - scout-1 running: tool call
  - reviewer-2 finished
  ```

  Redundant under foreground (one child per blocking call); pays off once
  background lands. The widget reports — the tool is the control surface.

- **`SessionFileMonitor`** (built, parent-side, currently unwired) is the richer
  progress source if per-tool-call detail beyond `ControlStatus` is wanted.

## Shelved

Deferred or undecided. Build when a real workflow needs it, not before.

### Background spawn

The tool returns a child id immediately, the child runs across turns, and the
parent polls status / collects the result / aborts via later tool calls — the
keystone for "spawn several, walk away, check back."

Foreground covers the dominant case: parallel tool calls run children
concurrently and block for synthesis. Background only pays off for long
unattended children where blocking a turn is the wrong UX. It pulls in three
dependents foreground does not need:

| Needs                      | For                                                          |
| -------------------------- | ------------------------------------------------------------ |
| Cross-turn child registry  | finding the child on a later turn                            |
| Result delivery model      | push (`sendMessage` + `triggerTurn`) or pull (`result` tool) |
| Notification dedup / batch | surfacing async completions without spam                     |

Additive — the socket and launcher already support it, so re-adding is
parent-side only, no redesign.

Outside Pi, the `pi-agency` CLI already works this way: run records are the
cross-process registry and `wait` is the pull model. A Pi-side version could
reuse both.

### Other

| Capability                                        | Note                                                                             |
| ------------------------------------------------- | -------------------------------------------------------------------------------- |
| Recursion (children spawn children)               | off by design; depth-limited nesting feasible via env-var counters               |
| Fork context into a child session                 | parent owns the session path; cheap to seed later                                |
| Approval escalation over the socket               | child's denied action → parent approves → response back; keep protocol versioned |
| Mid-run steering / injection                      | revisit only if spawn / result / status / abort prove insufficient               |
| Extra launchers (headless RPC, more multiplexers) | add a launch ref kind and a launcher under `src/launchers/` (see AGENTS.md)      |
