import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as BunServices from "@effect/platform-bun/BunServices";
import { afterAll, beforeEach, describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  PlatformError,
  Predicate,
  Queue,
  Runtime,
  Sink,
  Stdio,
  Stream,
  Terminal,
} from "effect";
import { TestConsole } from "effect/testing";
import { CliOutput } from "effect/cli";
import { terminal, type TerminalOptions } from "@mitome/cli";
import cliPackage from "../package.json" with { type: "json" };
import { terminalCli } from "../src/commands.ts";
import { config as anthropicConfig, work as anthropicWork } from "./fixtures/anthropic/config.ts";
import { config as clashing } from "./fixtures/clash.ts";
import { config as dualConfig } from "./fixtures/dual.ts";
import { config } from "./fixtures/config/config.ts";
import { keys } from "./fixtures/config/keys.ts";
import { config as history } from "./fixtures/history/config.ts";
import { config as providersConfig } from "./fixtures/providers.ts";

const directory = await mkdtemp(join(tmpdir(), "mitome-cli-"));
const log = join(directory, "events.log");
const signedIn = join(directory, "state", "signed-in");
process.env.MITOME_FIXTURE_LOG = log;
process.env.MITOME_FIXTURE_SIGN_IN = signedIn;
// Stored API keys are looked up in the state directory: this test's own, never the person's.
process.env.MITOME_HOME = join(directory, "home");

const originalApiKey = process.env.FIXTURE_API_KEY;
afterAll(async () => {
  if (originalApiKey === undefined) delete process.env.FIXTURE_API_KEY;
  else process.env.FIXTURE_API_KEY = originalApiKey;
  await rm(directory, { recursive: true, force: true });
});
beforeEach(() => writeFile(log, ""));

const events = Effect.promise(async () =>
  (await readFile(log, "utf8")).split("\n").filter(Boolean),
);

/** The fixture Configuration's command line, and others' as a test chooses. */
const fixture = terminalCli(config, keys);

/** Runs a terminal command line in-process with scripted standard I/O. */
const cli = (
  args: ReadonlyArray<string>,
  options: {
    readonly stdin?: Stream.Stream<Uint8Array, PlatformError.PlatformError>;
    readonly terminal?: boolean;
    readonly stdoutTerminal?: boolean;
    readonly run?: typeof fixture;
    /** Keys a person types into the terminal's prompts, read once. */
    readonly keys?: ReadonlyArray<string>;
  } = {},
) =>
  Effect.gen(function* () {
    const typed = yield* Queue.make<Terminal.UserInput, Cause.Done>();
    yield* Queue.offerAll(
      typed,
      (options.keys ?? []).map((name) => ({
        input: Option.none(),
        key: { name, ctrl: false, meta: false, shift: false },
      })),
    );
    yield* Queue.end(typed);
    const displayed: Array<string> = [];
    const terminal = Terminal.make({
      columns: Effect.succeed(80),
      rows: Effect.succeed(24),
      size: Effect.die("unused"),
      readInput: Effect.succeed(typed),
      readLine: Effect.die("unused"),
      display: (text) => Effect.sync(() => void displayed.push(text)),
    });
    const stdout: Array<string> = [];
    const stdio = Stdio.layerTest({
      stdin: options.stdin ?? Stream.die(new Error("stdin must not be read")),
      stdinIsTerminal: Effect.succeed(options.terminal ?? false),
      stdoutIsTerminal: Effect.succeed(options.stdoutTerminal ?? false),
      stdout: () =>
        Sink.forEach((chunk) =>
          Effect.sync(() =>
            stdout.push(Predicate.isString(chunk) ? chunk : new TextDecoder().decode(chunk)),
          ),
        ),
    });
    const services = Layer.mergeAll(
      BunServices.layer,
      TestConsole.layer,
      CliOutput.layer(CliOutput.defaultFormatter({ colors: false })),
      stdio,
      Layer.succeed(Terminal.Terminal, terminal),
    );
    return yield* Effect.gen(function* () {
      // The test console keeps earlier commands' lines; report only this command's.
      const logged = (yield* TestConsole.logLines).length;
      const errored = (yield* TestConsole.errorLines).length;
      const exit = yield* Effect.exit((options.run ?? fixture)(args));
      return {
        exit,
        stdout: stdout.join(""),
        logs: (yield* TestConsole.logLines).slice(logged).join("\n"),
        errors: (yield* TestConsole.errorLines).slice(errored).join("\n"),
        displayed: displayed.join(""),
      };
    }).pipe(Effect.provide(services));
  });

