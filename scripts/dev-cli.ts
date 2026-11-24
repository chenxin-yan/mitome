#!/usr/bin/env bun
// Runs the `mitome` launcher against the git-ignored .dev-home sandbox (ADR-0030); the program it
// runs imports the built packages.
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const devHome = join(root, ".dev-home");

const child = Bun.spawn(
  [
    process.execPath,
    join(root, "packages", "cli", "scripts", "mitome.mjs"),
    ...process.argv.slice(2),
  ],
  {
    env: {
      ...process.env,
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
