#!/usr/bin/env node
// The `mitome` launcher: it runs one program file with Bun and forwards the arguments, signals and
// exit status. The program is `--config <directory or file>`, a directory meaning its `index.ts`,
// or else `index.ts` in the config directory; the current directory is never searched. `mitome
// init` runs the CLI's own init, which needs no program. With `BUN_BE_BUN=1` it is Bun itself.
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configDirectory, configDirectoryMessage } from "@mitome/core/internal";
import { shell, shellQuote } from "#shell";

const fail = (message) => {
  process.stderr.write(`mitome: ${message}\n`);
  process.exit(1);
};

/**
 * Bun's executable for this platform, from the `bun` package: where its install script put it, or
 * else in the optional dependency the package manager installed for this platform (os/cpu/libc).
 */
const bunExecutable = () => {
  const bun = createRequire(createRequire(import.meta.url).resolve("bun/package.json"));
  // Before its install script runs, the package's own executable is a small stub that says so.
  const own = bun.resolve("./bin/bun.exe");
  if (statSync(own).size > 1_000_000) {
    return own;
  }
  const os = process.platform === "win32" ? "windows" : process.platform;
  const cpu = process.arch === "arm64" ? "aarch64" : process.arch;
  const executable = process.platform === "win32" ? "bun.exe" : "bun";
  const glibc = process.report.getReport().header.glibcVersionRuntime !== undefined;
  const flavors = process.platform === "linux" ? (glibc ? ["", "-musl"] : ["-musl", ""]) : [""];
  for (const flavor of flavors) {
    try {
      return bun.resolve(`@oven/bun-${os}-${cpu}${flavor}/bin/${executable}`);
    } catch {
      // Expected MODULE_NOT_FOUND for the flavor this platform did not install.
    }
  }
  fail(
    `no Bun executable for ${process.platform}-${process.arch}; reinstall @mitome/cli with its optional dependencies.`,
  );
};

const args = process.argv.slice(2);
/**
 * How Bun runs a program: reading nothing from the directory mitome is run in (no `bunfig.toml`,
 * no `.env`), and installing nothing on its own.
 */
const runtime = [
  `--config=${fileURLToPath(new URL("bunfig.toml", import.meta.url))}`,
  "--no-env-file",
  "--no-install",
];

let command;
// The arguments it was run with, without the subcommand, which the program prints in commands to
// paste after the command's name.
let started = [];
if (process.env.BUN_BE_BUN === "1") {
  command = args;
} else if (args[0] === "init") {
  command = [...runtime, fileURLToPath(import.meta.resolve("@mitome/cli/init")), ...args.slice(1)];
} else {
  const end = args.includes("--") ? args.indexOf("--") : args.length;
  const at = args.findIndex(
    (arg, index) => index < end && (arg === "--config" || arg.startsWith("--config=")),
  );
  let selected;
  let rest = args;
  if (at !== -1) {
    const inline = args[at].startsWith("--config=");
    selected = inline ? args[at].slice("--config=".length) : args.at(at + 1);
    if (selected === undefined || selected === "") {
      fail("--config needs a directory or a file.");
    }
    rest = [...args.slice(0, at), ...args.slice(at + (inline ? 1 : 2))];
    started = ["--config", selected];
  }
  let entry;
  if (selected === undefined) {
    const directory = configDirectory();
    if (directory === undefined) {
      fail(
        `No config directory for the default Configuration. ${configDirectoryMessage} Or select one with --config <path>.`,
      );
    }
    entry = join(directory, "index.ts");
  } else {
    const path = resolve(selected);
    entry = statSync(path, { throwIfNoEntry: false })?.isDirectory()
      ? join(path, "index.ts")
      : path;
  }
  const stats = statSync(entry, { throwIfNoEntry: false });
  if (stats === undefined) {
    fail(
      `No Configuration at ${entry}. Create the default one with mitome init, or select another with --config <path>.`,
    );
  }
  if (!stats.isFile()) {
    fail(
      `${entry} is not a file. Select a program file, or a directory holding index.ts, with --config <path>.`,
    );
  }
  command = [...runtime, entry, ...rest];
}

// A wrapper that starts this launcher for a person, such as the repository's `pnpm run dev:cli`, names
// the command that runs it again; it is for this launcher only and not passed on.
const { MITOME_WRAPPER: wrapper, ...inherited } = process.env;
const child = spawn(bunExecutable(), command, {
  stdio: "inherit",
  env: {
    ...inherited,
    MITOME_COMMAND: [wrapper || "mitome", ...started.map((word) => shellQuote(word, shell))].join(
      " ",
    ),
  },
});
// A signal that ends only this launcher would orphan the program before its shutdown grace begins.
const signals = ["SIGHUP", "SIGINT", "SIGTERM"];
const forward = (signal) => {
  // On Windows the program gets a console Ctrl+C or close itself; kill() cannot forward it gently.
  if (signal !== "SIGTERM" && process.platform === "win32") {
    return;
  }
  child.kill(signal);
};
for (const signal of signals) {
  process.on(signal, forward);
}
child.on("error", (error) => {
  throw error;
});
child.on("exit", (code, signal) => {
  for (const name of signals) {
    process.off(name, forward);
  }
  if (signal === null) {
    process.exitCode = code ?? 1;
  } else {
    process.kill(process.pid, signal);
  }
});
