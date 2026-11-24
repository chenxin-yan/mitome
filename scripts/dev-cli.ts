#!/usr/bin/env bun
// Runs the `mitome` launcher with the packages' sources against the git-ignored .dev-home sandbox
// (ADR-0030).
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const devHome = join(root, ".dev-home");

// The sources import the generated model-hint modules, which a fresh clone lacks and a branch
// switch leaves stale. Generating them reads only the repository; `vp run hints:generate` would
// also work, but downloads its package manager into a HOME that has none.
const hints = Bun.spawnSync([process.execPath, join(root, "scripts", "generate-model-hints.ts")], {
  stdout: "ignore",
  stderr: "inherit",
});
if (hints.exitCode !== 0) process.exit(hints.exitCode);

const child = Bun.spawn(
  [
    process.execPath,
    join(root, "packages", "cli", "scripts", "mitome.mjs"),
    ...process.argv.slice(2),
  ],
  {
    env: {
      ...process.env,
      // The workspace packages' sources, so an edit shows without a build (vite.shared.ts).
      BUN_OPTIONS: "--conditions=@mitome/source",
      MITOME_HOME: devHome,
      // The Anthropic sign-in lives in Anthropic's config directory, not in MITOME_HOME.
      ANTHROPIC_CONFIG_DIR: join(devHome, "anthropic"),
      // A command it prints runs this wrapper again, against the same state.
      MITOME_WRAPPER: "pnpm run dev:cli",
    },
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  },
);
process.exitCode = await child.exited;
