import {
  launchLabel,
  type SubagentLauncher,
  type SubagentLauncherOptions,
  type SubagentLaunchHandle,
  type SubagentLaunchRequest,
  withContainerLock,
} from "../launcher.js";
import type {RexLaunchRef} from "../refs.js";
import {buildLaunchArgv} from "../shell.js";
import {createRexClient, type RexClient} from "./client.js";

const SUBAGENT_SESSION_LABEL = "agency";
const SESSION_LOCK_NAME = "rex-session";

/** Creates the concrete Rex-backed subagent launcher. */
export function createRexSubagentLauncher(
  options: SubagentLauncherOptions = {},
): SubagentLauncher {
  return {
    async start(request: SubagentLaunchRequest): Promise<SubagentLaunchHandle> {
      const command = buildLaunchArgv(request, options.loginShellPath);
      const rex = createRexClient();
      const sessionId = await ensureSubagentSession(rex);
      const label = launchLabel(request);

      let blockId: string;
      try {
        ({blockId} = await rex.createWindow({
          sessionId,
          label,
          cwd: request.command.cwd,
          command,
        }));
      } catch (cause) {
        // The window may exist even when its creation response is lost.
        await closeWindowsByLabel(rex, sessionId, label).catch(() => {});
        throw cause;
      }

      // `rex wait` reports an exit that happened before it started, so
      // watches can begin any time after creation.
      const ref: RexLaunchRef = {kind: "rex", sessionId, blockId};
      const watches = new Set<AbortController>();
      const release = () => {
        for (const watch of watches) watch.abort();
      };
      let stopPromise: Promise<void> | undefined;

      return {
        ref,
        async waitForExit(signal) {
          const watch = new AbortController();
          watches.add(watch);
          try {
            await rex.waitForExit(
              sessionId,
              blockId,
              AbortSignal.any([signal, watch.signal]),
            );
          } finally {
            watches.delete(watch);
          }
        },
        release,
        stop() {
          stopPromise ??= (async () => {
            release();
            await closeRexLaunch(ref).catch(() => {});
          })();
          return stopPromise;
        },
      };
    },
  };
}

/** Closes a launched block, ending its program and its window. */
export async function closeRexLaunch(ref: RexLaunchRef): Promise<void> {
  await createRexClient().closeBlock(ref.sessionId, ref.blockId);
}

async function closeWindowsByLabel(
  rex: RexClient,
  sessionId: string,
  label: string,
): Promise<void> {
  const windows = await rex.listWindows(sessionId);
  await Promise.allSettled(
    windows
      .filter((window) => window.label === label)
      .map((window) => rex.closeWindow(sessionId, window.id)),
  );
}

/**
 * Rex sessions survive with no windows, so unlike Herdr the session needs no
 * placeholder tab.
 */
async function ensureSubagentSession(rex: RexClient): Promise<string> {
  return await withContainerLock(SESSION_LOCK_NAME, async () => {
    const existing = await rex.findSession(SUBAGENT_SESSION_LABEL);
    return existing ?? (await rex.createSession(SUBAGENT_SESSION_LABEL));
  });
}
