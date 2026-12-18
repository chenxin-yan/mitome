import { defineConfig } from "vite-plus";
import { libraryTasks, upstreamBuild } from "../../vite.shared.ts";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 15_000,
  },
  run: {
    tasks: {
      build: libraryTasks("packages/mitome", "packages/providers", "packages/create-mitome").build,
      // The CLI is a Bun program, so its tests run on Bun.
      test: {
        command: "bun --bun vp test run",
        dependsOn: ["build", upstreamBuild],
        cache: false,
      },
    },
  },
});
