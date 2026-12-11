// A local sign-in: it records what it does instead of contacting anyone, and keeps a marker file
// at MITOME_FIXTURE_SIGN_IN while signed in. MITOME_FIXTURE_AUTH changes it: `hold` waits until it
// is interrupted, recording `auth:interrupted`; `read` reads four lines and fails with them;
// `plain` fails, and `zero` fails carrying an exit status of 0.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Effect, Runtime } from "effect";
import { Interaction, SignInError } from "@mitome/core";
import type { Provider } from "@mitome/core";
import { record } from "./record.ts";

const marker = () => process.env.MITOME_FIXTURE_SIGN_IN ?? "";

export const stubCredential: Effect.Effect<Provider.CredentialStatus> = Effect.sync(() =>
  existsSync(marker()) ? { ready: true, method: "oauth", where: marker() } : { ready: false },
);

export const stubSignIn: Provider.SignInMethod = {
  name: "oauth",
  label: "Stub sign-in",
  signIn: Effect.gen(function* () {
    const { show, ask } = yield* Interaction;
    const mode = process.env.MITOME_FIXTURE_AUTH;
    if (mode === "plain") {
      return yield* new SignInError({ message: "fixture rejection" });
    }
    if (mode === "zero") {
      return yield* new SignInError({ message: "fixture rejection", [Runtime.errorExitCode]: 0 });
    }
    if (mode === "read") {
      const lines = yield* Effect.all([
        ask("1?"),
        ask("2?", { hidden: true }),
        ask("3?"),
        ask("4?"),
      ]);
      return yield* new SignInError({ message: JSON.stringify(lines) });
    }
    record("auth:login");
    if (mode === "hold") {
      return yield* Effect.onInterrupt(Effect.never, () =>
        Effect.sync(() => record("auth:interrupted")),
      );
    }
    mkdirSync(dirname(marker()), { recursive: true });
    writeFileSync(marker(), "");
    yield* show("login done");
  }),
  signOut: Effect.sync(() => {
    record("auth:logout");
    rmSync(marker(), { force: true });
  }),
};
