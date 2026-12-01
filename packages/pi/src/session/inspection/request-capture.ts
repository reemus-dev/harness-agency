import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {readRequestContext} from "./context-request.js";

const BOOTSTRAP_PROMPT =
  "do not inspect files, do not use any tools, and reply with exactly 'OK'";
const BOOTSTRAP_START_TIMEOUT_MS = 30_000;

export type CapturedRequest = {
  api: string;
  capturedAt: string;
} & ReturnType<typeof readRequestContext>;

type PendingRefresh = {
  turn: {start: () => void; finish: () => void} | undefined;
};

const captures = new WeakMap<
  ExtensionAPI,
  ReturnType<typeof registerRequestCapture>
>();

/** Commands share one capture and refresh lifecycle per extension instance. */
export function getRequestCapture(pi: ExtensionAPI) {
  let capture = captures.get(pi);
  if (!capture) {
    capture = registerRequestCapture(pi);
    captures.set(pi, capture);
  }
  return capture;
}

function registerRequestCapture(pi: ExtensionAPI) {
  let latest: CapturedRequest | undefined;
  let active = false;
  let bootstrapTurn = false;
  let refresh: PendingRefresh | undefined;

  pi.on("session_start", () => {
    latest = undefined;
    active = false;
    bootstrapTurn = false;
    refresh?.turn?.start();
    refresh?.turn?.finish();
    refresh = undefined;
  });

  pi.on("before_agent_start", () => {
    // Input hooks may rewrite the submitted text before this event.
    bootstrapTurn = refresh?.turn !== undefined;
  });

  pi.on("agent_start", () => {
    active = true;
    if (bootstrapTurn) refresh?.turn?.start();
  });

  pi.on("before_provider_request", (event, ctx) => {
    // Exclude idle requests. Pi also warms during active turns, but this
    // hook exposes no request origin to distinguish those replays.
    if (!active) return;
    const api = ctx.model?.api ?? "the current API";
    latest = {
      api,
      capturedAt: new Date().toISOString(),
      ...readRequestContext(event.payload, api),
    };
  });

  pi.on("tool_call", () => {
    if (!active || !bootstrapTurn) return;
    return {
      block: true,
      reason: "System prompt preview bootstrap blocks tools",
    };
  });

  pi.on("agent_end", () => {
    active = false;
    bootstrapTurn = false;
    refresh?.turn?.finish();
  });

  return {
    get latest() {
      return latest;
    },

    async refresh(
      ctx: ExtensionCommandContext,
      beforeSend?: () => void,
    ): Promise<CapturedRequest | undefined> {
      if (!ctx.isIdle()) {
        ctx.ui.notify("Request capture requires an idle session", "warning");
        return;
      }
      if (!ctx.model) {
        ctx.ui.notify("Select a model before capturing a request", "warning");
        return;
      }
      if (refresh) {
        ctx.ui.notify("Request capture is already running", "warning");
        return;
      }

      // Reserve before confirmation so concurrent commands cannot replace
      // this invocation's waiters. Session changes invalidate the reservation.
      const operation: PendingRefresh = {turn: undefined};
      refresh = operation;
      let startTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const confirmed = await ctx.ui.confirm(
          "Capture current request",
          `This costs a model call and adds a tool-blocked exchange to the conversation.\n\nMessage: "${BOOTSTRAP_PROMPT}"`,
        );
        if (!confirmed || refresh !== operation) return;
        if (!ctx.isIdle()) {
          ctx.ui.notify("Request capture requires an idle session", "warning");
          return;
        }

        const previous = latest;
        const started = Promise.withResolvers<void>();
        const completed = Promise.withResolvers<void>();
        operation.turn = {start: started.resolve, finish: completed.resolve};
        // Pi reports asynchronous submission errors without emitting agent_start.
        startTimeout = setTimeout(() => {
          started.reject(
            new Error("Capture turn did not start within 30 seconds"),
          );
        }, BOOTSTRAP_START_TIMEOUT_MS);
        startTimeout.unref();

        beforeSend?.();
        pi.sendUserMessage(BOOTSTRAP_PROMPT);

        await started.promise;
        clearTimeout(startTimeout);
        await completed.promise;
        if (refresh !== operation) return;
        if (!latest || latest === previous) {
          ctx.ui.notify("No request captured", "warning");
          return;
        }
        return latest;
      } catch (cause) {
        ctx.ui.notify(
          `Request capture failed: ${errorMessage(cause)}`,
          "error",
        );
      } finally {
        clearTimeout(startTimeout);
        if (refresh === operation) refresh = undefined;
      }
    },
  };
}
