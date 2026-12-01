import {defineConfig} from "tsdown";

const PI_PACKAGES = [/^@earendil-works\//u, "typebox"];

// Pi supplies its own packages to an extension, and the CLI reads them from
// its peer install. The build inlines everything else, the private core
// included, so the output may import only those packages and Node built-ins.
export default defineConfig({
  entry: {extension: "src/index.ts", cli: "cli/cli.ts"},
  format: "esm",
  platform: "node",
  outDir: "dist",
  dts: false,
  deps: {
    neverBundle: PI_PACKAGES,
    alwaysBundle: [/.*/u],
    onlyBundle: false,
    onlyImport: PI_PACKAGES,
  },
});
