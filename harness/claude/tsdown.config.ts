import {defineConfig} from "tsdown";

// The mod's folder must hold everything the script needs, so the bundle
// inlines the core and every dependency and may import only Node built-ins.
export default defineConfig({
  entry: "src/render.ts",
  format: "esm",
  platform: "node",
  target: "node24",
  outDir: "dist",
  dts: false,
  deps: {alwaysBundle: [/.*/u], onlyBundle: false, onlyImport: []},
});
