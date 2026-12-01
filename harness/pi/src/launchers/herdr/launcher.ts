import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {ensureAgencyTempDirectory} from "../../constants.js";
import {
  launchLabel,
  type SubagentLauncher,
  type SubagentLauncherOptions,
  type SubagentLaunchHandle,
  type SubagentLaunchRequest,
  withContainerLock,
} from "../launcher.js";
import type {HerdrLaunchRef} from "../refs.js";
import {buildLaunchArgv} from "../shell.js";
import {createHerdrClient, type HerdrClient} from "./client.js";

const CLEANUP_TIMEOUT_MS = 10_000;
const SUBAGENT_WORKSPACE_LABEL = "🤖 agency";
const WORKSPACE_LOCK_NAME = "herdr-workspace";
const TAB_NOT_FOUND = "tab_not_found";

/** Creates the concrete Herdr-backed subagent launcher. */
export function createHerdrSubagentLauncher(
  options: SubagentLauncherOptions = {},
): SubagentLauncher {
  return {
    async start(request: SubagentLaunchRequest): Promise<SubagentLaunchHandle> {
      const command = buildLaunchArgv(request, options.loginShellPath);
      const herdr = createHerdrClient();
      const workspaceId = await ensureSubagentWorkspace(herdr);
      const exitSubscription = await herdr.subscribeToPaneExits();
      const tabLabel = launchLabel(request);
      let tabId: string | undefined;

      try {
        const tab = await herdr.applyLayout({
          workspaceId,
          tabLabel,
          cwd: request.command.cwd,
          command,
        });
        tabId = tab.tabId;
        exitSubscription.watch(workspaceId, tab.paneId);
        exitSubscription.throwIfFailed();

        const ref: HerdrLaunchRef = {kind: "herdr", tabId: tab.tabId};
        let stopPromise: Promise<void> | undefined;
        return {
          ref,
          waitForExit(signal) {
            return exitSubscription.waitForExit(signal);
          },
          release() {
            exitSubscription.close();
          },
          stop() {
            stopPromise ??= (async () => {
              exitSubscription.close();
              await closeHerdrLaunch(ref).catch(() => {});
            })();
            return stopPromise;
          },
        };
      } catch (cause) {
        exitSubscription.close();
        await (tabId
          ? herdr.closeTab(tabId).catch(() => {})
          : closeTabsByLabel(herdr, workspaceId, tabLabel).catch(() => {}));
        throw cause;
      }
    },
  };
}

/** Closes a launched tab. A tab already closed is the desired end state. */
export async function closeHerdrLaunch(ref: HerdrLaunchRef): Promise<void> {
  try {
    await createHerdrClient().closeTab(ref.tabId);
  } catch (cause) {
    if (!errorMessage(cause).includes(TAB_NOT_FOUND)) throw cause;
  }
}

async function closeTabsByLabel(
  herdr: HerdrClient,
  workspaceId: string,
  label: string,
): Promise<void> {
  const tabs = await herdr.listTabs(workspaceId, {
    timeoutMs: CLEANUP_TIMEOUT_MS,
  });
  const matchingTabs = tabs.filter((tab) => tab.label === label);
  await Promise.allSettled(
    matchingTabs.map((tab) =>
      herdr.closeTab(tab.id, {timeoutMs: CLEANUP_TIMEOUT_MS}),
    ),
  );
}

async function ensureSubagentWorkspace(herdr: HerdrClient): Promise<string> {
  return withContainerLock(WORKSPACE_LOCK_NAME, async () => {
    const workspaces = await herdr.listWorkspaces();
    const existing = workspaces.find(
      (workspace) => workspace.label === SUBAGENT_WORKSPACE_LABEL,
    );

    if (existing) {
      return existing.id;
    }

    // Creating a new workspace adds an initial tab and pane. Anchor it
    // to the stable subagent runs dir, not a child's project dir: the
    // tab is a forced placeholder, so its cwd must always exist.
    const tempDir = await ensureAgencyTempDirectory();
    const {workspaceId, tabId} = await herdr.createWorkspace({
      cwd: tempDir,
      label: SUBAGENT_WORKSPACE_LABEL,
    });

    // Rename the initial tab to a placeholder and leave it: closing it
    // would close the whole workspace.
    await herdr.renameTab(tabId, "_");

    return workspaceId;
  });
}