const stdin = (text: string) => Stream.make(new TextEncoder().encode(text));

describe("mitome command", () => {
  it.effect("renders help and version", () =>
    Effect.gen(function* () {
      const help = yield* cli(["--help"]);
      expect(Exit.isSuccess(help.exit)).toBe(true);
      for (const name of ["run", "providers", "auth"]) expect(help.logs).toContain(name);
      expect(help.logs).toContain("With no subcommand, open the terminal");
      // The launcher's, not the terminal's.
      expect(help.logs).not.toContain("init");
      expect(help.logs).not.toContain("--config");

      const version = yield* cli(["--version"]);
      expect(Exit.isSuccess(version.exit)).toBe(true);
      expect(version.logs).toBe(`mitome v${cliPackage.version}`);
    }),
  );

  it.effect("rejects unknown flags with native parse errors", () =>
    Effect.gen(function* () {
      const result = yield* cli(["--unknown"]);
      expect(Exit.isFailure(result.exit)).toBe(true);
      expect(result.errors).toContain("ERROR");
      expect(yield* events).toEqual([]);
    }),
  );
});

describe("bare mitome", () => {
  it.effect("needs a terminal on stdin and stdout and loads nothing otherwise", () =>
    Effect.gen(function* () {
      for (const ends of [
        { terminal: false, stdoutTerminal: true },
        { terminal: true, stdoutTerminal: false },
      ]) {
        const result = yield* cli([], ends);
        expect(Exit.isFailure(result.exit)).toBe(true);
        expect(result.errors).toContain(
          "The terminal needs a terminal on standard input and output; use run otherwise.",
        );
        expect(result.stdout).toBe("");
      }
      expect(yield* events).toEqual([]);
    }),
  );

  it.effect("has no tui subcommand", () =>
    Effect.gen(function* () {
      const result = yield* cli(["tui"]);
      expect(Exit.isFailure(result.exit)).toBe(true);
      expect(result.errors).toContain("tui");
      expect(yield* events).toEqual([]);
    }),
  );

  it.effect("has no attachment or initial-input options", () =>
    Effect.gen(function* () {
      for (const args of [["--attach", "http://localhost"], ["hello"], ["--config", "."]]) {
        const result = yield* cli(args);
        expect(Exit.isFailure(result.exit)).toBe(true);
        expect(result.errors).toContain("ERROR");
      }
      expect(yield* events).toEqual([]);
    }),
  );
});

describe("bare mitome refuses to open the terminal", () => {
  const opened = (options: TerminalOptions, run = terminalCli(config, options)) =>
    cli([], { terminal: true, stdoutTerminal: true, run });

  it.effect("without a key that sends the input, before acquiring anything", () =>
    Effect.gen(function* () {
      const result = yield* opened({
        keys: { "ctrl+j": terminal.newline, "ctrl+d": "/quit" },
      });
      expect(Exit.isFailure(result.exit)).toBe(true);
      expect(result.errors).toContain(
        "No key sends the input: bind one to terminal.submit in the terminal's keys, for example:\n  enter: terminal.submit,",
      );
      expect(yield* events).toEqual([]);
    }),
  );

  it.effect("with a key it keeps for itself, naming it", () =>
    Effect.gen(function* () {
      const result = yield* opened({ keys: { enter: terminal.submit, tab: terminal.newline } });
      expect(Exit.isFailure(result.exit)).toBe(true);
      expect(result.errors).toContain(
        'Key "tab" cannot be bound: it always moves between an Approval and the input.',
      );
    }),
  );

  it.effect("with a key not written in the one notation", () =>
    Effect.gen(function* () {
      for (const key of ["Ctrl+d", "ctrl-d", "shift+ctrl+d", "ctrl+/", "f13", " enter"]) {
        const result = yield* opened({ keys: { enter: terminal.submit, [key]: "/quit" } });
        expect(Exit.isFailure(result.exit)).toBe(true);
        expect(result.errors).toContain(`Key "${key}" must be written in lowercase`);
      }
      expect(yield* events).toEqual([]);
    }),
  );

  it.effect("when an Extension names a Command the terminal names itself", () =>
    Effect.gen(function* () {
      const result = yield* opened(keys, terminalCli(clashing, keys));
      expect(Exit.isFailure(result.exit)).toBe(true);
      expect(result.errors).toContain(
        'Extension "exit" names a Command /quit, which the terminal names itself; the terminal does not open while the Agent uses that Extension.',
      );
      expect(yield* events).toEqual(["provision:echo", "release-model:echo"]);
    }),
  );
});

