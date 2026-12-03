import path from "node:path";
import {defineConfig, type UserConfig} from "tsdown";
import {thirdPartyLicenses} from "../../scripts/third-party-licenses.ts";

const PI_PACKAGES = [/^@earendil-works\//u, "typebox"];

const SHARED: UserConfig = {
  format: "esm",
  platform: "node",
  target: "node24",
  outDir: "dist",
  dts: false,
  plugins: [
    thirdPartyLicenses(
      path.join(import.meta.dirname, "THIRD_PARTY_LICENSES.md"),
    ),
  ],
};

// Every build inlines its dependencies, the private core included.
export default defineConfig([
  {
    // Pi runs these two and supplies its own packages, so they may import
    // those packages and Node built-ins. `preflight` is the helper that the
    // CLI has the `pi` on PATH run.
    ...SHARED,
    entry: {extension: "src/index.ts", preflight: "cli/pi-preflight-helper.ts"},
    deps: {
      neverBundle: PI_PACKAGES,
      alwaysBundle: [/.*/u],
      onlyBundle: false,
      onlyImport: PI_PACKAGES,
    },
  },
  {
    // The CLI runs in plain Node with no Pi beside it, so it may import only
    // Node built-ins. A Pi import anywhere in its module graph fails the build.
    ...SHARED,
    clean: false,
    entry: {cli: "cli/cli.ts"},
    deps: {
      neverBundle: PI_PACKAGES,
      alwaysBundle: [/.*/u],
      onlyBundle: false,
      onlyImport: [],
    },
  },
]);
