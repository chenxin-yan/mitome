import { afterAll, describe, expect } from "vite-plus/test";
import { it } from "@effect/vitest";
import { Effect, Exit, Fiber, Layer, Predicate } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  CredentialStore,
  fsCredentialStoreLayer,
  loadCredential,
} from "../../src/openai-codex/credential-store.js";
import type { OAuthCredential } from "../../src/openai-codex/types.js";
import { platformLayer } from "../../src/shared/platform.js";
import { AbsolutePath } from "@mitome/core/internal";

const directories: Array<string> = [];
const tokenUrl = "https://auth.test/token";
const jwt = (accountId: string) =>
  `header.${Buffer.from(JSON.stringify({ chatgpt_account_id: accountId })).toString("base64url")}.signature`;

// `it.effect` runs on the TestClock, which starts at 0, so `expires` is measured from there. The
// access token's `exp` claim carries it, as Codex's own tokens do.
const credential = (name: string, expires = 3_600_000): OAuthCredential => ({
  type: "oauth",
  access: `${name}.${Buffer.from(JSON.stringify({ exp: expires / 1000 })).toString("base64url")}.signature`,
  refresh: `${name}-refresh`,
  expires,
  accountId: "synthetic-account",
});

/** `auth.json` as `codex login` writes it, holding `stored`. */
const authFile = (stored: OAuthCredential) =>
  JSON.stringify({
    auth_mode: "chatgpt",
    OPENAI_API_KEY: null,
    tokens: {
      id_token: "synthetic-id",
      access_token: stored.access,
      refresh_token: stored.refresh,
      account_id: stored.accountId,
    },
    last_refresh: "2026-12-01T00:00:00.000Z",
  });

const directory = (stored: OAuthCredential) =>
  Effect.promise(async () => {
    const stateDirectory = await mkdtemp(join(tmpdir(), "mitome-codex-store-"));
    directories.push(stateDirectory);
    await writeFile(join(stateDirectory, "auth.json"), authFile(stored), { mode: 0o600 });
    return stateDirectory;
  });

/**
 * A token endpoint that records every refresh token it is asked to exchange; `during` runs while
 * it answers, as another process could.
 */
const tokenEndpoint = (during: () => Promise<void> = async () => {}) => {
  const exchanged: Array<string> = [];
  const client = HttpClient.make((request) =>
    Effect.promise(async () => {
      await during();
      const body = Predicate.isTagged(request.body, "Uint8Array")
        ? request.body.body
        : new Uint8Array();
      exchanged.push(
        new URLSearchParams(new TextDecoder().decode(body)).get("refresh_token") ?? "",
      );
      return HttpClientResponse.fromWeb(
        request,
        Response.json({
          access_token: jwt("rotated-account"),
          refresh_token: `rotated-refresh-${exchanged.length}`,
          expires_in: 3600,
        }),
      );
    }),
  );
  return { exchanged, layer: Layer.succeed(HttpClient.HttpClient, client) };
};

/** One caller asking the filesystem adapter for a usable Credential. */
const usableCredential = (
  stateDirectory: string,
  endpoint: ReturnType<typeof tokenEndpoint>,
  rejected?: OAuthCredential,
) =>
  Effect.flatMap(CredentialStore, (store) => store.credential(rejected)).pipe(
    Effect.provide(
      fsCredentialStoreLayer(AbsolutePath.make(join(stateDirectory, "auth.json")), tokenUrl).pipe(
        Layer.provide([endpoint.layer, platformLayer]),
      ),
    ),
  );

afterAll(async () => {
  await Promise.all(directories.map((path) => rm(path, { recursive: true, force: true })));
});

