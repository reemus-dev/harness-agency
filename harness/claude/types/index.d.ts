declare module "claude-code" {
  // Claude Code's own `PluginState` is an interface, and only an interface
  // merges with it.
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions
  interface PluginState {
    agency: {
      /** The active agent's name, which the status line shows. */
      agentLabel: string | null;
      /** Whether a row that `/ag-prompt` printed shows its report. */
      isReportOpen: StateFamily<boolean>;
      /** Whether that row also shows the prompt's text. */
      isPromptOpen: StateFamily<boolean>;
    };
  }
}
