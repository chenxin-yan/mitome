import { defineConfig } from "vite-plus";
import { hintsFirst, libraryTasks, pack, testConfig, upstreamBuild } from "../../vite.shared.ts";

export default defineConfig({
  ...testConfig,
  test: {
    ...testConfig.test,
    include: ["test/**/*.test.ts", "test/terminal.pty.ts"],
    testTimeout: 15_000,
  },
  pack: {
    ...pack,
    // `shell.ts` too, so the launcher finds it at `dist/shell.js` (`#shell`).
    entry: ["src/index.ts", "src/init-program.ts", "src/shell.ts"],
    // Declarations for the sources only: the tests' fixtures export values no declaration names.
    dts: { tsconfig: "tsconfig.build.json" },
    exports: {
      ...pack.exports,
      // oxlint-disable-next-line typescript/no-unsafe-assignment -- the pack options type the generated exports as `any`
      customExports: (exports) => ({ ".": exports["."], "./init": exports["./init-program"] }),
    },
  },
  run: {
    tasks: {
      build: libraryTasks.build,
      // The terminal needs the Bun runtime (OpenTUI), so the whole package's tests run on it.
      test: {
        command: "bun --bun vp test run --tags-filter=!dist",
        dependsOn: [hintsFirst],
        cache: false,
      },
      "test:dist": {
        command: "bun --bun vp test run --tags-filter=dist",
        dependsOn: ["build", upstreamBuild],
        cache: false,
      },
    },
  },
});
