import { Effect, FileSystem, Predicate } from "effect";
import { Interaction, SignInError } from "@mitome/core";
import type { Provider } from "@mitome/core";
import type { AbsolutePath } from "@mitome/core/internal";
import { runSignInCommand } from "../shared/command.js";
import { platformLayer } from "../shared/platform.js";
import { loadCredential } from "./credential-store.js";

const missing = "`codex` is not on PATH; install it with `npm install -g @openai/codex`.";

/**
 * Runs OpenAI's `codex` with `args` in the Codex home `located` finds, keeping its sign-in in
 * `<home>/auth.json` rather than in a system keyring, where Mitome could not read it.
 */
const runCodex = (args: ReadonlyArray<string>, located: Effect.Effect<AbsolutePath, Error>) =>
  Effect.gen(function* () {
    const home = yield* located;
    // `codex` refuses a home that does not exist.
    yield* (yield* FileSystem.FileSystem).makeDirectory(home, { recursive: true, mode: 0o700 });
    return yield* runSignInCommand("codex", [...args, "-c", 'cli_auth_credentials_store="file"'], {
      env: { CODEX_HOME: home },
      missing,
    });
  }).pipe(
    Effect.mapError((error) =>
      error instanceof SignInError
        ? error
        : new SignInError({ message: error.message, cause: error }),
    ),
    Effect.provide(platformLayer),
  );

/** Signing in with ChatGPT through OpenAI's own `codex login`, into the Codex home `home` finds. */
export const chatGptSignIn = (home: Effect.Effect<AbsolutePath, Error>): Provider.SignInMethod => ({
  name: "oauth",
  label: "ChatGPT, in the browser",
  signIn: Effect.andThen(
    // Without a browser, `codex` suggests its own device sign-in, which would keep the sign-in in
    // the person's Codex home instead of this one.
    Effect.flatMap(Interaction, ({ show }) =>
      show("On a machine without a browser, sign in by the device method instead."),
    ),
    runCodex(["login"], home),
  ),
  signOut: runCodex(["logout"], home),
});

/**
 * Signing in with ChatGPT by a device code, through `codex login --device-auth`, into the same
 * home; `oauth` signs it out.
 */
export const deviceSignIn = (home: Effect.Effect<AbsolutePath, Error>): Provider.SignInMethod => ({
  name: "device",
  label: "ChatGPT, with a device code",
  signIn: runCodex(["login", "--device-auth"], home),
});

/** Whether `file` holds a Codex sign-in; an expired one is refreshed when it is used. */
export const status = (file: AbsolutePath): Effect.Effect<Provider.CredentialStatus> =>
  loadCredential(file).pipe(
    Effect.match({
      onSuccess: (): Provider.CredentialStatus => ({ ready: true, method: "oauth", where: file }),
      onFailure: (error): Provider.CredentialStatus =>
        Predicate.isTagged(error, "CredentialUnavailableError")
          ? { ready: false }
          : { ready: false, problem: error.message },
    }),
    Effect.provide(platformLayer),
  );
