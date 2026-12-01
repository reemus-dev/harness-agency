import {type FSWatcher, watch} from "node:fs";
import {open, stat} from "node:fs/promises";
import path from "node:path";
import {StringDecoder} from "node:string_decoder";
import {parseSessionLines} from "./parser.js";
import {projectSessionSnapshot} from "./state.js";
import type {
  MonitoredSessionEntry,
  SessionLineError,
  SessionMonitorSnapshot,
} from "./types.js";

const DEFAULT_POLL_INTERVAL_MS = 250;

export type SessionFileMonitorOptions = {
  /** Poll cadence used alongside fs.watch, in milliseconds. */
  pollIntervalMs?: number;
  /** Called once on start and whenever the projected snapshot changes. */
  onSnapshot?: (snapshot: SessionMonitorSnapshot) => Promise<void> | void;
};

/** Live monitor for one append-only Pi session JSONL file. */
export class SessionFileMonitor {
  private readonly pollIntervalMs: number;
  private readonly onSnapshot:
    | ((snapshot: SessionMonitorSnapshot) => Promise<void> | void)
    | undefined;
  private readonly targetFileName: string;
  private readonly targetDir: string;

  private watcher: FSWatcher | undefined;
  private pollTimer: NodeJS.Timeout | undefined;
  private started = false;
  private stopped = false;
  private reading: Promise<SessionMonitorSnapshot> | undefined;

  private offset = 0;
  private carry = "";
  private nextLineNumber = 1;
  private decoder = new StringDecoder("utf8");
  private entries: MonitoredSessionEntry[] = [];
  private lineErrors: SessionLineError[] = [];
  private current: SessionMonitorSnapshot;
  private emittedSnapshot = false;

  constructor(
    private readonly sessionPath: string,
    options: SessionFileMonitorOptions = {},
  ) {
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.onSnapshot = options.onSnapshot;
    this.targetFileName = path.basename(sessionPath);
    this.targetDir = path.dirname(sessionPath);
    this.current = this.project(false);
  }

  /** Starts watching and emits the current snapshot once. */
  async start() {
    if (this.started) return;

    this.started = true;
    this.stopped = false;
    this.startDirectoryWatch();
    this.pollTimer = setInterval(() => {
      void this.readNow().catch(() => {});
    }, this.pollIntervalMs);

    await this.readNow();
  }

  /** Reads newly appended bytes and returns the latest snapshot. */
  async readNow(): Promise<SessionMonitorSnapshot> {
    if (this.reading) return this.reading;

    this.reading = this.readNowUncoalesced().finally(() => {
      this.reading = undefined;
    });

    return this.reading;
  }

  /** Returns the latest projected snapshot without touching the file. */
  snapshot() {
    return this.current;
  }

  /** Stops watching and polling. Safe to call repeatedly. */
  stop() {
    if (this.stopped) return;

    this.stopped = true;
    this.started = false;

    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }

    if (this.watcher) {
      this.watcher.close();
      this.watcher = undefined;
    }
  }

  /** Performs one uncached file read pass for readNow's coalescing wrapper. */
  private async readNowUncoalesced() {
    const fileStat = await stat(this.sessionPath).catch(
      (cause: NodeJS.ErrnoException) => {
        if (cause.code === "ENOENT") return;
        throw cause;
      },
    );

    if (!fileStat) {
      this.resetReadState();
      return this.updateSnapshot(false);
    }

    if (fileStat.size < this.offset) {
      this.resetReadState();
    }

    if (fileStat.size > this.offset) {
      await this.readRange(this.offset, fileStat.size - this.offset);
      this.offset = fileStat.size;
    }

    return this.updateSnapshot(true);
  }

  private async readRange(position: number, length: number) {
    const handle = await open(this.sessionPath, "r");
    try {
      const buffer = Buffer.alloc(length);
      const {bytesRead} = await handle.read(buffer, 0, length, position);
      if (bytesRead === 0) return;

      const chunk = this.decoder.write(buffer.subarray(0, bytesRead));
      const {lines, carry} = readCompleteLines(`${this.carry}${chunk}`);
      this.carry = carry;
      if (lines.length === 0) return;

      const parsed = parseSessionLines(lines, {
        startLineNumber: this.nextLineNumber,
      });
      this.nextLineNumber += lines.length;
      this.entries.push(...parsed.entries);
      this.lineErrors.push(...parsed.lineErrors);
    } finally {
      await handle.close();
    }
  }

  private startDirectoryWatch() {
    try {
      this.watcher = watch(this.targetDir, (event, fileName) => {
        if (fileName && fileName.toString() !== this.targetFileName) return;
        if (event !== "change" && event !== "rename") return;
        void this.readNow().catch(() => {});
      });
    } catch {
      // Polling remains the source of truth when fs.watch is unavailable.
    }
  }

  private resetReadState() {
    this.offset = 0;
    this.carry = "";
    this.nextLineNumber = 1;
    this.decoder = new StringDecoder("utf8");
    this.entries = [];
    this.lineErrors = [];
  }

  private updateSnapshot(exists: boolean) {
    const next = this.project(exists);
    const changed = !snapshotsEqual(this.current, next);
    this.current = next;

    if (!this.emittedSnapshot || changed) {
      this.emittedSnapshot = true;
      void this.onSnapshot?.(this.current);
    }

    return this.current;
  }

  private project(exists: boolean) {
    return projectSessionSnapshot({
      exists,
      sessionPath: this.sessionPath,
      parsed: {
        entries: this.entries,
        lineErrors: this.lineErrors,
      },
    });
  }
}

function readCompleteLines(text: string) {
  const parts = text.split("\n");
  const carry = parts.pop() ?? "";
  return {lines: parts, carry};
}

function snapshotsEqual(
  left: SessionMonitorSnapshot,
  right: SessionMonitorSnapshot,
) {
  return JSON.stringify(left) === JSON.stringify(right);
}
