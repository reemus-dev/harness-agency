// A tsdown plugin that writes the license notices of every package a build
// inlines into one file, since the bundles carry none of their own. Builds that
// share a file add to it, so a package with several builds gets one file.

import {readdirSync, readFileSync, writeFileSync} from "node:fs";
import path from "node:path";
import type {TsdownPlugin} from "tsdown";
import {z} from "zod";

type Notice = {name: string; version: string; license: string; text: string};

const ManifestSchema = z.object({
  name: z.string(),
  version: z.string(),
  license: z.string().optional(),
});

const NOTICE_FILE = /^(?:licen[cs]e|copying|notice)(?:\.[\w-]+)?$/iu;
const NODE_MODULES = `${path.sep}node_modules${path.sep}`;

/** The packages inlined so far, by the notices file they go in. */
const noticesByFile = new Map<string, Map<string, Notice>>();

/** The folder of the installed package that holds `moduleId`. */
function packageDir(moduleId: string): string | undefined {
  const index = moduleId.lastIndexOf(NODE_MODULES);
  if (index === -1) return undefined;
  const start = index + NODE_MODULES.length;
  const parts = moduleId.slice(start).split(path.sep);
  const nameParts = parts[0]?.startsWith("@") ? 2 : 1;
  return path.join(moduleId.slice(0, start), ...parts.slice(0, nameParts));
}

function readNotice(dir: string): Notice {
  const manifest = ManifestSchema.parse(
    JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")),
  );
  const files = readdirSync(dir)
    .filter((file) => NOTICE_FILE.test(file))
    .toSorted();
  if (files.length === 0) {
    throw new Error(
      `${manifest.name} has no license file, so its notice cannot ship`,
    );
  }
  return {
    name: manifest.name,
    version: manifest.version,
    license: manifest.license ?? "UNKNOWN",
    text: files
      .map((file) => readFileSync(path.join(dir, file), "utf8").trim())
      .join("\n\n"),
  };
}

function render(notices: Iterable<Notice>): string {
  const sections = [...notices]
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map(
      (notice) =>
        `## ${notice.name}@${notice.version} (${notice.license})\n\n\`\`\`text\n${notice.text}\n\`\`\``,
    );
  return `# Third-party licenses\n\nThis package's built files include the following packages.\n\n${sections.join("\n\n")}\n`;
}

/** Writes the notices of every inlined package to `file`. */
export function thirdPartyLicenses(file: string): TsdownPlugin {
  const notices = noticesByFile.get(file) ?? new Map<string, Notice>();
  noticesByFile.set(file, notices);

  return {
    name: "third-party-licenses",
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        for (const moduleId of output.moduleIds) {
          const dir = packageDir(moduleId);
          if (dir && !notices.has(dir)) notices.set(dir, readNotice(dir));
        }
      }
    },
    // The build that writes last has seen every other build's packages.
    writeBundle() {
      writeFileSync(file, render(notices.values()));
    },
  };
}