describe("Codex Credential freshness", () => {
  it.effect("reuses a stored Credential that is not expiring without exchanging", () =>
    Effect.gen(function* () {
      const endpoint = tokenEndpoint();
      const stored = credential("fresh-access");
      const stateDirectory = yield* directory(stored);

      const result = yield* usableCredential(stateDirectory, endpoint);

      expect(result.access).toBe(stored.access);
      expect(endpoint.exchanged).toEqual([]);
    }),
  );

  it.effect("exchanges an expiring Credential and stores the rotated one", () =>
    Effect.gen(function* () {
      const endpoint = tokenEndpoint();
      const stateDirectory = yield* directory(credential("expiring-access", 1));

      const result = yield* usableCredential(stateDirectory, endpoint);

      expect(endpoint.exchanged).toEqual(["expiring-access-refresh"]);
      expect(result).toMatchObject({
        access: jwt("rotated-account"),
        refresh: "rotated-refresh-1",
      });
      expect(
        yield* loadCredential(AbsolutePath.make(join(stateDirectory, "auth.json"))).pipe(
          Effect.provide(platformLayer),
        ),
      ).toMatchObject({
        access: result.access,
        refresh: result.refresh,
        // A refresh never changes the account `codex login` stored.
        accountId: "synthetic-account",
      });
      // Codex's own fields stay, its tokens rotated in place.
      const file = JSON.parse(
        yield* Effect.promise(() => readFile(join(stateDirectory, "auth.json"), "utf8")),
      );
      expect(file).toMatchObject({
        auth_mode: "chatgpt",
        OPENAI_API_KEY: null,
        tokens: { id_token: "synthetic-id", refresh_token: "rotated-refresh-1" },
      });
      expect(file.last_refresh).not.toBe("2026-12-01T00:00:00.000Z");
    }),
  );

  it.effect("reuses an already-rotated Credential after a stale 401 without locking", () =>
    Effect.gen(function* () {
      const endpoint = tokenEndpoint();
      const rejected = credential("rejected-access");
      const stateDirectory = yield* directory(rejected);

      const first = yield* usableCredential(stateDirectory, endpoint, rejected);
      // Another process holds the lock: a second caller that took it would wait.
      yield* Effect.promise(() => writeFile(join(stateDirectory, "auth.json.mitome-lock"), ""));
      const second = yield* usableCredential(stateDirectory, endpoint, rejected);

      expect(endpoint.exchanged).toEqual(["rejected-access-refresh"]);
      expect(second).toMatchObject({ access: first.access, refresh: first.refresh });
      expect(first.refresh).toBe("rotated-refresh-1");
    }),
  );

  it.effect("refreshes after a 401 when the stored Credential differs but is expiring", () =>
    Effect.gen(function* () {
      const endpoint = tokenEndpoint();
      const stateDirectory = yield* directory(credential("other-access", 1));

      const result = yield* usableCredential(
        stateDirectory,
        endpoint,
        credential("rejected-access"),
      );

      expect(endpoint.exchanged).toEqual(["other-access-refresh"]);
      expect(result.refresh).toBe("rotated-refresh-1");
    }),
  );

  it.live("persists a rotated Credential when the caller that refreshed it is interrupted", () =>
    Effect.gen(function* () {
      const stateDirectory = yield* directory(credential("expired-access", 1));
      let answered = () => {};
      const exchanged = new Promise<void>((resolve) => {
        answered = resolve;
      });
      const body = JSON.stringify({
        access_token: jwt("rotated-account"),
        refresh_token: "rotated-refresh",
        expires_in: 3600,
      });
      const client = HttpClient.make((request) =>
        Effect.sync(() => {
          answered();
          // The endpoint has rotated the grant; its body arrives after the caller is interrupted.
          return HttpClientResponse.fromWeb(
            request,
            new Response(
              new ReadableStream({
                start: (controller) =>
                  void setTimeout(() => {
                    controller.enqueue(new TextEncoder().encode(body));
                    controller.close();
                  }, 100),
              }),
              { headers: { "content-type": "application/json" } },
            ),
          );
        }),
      );
      const endpoint = { exchanged: [], layer: Layer.succeed(HttpClient.HttpClient, client) };

      const only = yield* Effect.forkChild(usableCredential(stateDirectory, endpoint));
      yield* Effect.promise(() => exchanged);
      yield* Fiber.interrupt(only);

      expect(Exit.hasInterrupts(yield* Fiber.await(only))).toBe(true);
      expect(
        yield* loadCredential(AbsolutePath.make(join(stateDirectory, "auth.json"))).pipe(
          Effect.provide(platformLayer),
        ),
      ).toMatchObject({ refresh: "rotated-refresh" });
      const locked = yield* Effect.promise(() =>
        stat(join(stateDirectory, "auth.json.mitome-lock")).then(
          () => true,
          () => false,
        ),
      );
      expect(locked).toBe(false);
    }),
  );

  it.effect("applies Codex's own refresh answer over the stored sign-in, keeping its account", () =>
    Effect.gen(function* () {
      const stateDirectory = yield* directory(credential("expiring-access", 1));
      // The answer of Codex's own refresh test (codex-rs/login/tests/suite/auth_refresh.rs at
      // rust-v0.173.0): no lifetime, no ID token, and an access token that is not a JWT.
      const answer = { access_token: "new-access-token", refresh_token: "new-refresh-token" };
      const client = HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(answer))),
      );
      const endpoint = { exchanged: [], layer: Layer.succeed(HttpClient.HttpClient, client) };

      const result = yield* usableCredential(stateDirectory, endpoint);

      const reloaded = yield* loadCredential(
        AbsolutePath.make(join(stateDirectory, "auth.json")),
      ).pipe(Effect.provide(platformLayer));
      expect(reloaded).toEqual({
        type: "oauth",
        access: "new-access-token",
        refresh: "new-refresh-token",
        // Without a readable `exp` claim it is used until the Provider rejects it.
        expires: Number.POSITIVE_INFINITY,
        accountId: "synthetic-account",
      });
      expect(result).toEqual(reloaded);
      const file = JSON.parse(
        yield* Effect.promise(() => readFile(join(stateDirectory, "auth.json"), "utf8")),
      );
      expect(file.tokens).toEqual({
        id_token: "synthetic-id",
        access_token: "new-access-token",
        refresh_token: "new-refresh-token",
        account_id: "synthetic-account",
      });
    }),
  );

  it.effect("refreshes in a Codex home that keeps the lock files codex login leaves", () =>
    Effect.gen(function* () {
      const endpoint = tokenEndpoint();
      const stateDirectory = yield* directory(credential("expiring-access", 1));
      // Codex leaves both after any sign-in and locks them itself; they are its own.
      yield* Effect.promise(async () => {
        await writeFile(join(stateDirectory, "auth.json.lock"), "");
        await writeFile(join(stateDirectory, "auth.lock"), "");
      });

      const result = yield* usableCredential(stateDirectory, endpoint);

      expect(endpoint.exchanged).toEqual(["expiring-access-refresh"]);
      expect(result.refresh).toBe("rotated-refresh-1");
      expect((yield* Effect.promise(() => readdir(stateDirectory))).sort()).toEqual([
        "auth.json",
        "auth.json.lock",
        "auth.lock",
      ]);
    }),
  );

  it.effect("keeps a sign-in that replaced the file during the exchange", () =>
    Effect.gen(function* () {
      const stateDirectory = yield* directory(credential("expiring-access", 1));
      const path = join(stateDirectory, "auth.json");
      const signedIn = authFile(credential("signed-in-access"));
      const endpoint = tokenEndpoint(() => writeFile(path, signedIn));

      const result = yield* usableCredential(stateDirectory, endpoint);

      // This request uses the token it exchanged; the newer sign-in stays in the file.
      expect(result.refresh).toBe("rotated-refresh-1");
      expect(yield* Effect.promise(() => readFile(path, "utf8"))).toBe(signedIn);
    }),
  );

  it.effect("leaves a file removed during the exchange removed", () =>
    Effect.gen(function* () {
      const stateDirectory = yield* directory(credential("expiring-access", 1));
      const path = join(stateDirectory, "auth.json");
      const endpoint = tokenEndpoint(() => rm(path));

      const result = yield* usableCredential(stateDirectory, endpoint);

      expect(result.refresh).toBe("rotated-refresh-1");
      expect(yield* Effect.promise(() => readdir(stateDirectory))).toEqual([]);
    }),
  );

  it.live("writes nothing when the locked recheck finds a Credential another process rotated", () =>
    Effect.gen(function* () {
      const endpoint = tokenEndpoint();
      const stateDirectory = yield* directory(credential("expired-access", 1));
      const path = join(stateDirectory, "auth.json");
      const lock = join(stateDirectory, "auth.json.mitome-lock");
      // Another process holds the lock while it rotates the Credential.
      yield* Effect.promise(() => writeFile(lock, ""));
      const waiter = yield* Effect.forkChild(usableCredential(stateDirectory, endpoint));
      yield* Effect.sleep(50);
      const rotated = credential("rotated-access", Date.now() + 3_600_000);
      yield* Effect.promise(() => writeFile(path, authFile(rotated)));
      const before = yield* Effect.promise(() => stat(path));
      yield* Effect.promise(() => rm(lock));

      expect(yield* Fiber.join(waiter)).toEqual(rotated);
      expect(endpoint.exchanged).toEqual([]);
      const after = yield* Effect.promise(() => stat(path));
      expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
    }),
  );
});
