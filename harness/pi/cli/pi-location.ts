import {readFileSync, realpathSync} from "node:fs";
import {findPackageJSON} from "node:module";
import os from "node:os";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

const PI_PACKAGE_NAME = "@earendil-works/pi-coding-agent";
const PI_COMMAND = "pi";
const RELEASE_VERSION = /^\w[\w.+-]*$/u;

/**
 * The package folder of the Pi this machine runs, so the CLI reads the same Pi
 * code as the sessions it starts. `PI_PACKAGE_DIR`, which Pi itself honours,
 * wins. Otherwise the first `pi` on `PATH` that leads to a Pi package does.
 */
export function findPiPackageDir(env: NodeJS.ProcessEnv): string | undefined {
  const override = env.PI_PACKAGE_DIR?.trim();
  if (override) {
    const packageDir = piPackageDirFrom(
      path.join(overridePath(override, env), "package.json"),
    );
    if (packageDir) return packageDir;
  }

  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;

    const packageDir = piPackageDirFrom(path.join(dir, PI_COMMAND));
    if (packageDir) return packageDir;
  }
  return undefined;
}

/** Pi also takes the override as a `file:` URL or a path under `~`. */
function overridePath(override: string, env: NodeJS.ProcessEnv): string {
  if (override.startsWith("file://")) return fileURLToPath(override);
  if (override === "~" || override.startsWith("~/")) {
    return path.join(env.HOME ?? os.homedir(), override.slice(2));
  }
  return override;
}

/**
 * The Pi package a file leads to: the one Node resolves from the file's real
 * location, or the one the Pi installer's launcher at that location runs. A
 * version manager's shim leads nowhere.
 */
function piPackageDirFrom(file: string): string | undefined {
  try {
    const realFile = realpathSync(file);
    return resolvePiFrom(realFile) ?? resolvePiFrom(activeRelease(realFile));
  } catch {
    return undefined;
  }
}

/**
 * Resolves the Pi package as Node would from a file. That covers a command
 * linked into the package and a wrapper script in a `node_modules/.bin` beside
 * it.
 */
function resolvePiFrom(file: string | undefined): string | undefined {
  if (!file) return undefined;
  try {
    const manifest = findPackageJSON(PI_PACKAGE_NAME, pathToFileURL(file));
    // Pi's own dependencies resolve from its real folder, not from a link.
    return manifest ? realpathSync(path.dirname(manifest)) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The command the Pi installer's launcher runs. The launcher sits in the `bin`
 * folder of Pi's agent folder, and reads the active release's version from
 * `install/current-version` in that agent folder.
 */
function activeRelease(launcher: string): string | undefined {
  const installDir = path.join(path.dirname(launcher), "..", "install");
  try {
    const version = readFileSync(
      path.join(installDir, "current-version"),
      "utf8",
    ).trim();
    if (!RELEASE_VERSION.test(version)) return undefined;

    return path.join(
      installDir,
      "releases",
      version,
      "node_modules",
      ".bin",
      PI_COMMAND,
    );
  } catch {
    return undefined;
  }
}
