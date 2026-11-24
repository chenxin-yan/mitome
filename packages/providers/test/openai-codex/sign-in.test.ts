import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { Effect } from "effect";
import { Interaction } from "@mitome/core";
import { AbsolutePath } from "@mitome/core/internal";
import { loadCredential as loadCredentialEffect } from "../../src/openai-codex/credential-store.js";
import { codex } from "../../src/openai-codex/index.js";
import { platformLayer } from "../../src/shared/platform.js";
import { credential, writeAuthFile } from "./auth-file.js";

const temporaryDirectories: Array<string> = [];
const directory = async () => {
  const value = await mkdtemp(join(tmpdir(), "mitome-codex-"));
  temporaryDirectories.push(value);
  return value;
};
afterAll(async () => {
  await Promise.all(temporaryDirectories.map((path) => rm(path, { recursive: true, force: true })));
});

const loadCredential = (home: string) =>
  Effect.runPromise(
    loadCredentialEffect(AbsolutePath.make(join(home, "auth.json"))).pipe(
      Effect.provide(platformLayer),
    ),
  );

const person = Effect.provideService(Interaction, {
  show: () => Effect.void,
  ask: () => Effect.undefined,
});

// The fake `codex` is a POSIX shell script; Windows cannot run it.
describe.skipIf(process.platform === "win32")("Codex sign-in", () => {
  /** Runs the Provider's sign-in or sign-out with a fake `codex` as the only program on PATH. */
  const withFakeCodex = async (
    script: string,
    run: (home: string) => Effect.Effect<void, Error>,
  ) => {
    const bin = await directory();
    const home = join(await directory(), "codex");
    const log = join(bin, "calls.log");
    await writeFile(
      join(bin, "codex"),
      `#!/bin/sh\necho "$CODEX_HOME|$*" >> "${log}"\n${script}\n`,
      { mode: 0o755 },
    );
    const path = process.env.PATH;
    process.env.PATH = bin;
    try {
      const outcome = await Effect.runPromise(
        run(home).pipe(Effect.match({ onSuccess: () => undefined, onFailure: (error) => error })),
      );
      const calls = await readFile(log, "utf8").then(
        (text) => text.split("\n").filter(Boolean),
        (): Array<string> => [],
      );
      return { outcome, calls, home };
    } finally {
      process.env.PATH = path;
    }
  };

  test("runs codex login into the Codex home, keeping the sign-in in its auth.json", async () => {
    const shown: Array<string> = [];
    const result = await withFakeCodex(
      // As `codex login` does: it writes auth.json in CODEX_HOME and leaves its two lock files.
      `printf '%s' '${JSON.stringify({ tokens: { access_token: "a", refresh_token: "r", account_id: "acc" } })}' > "$CODEX_HOME/auth.json"; : > "$CODEX_HOME/auth.json.lock"; : > "$CODEX_HOME/auth.lock"`,
      (home) =>
        codex({ oauth: { home } }).methods[0]!.signIn.pipe(
          Effect.provideService(Interaction, {
            show: (line) => Effect.sync(() => void shown.push(line)),
            ask: () => Effect.undefined,
          }),
        ),
    );
    expect(result.outcome).toBeUndefined();
    // Codex's own hint without a browser would sign in to another home; one line says what to do.
    expect(shown).toEqual([expect.stringContaining("device method")]);
    expect(result.calls).toEqual([`${result.home}|login -c cli_auth_credentials_store="file"`]);
    expect((await stat(result.home)).isDirectory()).toBe(true);
    expect(await Effect.runPromise(codex({ oauth: { home: result.home } }).credential)).toEqual({
      ready: true,
      method: "oauth",
      where: join(result.home, "auth.json"),
    });
  });

  test("signs out with codex logout in the same home", async () => {
    const result = await withFakeCodex(
      "",
      (home) => codex({ oauth: { home } }).methods[0]!.signOut!,
    );
    expect(result.calls).toEqual([`${result.home}|logout -c cli_auth_credentials_store="file"`]);
  });

  test("signs in by a device code with codex login --device-auth in the same home, which oauth signs out of", async () => {
    const methods = (home: string) => codex({ oauth: { home } }).methods;
    const result = await withFakeCodex("", (home) =>
      person(methods(home).find(({ name }) => name === "device")!.signIn),
    );
    expect(result.outcome).toBeUndefined();
    expect(result.calls).toEqual([
      `${result.home}|login --device-auth -c cli_auth_credentials_store="file"`,
    ]);
    expect(
      methods(result.home).map(({ name, label, signOut }) => [name, label, signOut !== undefined]),
    ).toEqual([
      ["oauth", "ChatGPT, in the browser", true],
      ["device", "ChatGPT, with a device code", false],
    ]);
  });

  test("fails with codex's exit status, and says what to install when it is missing", async () => {
    const failed = await withFakeCodex("exit 4", (home) =>
      person(codex({ oauth: { home } }).methods[0]!.signIn),
    );
    expect(failed.outcome).toMatchObject({
      message: 'codex login -c cli_auth_credentials_store="file" exited with status 4.',
    });
    const empty = await directory();
    const path = process.env.PATH;
    process.env.PATH = empty;
    try {
      const missing = await Effect.runPromise(
        Effect.flip(
          person(codex({ oauth: { home: join(await directory(), "codex") } }).methods[0]!.signIn),
        ),
      );
      expect(missing.message).toContain("npm install -g @openai/codex");
    } finally {
      process.env.PATH = path;
    }
  });
});

describe("Codex auth.json", () => {
  test("names the recovery for an absent or malformed Credential", async () => {
    const message = "Not signed in to ChatGPT.";
    await expect(loadCredential(await directory())).rejects.toThrow(message);
    for (const malformed of [
      { tokens: { access_token: "", refresh_token: "r", account_id: "a" } },
      { tokens: { access_token: "a", refresh_token: "", account_id: "a" } },
      { auth_mode: "apikey", OPENAI_API_KEY: "sk-test" },
    ]) {
      const home = await directory();
      await writeFile(join(home, "auth.json"), JSON.stringify(malformed));
      await expect(loadCredential(home)).rejects.toThrow(message);
    }
  });

  test("reads Codex's own file, with an expiry from the access token", async () => {
    const home = await directory();
    const stored = credential("access", "refresh", 1_000_000);
    await writeAuthFile(join(home, "auth.json"), stored);
    await chmod(join(home, "auth.json"), 0o600);
    expect(await loadCredential(home)).toEqual({
      type: "oauth",
      access: stored.access,
      refresh: "refresh",
      expires: 1_000_000,
      accountId: "synthetic-account",
    });
  });
});