describe("mitome run", () => {
  it.effect("runs one Turn through the Configuration and renders only its result to stdout", () =>
    Effect.gen(function* () {
      const result = yield* cli(["run", "hello"]);
      expect(Exit.isSuccess(result.exit)).toBe(true);
      expect(result.stdout).toBe("> echo: hello\n");
      expect(result.errors).toBe("");
      expect(yield* events).toEqual([
        "infra:acquire",
        "provision:echo",
        "program:hello",
        "release-model:echo",
        "infra:release",
      ]);
    }),
  );

  it.effect("prefers the argument over stdin and reads non-terminal stdin as one payload", () =>
    Effect.gen(function* () {
      const argument = yield* cli(["run", "from argument"], {
        stdin: Stream.die(new Error("stdin must not be read")),
      });
      expect(argument.stdout).toBe("> echo: from argument\n");

      const piped = yield* cli(["run"], {
        stdin: Stream.concat(stdin("first line\n"), stdin("second line\n")),
      });
      expect(Exit.isSuccess(piped.exit)).toBe(true);
      expect(piped.stdout).toBe("> echo: first line\nsecond line\n");

      yield* Effect.promise(() => writeFile(log, ""));
      const terminal = yield* cli(["run"], { terminal: true });
      expect(Exit.isFailure(terminal.exit)).toBe(true);
      expect(terminal.errors).toContain("Provide input as an argument or on standard input.");
      expect(yield* events).toEqual([]);
    }),
  );

  it.effect("selects explicit Models lazily and rejects bad selections before acquisition", () =>
    Effect.gen(function* () {
      const unlisted = yield* cli(["run", "--model", "scripted/private/fine-tune", "hi"]);
      expect(unlisted.stdout).toBe("> private/fine-tune: hi\n");

      for (const [args, message] of [
        [["--model", "no-separator"], '"no-separator" is not a Qualified Model id'],
        [["--provider", "missing"], 'unknown Provider "missing" (declared: scripted, stub)'],
        [["--provider", "stub"], 'sets no Model of Provider "stub"'],
        [["--provider", "stub", "--model", "scripted/echo"], "does not belong to Provider"],
        [["--grace", "0s"], 'Invalid grace "0s"'],
      ] as const) {
        yield* Effect.promise(() => writeFile(log, ""));
        const result = yield* cli(["run", ...args, "hi"]);
        expect(Exit.isFailure(result.exit)).toBe(true);
        expect(result.errors).toContain(message);
        expect(result.stdout).toBe("");
        expect(yield* events).toEqual([]);
      }
    }),
  );

  it.effect("reports Agent failures on stderr and releases everything", () =>
    Effect.gen(function* () {
      for (const [input, reported] of [
        ["fail", "The Agent failed: refused: asked to fail"],
        // A failure value with no string form.
        ["fail-bare", "The Agent failed: "],
      ] as const) {
        const result = yield* cli(["run", input]);
        expect(Exit.isFailure(result.exit)).toBe(true);
        expect(result.stdout).toBe("");
        expect(result.errors).toContain(reported);
        expect((yield* events).at(-1)).toBe("infra:release");
      }
    }),
  );

  it.effect("adds the command that signs in when the Model rejects its credential", () =>
    Effect.gen(function* () {
      const result = yield* cli(["run", "--model", "stub/echo", "unauthenticated"]);
      expect(Exit.isFailure(result.exit)).toBe(true);
      expect(result.errors).toMatch(
        /The Agent failed: InvalidKey: Verify your API key is correct\. Run: bun \S+ auth login stub/,
      );
      // The fact, without the module and method the Model's error names.
      expect(result.errors).not.toContain("Fixture.generateText");
      // A Provider with no method to sign in by gets no command.
      const keyed = yield* cli(["run", "unauthenticated"]);
      expect(keyed.errors).toContain(
        "The Agent failed: InvalidKey: Verify your API key is correct",
      );
      expect(keyed.errors).not.toContain("auth login");
      // Any failure of the Model is told by its reason.
      expect(keyed.errors).not.toContain("Fixture.generateText");
    }),
  );

  it.effect("never enters the program when parsing fails, and never reruns a failed render", () =>
    Effect.gen(function* () {
      const unparsed = yield* cli(["run", "unparseable"]);
      expect(Exit.isFailure(unparsed.exit)).toBe(true);
      expect(unparsed.stdout).toBe("");
      expect(unparsed.errors).toContain("Could not parse the input: unparseable input");
      expect(yield* events).toEqual([
        "infra:acquire",
        "provision:echo",
        "release-model:echo",
        "infra:release",
      ]);

      yield* Effect.promise(() => writeFile(log, ""));
      const unrendered = yield* cli(["run", "unrenderable"]);
      expect(Exit.isFailure(unrendered.exit)).toBe(true);
      expect(unrendered.stdout).toBe("");
      expect(unrendered.errors).toContain(
        "The Turn succeeded, but its result could not be rendered: refused: cannot render",
      );
      expect(yield* events).toEqual([
        "infra:acquire",
        "provision:echo",
        "program:unrenderable",
        "release-model:echo",
        "infra:release",
      ]);
    }),
  );
});

