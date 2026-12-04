---
name: pi-upgrade
description: >-
  Check a new Pi release against the Pi extension and the `pi-agency` CLI: what
  changed, what breaks, what needs updating, and what Agency code it lets us
  simplify. Use when the user mentions a new Pi version or asks to bump Pi.
---

# Pi Upgrade

Find what changed between the Pi version we pin and the target, judge its effect
on `harness/pi`, and propose a numbered list of changes. Change nothing until
the user picks items.

## Check

```sh
jq .devDependencies harness/pi/package.json            # pinned Pi
npm view @earendil-works/pi-coding-agent time --json   # releases
node .agents/skills/pi-upgrade/scripts/changelog.ts [from] [to] > <tmp file>
opensrc path npm:@earendil-works/pi-coding-agent@<v>   # tagged source
```

`changelog.ts` prints every Pi package's changelog from the pinned version to
the latest. Read all of it. Verify each lead in the tagged source, not from the
changelog wording alone.

Look hardest where Agency leans on Pi beyond its exported API: the tests that
import Pi's `dist/` files, the Pi facts Agency copies (built-in extension names,
reserved flags), and the platform constraints in `harness/pi/AGENTS.md`. The
`[UNTIL]` markers in `harness/pi` name Pi changes that would let us delete a
workaround.

The published extension runs in any Pi from the `peerDependencies` floor up, so
a change that needs a newer Pi means raising the floor. Flag that, don't assume
it.

## Propose

A short verdict, then one numbered list the user can answer per item: what
breaks, what needs updating, what we can simplify, and new Pi features worth
using. Give each item its `file:line` and the fix.

## Apply

On the user's direction:

1. Set the `@earendil-works/*` devDependencies in `harness/pi/package.json` to
   the target, and `typebox` to the version Pi pins.
2. Run `npm install`, then make the approved changes.
3. Run `mise run check:node` and `mise run test:e2e`.

Never upgrade the global Pi. The user does that by hand.
