import { describe, expect, it } from "@effect/vitest";
import { Config, ConfigProvider, Effect, Layer, Redacted } from "effect";
import * as Context from "effect/Context";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Interaction, InteractionError } from "@mitome/core";
import {
  MissingCredentialError,
  apiKeyClientLayer,
  apiKeyStatus,
  apiKeyMethods,
  readApiKey,
} from "../../src/shared/api-key-client.js";

class TestClient extends Context.Service<TestClient, {}>()("test/TestClient") {}

const key = "MITOME_LATE_API_KEY_TEST";

describe("API-key client", () => {
  it.live("reads an environment key set after Provider construction", () =>
    Effect.promise(async () => {
      const previous = process.env[key];
      delete process.env[key];
      try {
        // Populate Effect's process-wide default provider before the key exists.
        await Effect.runPromise(Effect.result(Config.String(key)));
        let observed: string | undefined;
        const layer = apiKeyClientLayer({ env: key }, "https://test.invalid", ({ apiKey }) => {
          observed = apiKey === undefined ? undefined : Redacted.value(apiKey);
          return Layer.succeed(TestClient, {});
        });

        process.env[key] = "late-key";
        await Effect.runPromise(Effect.scoped(Layer.build(layer)));
        expect(observed).toBe("late-key");
      } finally {
        if (previous === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = previous;
        }
      }
    }),
  );

  it.effect("reports only absent input as a missing key", () =>
    Effect.gen(function* () {
      const layer = apiKeyClientLayer({ env: key }, "https://test.invalid", () =>
        Layer.succeed(TestClient, {}),
      );
      const build = (provider: ConfigProvider.ConfigProvider) =>
        Effect.flip(
          Effect.scoped(Layer.build(layer)).pipe(
            Effect.provideService(ConfigProvider.ConfigProvider, provider),
          ),
        );
      const empty = yield* build(ConfigProvider.fromEnv({ env: { [key]: "" } }));
      expect(empty).toBeInstanceOf(MissingCredentialError);
      const unreadable = yield* build(
        ConfigProvider.make(() =>
          Effect.fail(new ConfigProvider.SourceError({ message: "vault unreachable" })),
        ),
      );
      expect(unreadable).toBeInstanceOf(Config.ConfigError);
      expect(unreadable.message).toContain("vault unreachable");
    }),
  );
});

describe("stored API keys", () => {
  it.live(
    "are asked for without showing them, stored privately, read after the environment, and removed",
    () =>
      Effect.gen(function* () {
        const home = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "mitome-secrets-")));
        const name = "MITOME_STORED_TEST_KEY";
        const saved = { home: process.env.MITOME_HOME, key: process.env[name] };
        process.env.MITOME_HOME = home;
        delete process.env[name];
        const asked: Array<string> = [];
        const person = Effect.provideService(Interaction, {
          show: () => Effect.void,
          ask: (question, options) =>
            Effect.sync(() => (asked.push(`${question} hidden:${options?.hidden}`), "stored-key")),
        });
        yield* Effect.gen(function* () {
          expect((yield* apiKeyStatus({ env: name })).ready).toBe(false);
          yield* person(apiKeyMethods({ env: name })[0]!.signIn);
          expect(asked).toEqual([`${name}: hidden:true`]);
          const file = join(home, "secrets", name);
          const modes = yield* Effect.promise(async () => [
            (await stat(join(home, "secrets"))).mode & 0o777,
            (await stat(file)).mode & 0o777,
          ]);
          expect(modes).toEqual([0o700, 0o600]);
          expect(yield* apiKeyStatus({ env: name })).toEqual({
            ready: true,
            method: "apiKey",
            source: `${name} (stored)`,
            where: file,
          });
          expect(Redacted.value(yield* readApiKey({ env: name }))).toBe("stored-key");
          // A key set in the environment still wins.
          process.env[name] = "from-environment";
          expect(yield* apiKeyStatus({ env: name })).toMatchObject({
            source: `${name} (environment)`,
          });
          expect(Redacted.value(yield* readApiKey({ env: name }))).toBe("from-environment");
          delete process.env[name];
          yield* apiKeyMethods({ env: name })[0]!.signOut!;
          expect((yield* apiKeyStatus({ env: name })).ready).toBe(false);
          // The Host's failure to ask reaches it unchanged.
          const unasked = new InteractionError({ message: "no input" });
          const failed = yield* Effect.flip(
            apiKeyMethods({ env: name })[0]!.signIn.pipe(
              Effect.provideService(Interaction, {
                show: () => Effect.void,
                ask: () => Effect.fail(unasked),
              }),
            ),
          );
          expect(failed).toBe(unasked);
        }).pipe(
          Effect.ensuring(
            Effect.promise(async () => {
              if (saved.home === undefined) {
                delete process.env.MITOME_HOME;
              } else {
                process.env.MITOME_HOME = saved.home;
              }
              if (saved.key !== undefined) {
                process.env[name] = saved.key;
              }
              await rm(home, { recursive: true, force: true });
            }),
          ),
        );
      }),
  );
});