const remembering = terminalCli(history, keys);

describe("mitome run --continue", () => {
  // Each test starts from an empty store; its CLI calls share it.
  beforeEach(() => {
    process.env.MITOME_FIXTURE_HISTORY = crypto.randomUUID();
  });

  it.effect("says that a Configuration without a store keeps no history", () =>
    Effect.gen(function* () {
      for (const flag of ["--continue", "--continue=some-id"]) {
        const result = yield* cli(["run", flag, "hello"]);
        expect(Exit.isFailure(result.exit)).toBe(true);
        expect(result.stdout).toBe("");
        expect(result.errors).toContain(
          "This Configuration keeps no history, so there is no conversation to continue.",
        );
        expect(result.errors).toContain(
          '  import { jsonlTranscripts } from "@mitome/transcripts/jsonl";\n  provide: jsonlTranscripts(),  // in Mitome.make({ ... })',
        );
        expect(yield* events).not.toContain("program:hello");
      }
    }),
  );

  it.effect("continues the last conversation started here, or the one its id names", () =>
    Effect.gen(function* () {
      const nothing = yield* cli(["run", "--continue", "hello"], { run: remembering });
      expect(Exit.isFailure(nothing.exit)).toBe(true);
      expect(nothing.stdout).toBe("");
      expect(nothing.errors).toContain(`There is no conversation to continue in ${process.cwd()}.`);

      const first = yield* cli(["run", "one"], { run: remembering });
      expect(first.stdout).toBe("heard: one\n");
      expect(first.errors).toBe("");

      const second = yield* cli(["run", "--continue", "two"], { run: remembering });
      expect(Exit.isSuccess(second.exit)).toBe(true);
      // The Model Context held the first run's exchange; stdout still holds only the result.
      expect(second.stdout).toBe("heard: one, two\n");
      const id = /Continued conversation (\S+)\./.exec(second.errors)?.[1] ?? "";
      expect(id).not.toBe("");

      // A new conversation started here becomes the latest; the id still names the first one.
      expect((yield* cli(["run", "apart"], { run: remembering })).stdout).toBe("heard: apart\n");
      const named = yield* cli(["run", `--continue=${id}`, "three"], { run: remembering });
      expect(named.stdout).toBe("heard: one, two, three\n");
      expect(named.errors).toContain(`Continued conversation ${id}.`);
      // Writing to it made it the conversation most recently written here again.
      const bare = yield* cli(["run", "--continue", "four"], { run: remembering });
      expect(bare.stdout).toBe("heard: one, two, three, four\n");

      const missing = yield* cli(["run", "--continue=missing", "x"], { run: remembering });
      expect(Exit.isFailure(missing.exit)).toBe(true);
      expect(missing.stdout).toBe("");
      expect(missing.errors).toContain('There is no conversation "missing" to continue.');
    }),
  );
  it.effect("starts no conversation for an input the Configuration cannot parse", () =>
    Effect.gen(function* () {
      expect((yield* cli(["run", "first"], { run: remembering })).stdout).toBe("heard: first\n");
      const rejected = yield* cli(["run", "unparseable"], { run: remembering });
      expect(rejected.errors).toContain("Could not parse the input: unparseable input");
      const next = yield* cli(["run", "--continue", "next"], { run: remembering });
      expect(next.stdout).toBe("heard: first, next\n");
      expect(next.errors).toMatch(/Continued conversation \S+\./);
    }),
  );
});

