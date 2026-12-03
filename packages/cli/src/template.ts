// TODO: use `FileSystem` once it can remove a directory only when it is empty.
// FileSystem has no remove-only-if-empty: `remove` refuses a directory without `recursive`, and
// with it would delete what another process added.
// oxlint-disable-next-line eslint/no-restricted-imports
import { rmdir } from "node:fs/promises";
import { Effect, FileSystem, Path } from "effect";
import { exampleAgentSource, gitignoreSource, pinnedDependencies } from "create-mitome/template";
import type { ProviderChoice } from "create-mitome/template";
import cliPackage from "../package.json" with { type: "json" };
import { runtimeError } from "./errors.js";
import { shell, shellQuote } from "./shell.js";
import type { Shell } from "./shell.js";

export { type Shell, shell, shellQuote } from "./shell.js";
import { newCommand, quitCommand, starterKeys } from "./terminal/keys.js";

export interface InitOptions {
  readonly provider: ProviderChoice;
  readonly model: string;
}

export type FileMap = ReadonlyMap<string, string>;

/** The command that signs in to `provider` through the terminal Host, started as `command`. */
export const signInCommand = (provider: ProviderChoice, command = "mitome"): string =>
  `${command} auth login ${provider.id}`;

/** How `provider` gets its credential, as a command to run before `mitome`: its API key if it takes one. */
export const signIn = (provider: ProviderChoice, shell: Shell, command = "mitome"): string =>
  provider.apiKey === undefined
    ? signInCommand(provider, command)
    : shell === "powershell"
      ? `$env:${provider.apiKey.env} = "your key"`
      : `export ${provider.apiKey.env}="your key"`;

/** What makes Bun's executable act as Bun's own installer. */
export const bunInstallerEnv = "BUN_BE_BUN";

/**
 * Installs a Configuration's dependencies with `executable` (a word of `shell`) acting as Bun's
 * own installer, so no separate package manager is needed. PowerShell has no per-command
 * environment, so the variable is removed again: left set, every later `mitome` would act as Bun.
 */
export const installCommand = (executable: string, shell: Shell): string =>
  shell === "powershell"
    ? `$env:${bunInstallerEnv} = "1"; & ${executable} install; Remove-Item Env:${bunInstallerEnv}`
    : `${bunInstallerEnv}=1 ${executable} install`;

/** What installs a Configuration's dependencies: the running executable, as `mitome init` does. */
export const liveInstallCommand = (): string =>
  installCommand(shellQuote(process.execPath, shell), shell);

/**
 * The dependencies a written Configuration pins: the library's, the terminal Host's and the Bun
 * runtime the Host runs on.
 */
export const configurationDependencies = {
  ...pinnedDependencies,
  "@mitome/cli": cliPackage.version,
  // shortcut: Effect's packages are released together, so this is Effect's version; read the
  // workspace's own once one of them is released alone.
  "@effect/platform-bun": pinnedDependencies.effect,
};

const configurationSource = ({ provider, model }: InitOptions): string =>
  `import { Mitome } from "@mitome/core";
${provider.import}
import { agent } from "./agent.ts";

export const config = Mitome.make({
  agent,
${provider.note === undefined ? "" : `  // ${provider.note}\n`}  providers: [${provider.factory}],
  model: ${JSON.stringify(`${provider.id}/${model}`)},
});
`;

/** The program `mitome` runs: the terminal Host, given the Configuration and the starter keys. */
export const programSource = `import { BunRuntime } from "@effect/platform-bun";
import { terminal } from "@mitome/cli";
import { config } from "./config.ts";

terminal(config, ${starterKeys}).pipe(BunRuntime.runMain);
`;

const agentPackageSource = (): string =>
  `${JSON.stringify(
    {
      name: "mitome-agent",
      private: true,
      type: "module",
      dependencies: configurationDependencies,
    },
    null,
    2,
  )}\n`;

const tsconfigSource = `${JSON.stringify(
  {
    compilerOptions: {
      target: "ESNext",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      strict: true,
      noEmit: true,
      // The files import each other as `./agent.ts`, as Bun runs them.
      allowImportingTsExtensions: true,
      // Effect's transitive declarations (msgpackr) reference Node globals; a fresh project
      // has no @types/node, so checking them would fail before any user code is reached.
      skipLibCheck: true,
    },
    include: ["**/*.ts"],
  },
  null,
  2,
)}\n`;

const credentialSource = ({ apiKey, oauth }: ProviderChoice): string =>
  apiKey === undefined
    ? `Sign in with your ChatGPT account, through OpenAI's \`codex login\`, in the browser or with a device code; the sign-in is kept in ${oauth.where}:`
    : `Set \`${apiKey.env}\` in the environment that runs \`mitome\`, or store it with \`mitome auth login\`:`;

