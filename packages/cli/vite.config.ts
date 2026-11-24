import { defineConfig } from "vite-plus";
import { libraryTasks, upstreamBuild } from "../../vite.shared.ts";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "test/terminal.pty.ts"],
    testTimeout: 15_000,
  },
  run: {
    tasks: {
      build: libraryTasks("packages/mitome", "packages/providers", "packages/create-mitome").build,
      // The terminal needs the Bun runtime (OpenTUI), so the whole package's tests run on it.
      test: {
        command: "bun --bun vp test run",
        dependsOn: ["build", upstreamBuild],
        cache: false,
      },
    },
  },
});