describe("mitome providers and auth", () => {
  it.effect("lists Providers and their credentials without provisioning a Model", () =>
    Effect.gen(function* () {
      const providers = yield* cli(["providers"]);
      expect(Exit.isSuccess(providers.exit)).toBe(true);
      expect(providers.logs).toBe(
        [
          "scripted",
          "  scripted/echo (context window 8192)",
          "stub",
          "default: scripted/echo",
          "Catalogs are hints; any Provider-native Model id can be selected.",
        ].join("\n"),
      );

      delete process.env.FIXTURE_API_KEY;
      // Without the launcher, the command that signs in starts with Bun running this program.
      const missing = yield* cli(["auth", "status"]);
      expect(missing.logs.split("\n")).toEqual([
        // It has no method to sign in by, so no command does.
        "scripted   missing",
        expect.stringMatching(/^stub       missing  bun \S+ auth login stub$/),
      ]);
      process.env.FIXTURE_API_KEY = "secret-value";
      const present = yield* cli(["auth", "status", "scripted"]);
      delete process.env.FIXTURE_API_KEY;
      expect(present.logs).toBe("scripted   ready    apiKey  FIXTURE_API_KEY (environment)");
      expect(present.logs).not.toContain("secret-value");
      const unknown = yield* cli(["auth", "status", "missing"]);
      expect(unknown.errors).toContain('Unknown Provider "missing"; declared: scripted, stub');
      // Credentials are read with the Configuration's own services, built for each read.
      const reads = ["infra:acquire", "infra:release"];
      expect(yield* events).toEqual([...reads, ...reads, ...reads]);
    }),
  );

  it.effect("signs in and out of the only Provider with a sign-in, through the Configuration", () =>
    Effect.gen(function* () {
      const keyed = yield* cli(["auth", "login", "scripted"]);
      expect(Exit.isFailure(keyed.exit)).toBe(true);
      expect(keyed.errors).toContain("scripted has nothing to sign in to");
      // Nobody at a terminal to pick one: the Provider is named.
      const unnamed = yield* cli(["auth", "login"]);
      expect(Exit.isFailure(unnamed.exit)).toBe(true);
      expect(unnamed.errors).toContain("Name a Provider: scripted, stub");

      const login = yield* cli(["auth", "login", "stub"]);
      expect(Exit.isSuccess(login.exit)).toBe(true);
      expect(login.logs).toBe("login done");
      // Asked for one Provider, the status says where the sign-in is kept.
      expect((yield* cli(["auth", "status", "stub"])).logs).toBe(
        `stub   ready    oauth   ${signedIn}`,
      );
      const logout = yield* cli(["auth", "logout", "stub"]);
      expect(Exit.isSuccess(logout.exit)).toBe(true);
      expect(logout.logs).toBe("Signed out.");
      const oauth = yield* cli(["auth", "login", "scripted", "--method", "oauth"]);
      expect(oauth.errors).toContain("scripted has nothing to sign in to");
      // Signing in uses no service of the Configuration; reading the status does.
      expect(yield* events).toEqual([
        "auth:login",
        "infra:acquire",
        "infra:release",
        "auth:logout",
      ]);
    }),
  );

  it.effect(
    "on a terminal, signs in and out of the only Provider with a sign-in without asking",
    () =>
      Effect.gen(function* () {
        const onTerminal = { terminal: true, stdoutTerminal: true } as const;
        const login = yield* cli(["auth", "login"], onTerminal);
        expect(Exit.isSuccess(login.exit)).toBe(true);
        expect(login.displayed).toBe("");
        expect(login.logs).toBe("login done");
        const logout = yield* cli(["auth", "logout"], onTerminal);
        expect(logout.displayed).toBe("");
        expect(logout.logs).toBe("Signed out.");
        // With no list to show, the credentials are not read.
        expect(yield* events).toEqual(["auth:login", "auth:logout"]);
      }),
  );

  it.effect("on a terminal, asks for a method by label, unless --method names it", () =>
    Effect.gen(function* () {
      const onTerminal = { terminal: true, stdoutTerminal: true } as const;
      const dual = terminalCli(dualConfig, keys);
      // Only `dual` has a method, so only its methods are asked for.
      const picked = yield* cli(["auth", "login"], {
        ...onTerminal,
        keys: ["down", "enter"],
        run: dual,
      });
      expect(Exit.isSuccess(picked.exit)).toBe(true);
      expect(picked.displayed).toContain("dual");
      expect(picked.displayed).toContain("By apiKey");
      expect(picked.displayed).toContain("By oauth");
      expect(picked.displayed).not.toContain("scripted");
      const login = yield* cli(["auth", "login", "--method", "oauth"], {
        ...onTerminal,
        run: dual,
      });
      expect(Exit.isSuccess(login.exit)).toBe(true);
      expect(login.displayed).toBe("");
      const logout = yield* cli(["auth", "logout", "dual", "--method", "apiKey"], {
        ...onTerminal,
        run: dual,
      });
      expect(Exit.isSuccess(logout.exit)).toBe(true);
      expect(logout.displayed).toBe("");
      expect(yield* events).toEqual(["dual:login:oauth", "dual:login:oauth", "dual:logout:apiKey"]);
      // No Provider of the fixture Configuration has an API key to sign in with.
      const none = yield* cli(["auth", "login", "--method", "apiKey"], onTerminal);
      expect(Exit.isFailure(none.exit)).toBe(true);
      expect(none.errors).toContain("No Provider has the apiKey method.");
    }),
  );

  it.effect("on a terminal, labels as ready only the method the credential is ready by", () =>
    Effect.gen(function* () {
      const onTerminal = { terminal: true, stdoutTerminal: true, keys: ["enter"] } as const;
      const dual = terminalCli(dualConfig, keys);
      for (const [ready, other] of [
        ["apiKey", "oauth"],
        ["oauth", "apiKey"],
      ] as const) {
        process.env.MITOME_FIXTURE_DUAL = ready;
        const logout = yield* cli(["auth", "logout", "dual"], { ...onTerminal, run: dual }).pipe(
          Effect.ensuring(Effect.sync(() => delete process.env.MITOME_FIXTURE_DUAL)),
        );
        expect(logout.displayed).toContain(`By ${ready} (ready)`);
        expect(logout.displayed).toContain(`By ${other}`);
        expect(logout.displayed).not.toContain(`By ${other} (ready)`);
      }
    }),
  );

  it.effect(
    "reports a sign-in that fails as its Provider's failure, never with exit status 0",
    () =>
      Effect.gen(function* () {
        for (const mode of ["plain", "zero"]) {
          process.env.MITOME_FIXTURE_AUTH = mode;
          const result = yield* cli(["auth", "login", "stub"]).pipe(
            Effect.ensuring(Effect.sync(() => delete process.env.MITOME_FIXTURE_AUTH)),
          );
          expect(Exit.isFailure(result.exit)).toBe(true);
          expect(result.errors).toContain("fixture rejection");
          const status = Exit.isFailure(result.exit) ? Cause.squash(result.exit.cause) : undefined;
          expect(Runtime.getErrorExitCode(status)).toBe(1);
        }
      }),
  );

  it.effect("gives a sign-in one line of standard input per read, asking on stderr", () =>
    Effect.gen(function* () {
      process.env.MITOME_FIXTURE_AUTH = "read";
      // A CRLF split between two chunks ends one line.
      const result = yield* cli(["auth", "login", "stub"], {
        stdin: Stream.concat(stdin("first\r"), stdin("\nsecond")),
      }).pipe(Effect.ensuring(Effect.sync(() => delete process.env.MITOME_FIXTURE_AUTH)));
      expect(result.errors).toContain('["first","second",null,null]');
      expect(result.errors).toContain(["1?", "2?", "3?", "4?"].join("\n"));
      expect(result.stdout).toBe("");
    }),
  );

  it.effect("fails a sign-in whose standard input cannot be read, with exit status 1", () =>
    Effect.gen(function* () {
      process.env.MITOME_FIXTURE_AUTH = "read";
      const result = yield* cli(["auth", "login", "stub"], {
        stdin: Stream.fail(
          PlatformError.systemError({
            _tag: "Unknown",
            module: "Stdio",
            method: "stdin",
            cause: new Error("unreadable"),
          }),
        ),
      }).pipe(Effect.ensuring(Effect.sync(() => delete process.env.MITOME_FIXTURE_AUTH)));
      expect(result.errors).toContain("Could not read standard input: ");
      const status = Exit.isFailure(result.exit) ? Cause.squash(result.exit.cause) : undefined;
      expect(Runtime.getErrorExitCode(status)).toBe(1);
    }),
  );

  it.live("interrupts the sign-in when mitome auth login is interrupted", () =>
    Effect.gen(function* () {
      process.env.MITOME_FIXTURE_AUTH = "hold";
      const login = yield* Effect.forkChild(
        cli(["auth", "login", "stub"]).pipe(
          Effect.ensuring(Effect.sync(() => delete process.env.MITOME_FIXTURE_AUTH)),
        ),
      );
      while ((yield* events).length === 0) yield* Effect.sleep("10 millis");
      yield* Fiber.interrupt(login);
      expect(yield* events).toEqual(["auth:login", "auth:interrupted"]);
    }),
  );

  // The fake `ant` is a POSIX shell script; Windows cannot run it, so this test is skipped there.
  it.effect.skipIf(process.platform === "win32")(
    "reports an API key beside a sign-in and signs in and out through Anthropic's ant for the Provider's profile",
    () =>
      Effect.gen(function* () {
        const bin = join(directory, "bin");
        const empty = join(directory, "empty-bin");
        const anthropicHome = join(directory, "anthropic-home");
        yield* Effect.promise(async () => {
          await mkdir(bin, { recursive: true });
          await mkdir(empty, { recursive: true });
          await mkdir(anthropicHome, { recursive: true });
          // Records its arguments and exits with FAKE_ANT_EXIT, using only shell builtins.
          await writeFile(
            join(bin, "ant"),
            '#!/bin/sh\necho "ant:$*" >> "$MITOME_FIXTURE_LOG"\nexit "${FAKE_ANT_EXIT:-0}"\n',
            { mode: 0o755 },
          );
        });
        const variables = [
          "PATH",
          "HOME",
          "ANTHROPIC_CONFIG_DIR",
          "ANTHROPIC_API_KEY",
          "FAKE_ANT_EXIT",
        ] as const;
        const saved = variables.map((name) => process.env[name]);
        const restore = Effect.sync(() =>
          variables.forEach((name, index) => {
            const value = saved[index];
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
          }),
        );
        const mitome = terminalCli(anthropicConfig, keys);
        const work = terminalCli(anthropicWork, keys);
        const auth = (operation: string, run = mitome) =>
          cli(["auth", operation, "anthropic", "--method", "oauth"], { run });
        const [missing, unready, present, login, logout, other, failed, absent] = yield* Effect.gen(
          function* () {
            // Nothing here may reach the person's own `ant` or Anthropic profiles.
            process.env.PATH = bin;
            process.env.HOME = anthropicHome;
            process.env.ANTHROPIC_CONFIG_DIR = anthropicHome;
            delete process.env.ANTHROPIC_API_KEY;
            const missing = yield* cli(["auth", "status"], { run: mitome });
            const unready = yield* cli(["run", "--model", "anthropic/claude-sonnet-5", "hi"], {
              run: mitome,
            });
            process.env.ANTHROPIC_API_KEY = "secret-value";
            const present = yield* cli(["auth", "status"], { run: mitome });
            const login = yield* auth("login");
            const logout = yield* auth("logout");
            const other = [yield* auth("login", work), yield* auth("logout", work)];
            process.env.FAKE_ANT_EXIT = "3";
            const failed = yield* auth("login");
            process.env.PATH = empty;
            const absent = yield* auth("login");
            return [missing, unready, present, login, logout, other, failed, absent] as const;
          },
        ).pipe(Effect.ensuring(restore));
        expect(missing.logs).toMatch(/^anthropic   missing  bun \S+ auth login anthropic$/);
        // Starting without a credential says what is missing, then the command that signs in.
        expect(unready.errors).toMatch(
          /Anthropic profile "mitome" is not signed in\. Run: bun \S+ auth login anthropic/,
        );
        expect(present.logs).toBe("anthropic   ready    apiKey  ANTHROPIC_API_KEY (environment)");
        expect(Exit.isSuccess(login.exit)).toBe(true);
        expect(Exit.isSuccess(logout.exit)).toBe(true);
        for (const result of other) expect(Exit.isSuccess(result.exit)).toBe(true);
        expect(Exit.isFailure(failed.exit)).toBe(true);
        expect(failed.errors).toContain("ant auth login --profile=mitome exited with status 3.");
        expect(Exit.isFailure(absent.exit)).toBe(true);
        expect(absent.errors).toContain("`ant` is not on PATH");
        // A Configuration reading another profile signs in and out of that profile, never `mitome`.
        expect(yield* events).toEqual([
          "ant:auth login --profile=mitome",
          "ant:auth logout --profile=mitome",
          "ant:auth login --profile=work",
          "ant:auth logout --profile=work",
          "ant:auth login --profile=mitome",
        ]);
      }),
  );

  // The fake `codex` is a POSIX shell script; Windows cannot run it, so this test is skipped there.
  it.effect.skipIf(process.platform === "win32")(
    "asks for the Provider, then its method, and signs in to Codex by a device code in Mitome's Codex home",
    () =>
      Effect.gen(function* () {
        const bin = join(directory, "codex-bin");
        const anthropicHome = join(directory, "codex-test-anthropic");
        const home = join(process.env.MITOME_HOME ?? "", "codex");
        yield* Effect.promise(async () => {
          await mkdir(bin, { recursive: true });
          await mkdir(anthropicHome, { recursive: true });
          // Records its home and arguments; signing in writes a sign-in as `codex login` does.
          const signedIn = JSON.stringify({
            tokens: { access_token: "a", refresh_token: "r", account_id: "acc" },
          });
          await writeFile(
            join(bin, "codex"),
            `#!/bin/sh\necho "codex:$CODEX_HOME|$*" >> "$MITOME_FIXTURE_LOG"\n[ "$1" = login ] && printf '%s' '${signedIn}' > "$CODEX_HOME/auth.json"\nexit 0\n`,
            { mode: 0o755 },
          );
        });
        const variables = [
          "PATH",
          "HOME",
          "ANTHROPIC_CONFIG_DIR",
          "ANTHROPIC_API_KEY",
          "OPENAI_API_KEY",
        ] as const;
        const saved = variables.map((name) => process.env[name]);
        const restore = Effect.sync(() =>
          variables.forEach((name, index) => {
            const value = saved[index];
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
          }),
        );
        const run = terminalCli(providersConfig, keys);
        const onTerminal = { terminal: true, stdoutTerminal: true, run } as const;
        const results = yield* Effect.gen(function* () {
          // Nothing here may reach the person's own `codex`, `ant` or keys.
          process.env.PATH = bin;
          process.env.HOME = anthropicHome;
          process.env.ANTHROPIC_CONFIG_DIR = anthropicHome;
          process.env.ANTHROPIC_API_KEY = "secret-value";
          delete process.env.OPENAI_API_KEY;
          return {
            // The second Provider, then its second method.
            menus: yield* cli(["auth", "login"], {
              ...onTerminal,
              keys: ["down", "enter", "down", "enter"],
            }),
            status: yield* cli(["auth", "status", "openai-codex"], { run }),
            // Signing out of what the device code got is `oauth`'s, so nothing is asked.
            logout: yield* cli(["auth", "logout", "openai-codex"], onTerminal),
            logoutMenu: yield* cli(["auth", "logout"], { ...onTerminal, keys: ["down", "enter"] }),
            named: yield* cli(["auth", "login", "openai-codex"], {
              ...onTerminal,
              keys: ["enter"],
            }),
            onlyKey: yield* cli(["auth", "login", "openai"], { ...onTerminal, keys: ["enter"] }),
            onlyDevice: yield* cli(["auth", "login", "--method", "device"], onTerminal),
            flag: yield* cli(["auth", "login", "openai-codex", "--method", "device"], { run }),
            unnamed: yield* cli(["auth", "login", "--method", "device"], { run }),
            open: yield* cli(["auth", "login", "openai-codex"], { run }),
          };
        }).pipe(Effect.ensuring(restore));

        expect(Exit.isSuccess(results.menus.exit)).toBe(true);
        for (const shown of [
          "Sign in to",
          "openai",
          "openai-codex",
          "anthropic (ready)",
          "ChatGPT, in the browser",
          "ChatGPT, with a device code",
        ]) {
          expect(results.menus.displayed).toContain(shown);
        }
        expect(results.status.logs).toBe(
          `openai-codex   ready    oauth   ${join(home, "auth.json")}`,
        );
        expect(Exit.isSuccess(results.logout.exit)).toBe(true);
        expect(results.logout.displayed).toBe("");
        expect(results.logoutMenu.displayed).toContain("Sign out of");
        expect(results.logoutMenu.displayed).not.toContain("device");
        // Named, the Provider is not asked for; its methods are.
        expect(results.named.displayed).not.toContain("Sign in to");
        expect(results.named.displayed).toContain("ChatGPT, with a device code");
        expect(results.named.logs).toContain("device method");
        // One method: straight to its question.
        expect(results.onlyKey.displayed).toContain("OPENAI_API_KEY");
        expect(results.onlyKey.displayed).not.toContain("API key");
        // Only Codex has the device method, and --method names it.
        expect(Exit.isSuccess(results.onlyDevice.exit)).toBe(true);
        expect(results.onlyDevice.displayed).toBe("");
        expect(Exit.isSuccess(results.flag.exit)).toBe(true);
        expect(results.unnamed.errors).toContain(
          "Name a Provider: openai, openai-codex, anthropic",
        );
        expect(results.open.errors).toContain(
          "openai-codex: add --method oauth or --method device",
        );
        const login = (args: string) =>
          `codex:${home}|login ${args}-c cli_auth_credentials_store="file"`;
        const logout = `codex:${home}|logout -c cli_auth_credentials_store="file"`;
        expect(yield* events).toEqual([
          login("--device-auth "),
          logout,
          logout,
          login(""),
          login("--device-auth "),
          login("--device-auth "),
        ]);
      }),
  );
});