const readmeSource = (provider: ProviderChoice): string => `# Mitome Configuration

This directory is Mitome's default Configuration: \`mitome\` runs \`index.ts\` here when no \`--config\` is given. Keep it in Git to use the same Agent on another machine; its \`.gitignore\` leaves out the keys, sign-ins and conversations Mitome keeps here when \`MITOME_HOME\` names this directory.

- \`agent.ts\` describes the Agent: its Instructions and the Extensions it uses. The \`dice\` Extension adds a \`roll\` Tool that needs Approval.
- \`config.ts\` is the Configuration: the Agent with the Providers and the Model it runs with. Any program can import it.
- \`index.ts\` is the program \`mitome\` runs: the terminal, given the Configuration and its keys. \`bun index.ts\` runs it too.

## Sign in

${credentialSource(provider)}

\`\`\`sh
${signIn(provider, "posix")}
\`\`\`
${
  provider.apiKey === undefined
    ? ""
    : `
In PowerShell:

\`\`\`powershell
${signIn(provider, "powershell")}
\`\`\`
`
}${
  provider.apiKey === undefined || provider.oauth === undefined
    ? ""
    : `
Or sign in with OAuth instead, to ${provider.oauth.where}; an API key that is found takes precedence:

\`\`\`sh
${signInCommand(provider)} --method oauth
\`\`\`
`
}
## Run

\`\`\`sh
mitome                    # opens the terminal
mitome run "Roll a die."  # runs once and prints the result
mitome auth status        # says whether each Provider's credential is ready
\`\`\`

In the terminal, Enter sends, Ctrl+J starts a new line (and Shift+Enter where the terminal reports it; elsewhere it sends), Escape interrupts, and Ctrl+D or \`/${quitCommand.name}\` closes it; \`/${newCommand.name}\` starts a new conversation. Typing \`/\` lists the Commands. Change the keys in \`index.ts\`.

A Tool that needs Approval is asked about in the terminal (\`mitome\`) and denied in \`mitome run\`, which tells the Model and finishes.

After cloning this directory, install its dependencies by running \`${installCommand("mitome", "posix")}\` in it (in PowerShell: \`${installCommand("mitome", "powershell")}\`).
`;

/**
 * The scaffold's ignore rules, and what Mitome keeps in the state directory, which is this
 * directory when `MITOME_HOME` names it: stored keys, the Codex home and the conversations.
 */
const gitignore = `${gitignoreSource}/secrets/
/codex/
/transcripts/
`;

export const configurationPlan = (options: InitOptions): FileMap =>
  new Map([
    ["package.json", agentPackageSource()],
    ["agent.ts", exampleAgentSource],
    ["config.ts", configurationSource(options)],
    ["index.ts", programSource],
    ["tsconfig.json", tsconfigSource],
    [".gitignore", gitignore],
    ["README.md", readmeSource(options.provider)],
  ]);

/** Fails, naming the directory, unless it is missing or empty. */
export const ensureEmpty = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.readDirectory(directory).pipe(
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([])),
    Effect.mapError(runtimeError),
    Effect.filterOrFail(
      (entries) => entries.length === 0,
      () => new Error(`${directory} is not empty`),
    ),
  );
});

/**
 * Writes every file of `plan` into `directory`, or none: when one cannot be created, or it is
 * interrupted before the last one, the files and directories this call created are removed again.
 * Nothing that existed is overwritten.
 */
export const writeConfiguration = Effect.fnUntraced(function* (directory: string, plan: FileMap) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* ensureEmpty(directory);

  const missing: Array<string> = [];
  for (
    let at = directory;
    !(yield* fs.exists(at).pipe(Effect.mapError(runtimeError)));
    at = path.dirname(at)
  ) {
    missing.unshift(at);
    // A root that does not exist, such as a missing drive, is its own parent; making it says why.
    if (path.dirname(at) === at) {
      break;
    }
  }
  const made: Array<string> = [];
  const written: Array<string> = [];
  yield* Effect.gen(function* () {
    // A config directory holds code `mitome` runs, so one created here is private to the user
    // (the XDG base directory rule); an existing one keeps its mode. Created one at a time from the
    // top and recorded as made, so that exactly those are removed again.
    for (const at of missing) {
      yield* fs.makeDirectory(at, { mode: 0o700 }).pipe(
        Effect.andThen(Effect.sync(() => void made.push(at))),
        // Another process created it after the check: it is not this call's.
        Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.void),
        Effect.mapError(runtimeError),
        Effect.uninterruptible,
      );
    }
    for (const [file, contents] of plan) {
      const target = path.join(directory, file);
      // Uninterruptible, so a file is recorded once created and an interruption lands between files.
      yield* Effect.gen(function* () {
        // Exclusive creation is the guarantee; the preflight above is only the friendly diagnostic.
        const handle = yield* fs.open(target, { flag: "wx" });
        written.push(target);
        yield* handle.writeAll(new TextEncoder().encode(contents));
      }).pipe(Effect.scoped, Effect.mapError(runtimeError), Effect.uninterruptible);
    }
  }).pipe(
    Effect.onError(() =>
      Effect.gen(function* () {
        yield* Effect.forEach(written, (file) => Effect.ignore(fs.remove(file, { force: true })), {
          concurrency: "unbounded",
          discard: true,
        });
        // Deepest first; rmdir leaves one that gained someone else's entry, and so those above it.
        for (const at of made.toReversed()) {
          const removed = yield* Effect.promise(() =>
            rmdir(at).then(
              () => true,
              () => false,
            ),
          );
          if (!removed) {
            break;
          }
        }
      }),
    ),
  );
});
