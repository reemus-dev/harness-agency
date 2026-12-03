import path from "node:path";
import {defineConfig} from "tsdown";
import {thirdPartyLicenses} from "../../scripts/third-party-licenses.ts";

// The mod's folder must hold everything the script needs, so the bundle
// inlines the core and every dependency and may import only Node built-ins.
export default defineConfig({
  entry: "src/script.ts",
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
  // The script runs in Node, under the root config. This folder's config is
  // for the hooks, and extends types that only Claude Code writes.
  tsconfig: "../../tsconfig.json",
  deps: {alwaysBundle: [/.*/u], onlyBundle: false, onlyImport: []},
});
