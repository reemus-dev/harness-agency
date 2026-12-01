import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {afterEach, describe, expect, test} from "vitest";
import {findPiPackageDir} from "./pi-location.js";

const PI_PACKAGE = "@earendil-works/pi-coding-agent";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, {force: true, recursive: true})),
  );
});

describe("findPiPackageDir", () => {
  test("follows a command linked into the Pi package", async () => {
    const root = await tempRoot();
    const pi = await piPackage(path.join(root, "lib/node_modules", PI_PACKAGE));
    const bin = path.join(root, "bin");
    await mkdir(bin);
    await symlink(path.join(pi, "dist/cli.js"), path.join(bin, "pi"));

    expect(findPiPackageDir({PATH: bin})).toBe(pi);
  });

  test("resolves from a wrapper script to the package's real folder", async () => {
    const root = await tempRoot();
    const store = await piPackage(
      path.join(root, "store/pi/node_modules", PI_PACKAGE),
    );
    const nodeModules = path.join(root, "install/node_modules");
    await mkdir(path.join(nodeModules, "@earendil-works"), {recursive: true});
    await symlink(store, path.join(nodeModules, PI_PACKAGE));
    const bin = path.join(nodeModules, ".bin");
    await executable(path.join(bin, "pi"));

    expect(findPiPackageDir({PATH: bin})).toBe(store);
  });

  test("follows the Pi installer's launcher to its active release", async () => {
    const root = await tempRoot();
    const agentDir = path.join(root, "agent");
    await executable(path.join(agentDir, "bin/pi"));
    const releases = path.join(agentDir, "install/releases");
    await linkedRelease(path.join(releases, "1.0.0"));
    const active = await linkedRelease(path.join(releases, "1.1.0"));
    await writeFile(path.join(agentDir, "install/current-version"), "1.1.0\n");
    const bin = path.join(root, "bin");
    await mkdir(bin);
    await symlink(path.join(agentDir, "bin/pi"), path.join(bin, "pi"));

    expect(findPiPackageDir({PATH: bin})).toBe(active);
  });

  test("skips a shim that leads to no Pi package", async () => {
    const root = await tempRoot();
    const shims = path.join(root, "shims");
    await mkdir(shims);
    await executable(path.join(root, "tools/version-manager"));
    await symlink(
      path.join(root, "tools/version-manager"),
      path.join(shims, "pi"),
    );

    expect(findPiPackageDir({PATH: shims})).toBeUndefined();

    const pi = await piPackage(path.join(root, "lib/node_modules", PI_PACKAGE));
    const bin = path.join(root, "bin");
    await mkdir(bin);
    await symlink(path.join(pi, "dist/cli.js"), path.join(bin, "pi"));

    expect(findPiPackageDir({PATH: [shims, bin].join(path.delimiter)})).toBe(
      pi,
    );
  });

  test("PI_PACKAGE_DIR wins over PATH, unless it holds no Pi package", async () => {
    const root = await tempRoot();
    const onPath = await piPackage(
      path.join(root, "lib/node_modules", PI_PACKAGE),
    );
    const bin = path.join(root, "bin");
    await mkdir(bin);
    await symlink(path.join(onPath, "dist/cli.js"), path.join(bin, "pi"));
    const override = await piPackage(
      path.join(root, "other/node_modules", PI_PACKAGE),
    );

    expect(findPiPackageDir({PATH: bin, PI_PACKAGE_DIR: override})).toBe(
      override,
    );
    expect(
      findPiPackageDir({PATH: bin, PI_PACKAGE_DIR: path.join(root, "empty")}),
    ).toBe(onPath);
  });

  test("reads PI_PACKAGE_DIR as Pi does: a file URL or a home-relative path", async () => {
    const root = await tempRoot();
    const pi = await piPackage(path.join(root, "node_modules", PI_PACKAGE));

    expect(findPiPackageDir({PI_PACKAGE_DIR: pathToFileURL(pi).href})).toBe(pi);
    expect(
      findPiPackageDir({
        HOME: root,
        PI_PACKAGE_DIR: `~/${path.relative(root, pi)}`,
      }),
    ).toBe(pi);
  });

  test("finds nothing without a pi on PATH", () => {
    expect(findPiPackageDir({PATH: ""})).toBeUndefined();
    expect(findPiPackageDir({})).toBeUndefined();
  });
});

/** A temp folder by its real path, since the lookup returns real paths. */
async function tempRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "agency-pi-")));
  tempDirs.push(root);
  return root;
}

/** Writes a minimal Pi package and returns its folder. */
async function piPackage(dir: string): Promise<string> {
  await mkdir(path.join(dir, "dist"), {recursive: true});
  await writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: PI_PACKAGE,
      type: "module",
      exports: {".": "./dist/index.js"},
    }),
  );
  await writeFile(path.join(dir, "dist/index.js"), "export {};\n");
  await executable(path.join(dir, "dist/cli.js"));
  return dir;
}

/** Writes a release the way npm installs one: the command links into Pi. */
async function linkedRelease(dir: string): Promise<string> {
  const pi = await piPackage(path.join(dir, "node_modules", PI_PACKAGE));
  await mkdir(path.join(dir, "node_modules/.bin"));
  await symlink(
    path.join(pi, "dist/cli.js"),
    path.join(dir, "node_modules/.bin/pi"),
  );
  return pi;
}

async function executable(file: string): Promise<void> {
  await mkdir(path.dirname(file), {recursive: true});
  await writeFile(file, "#!/bin/sh\n");
  await chmod(file, 0o755);
}
