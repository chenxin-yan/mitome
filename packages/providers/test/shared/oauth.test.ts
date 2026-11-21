import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber, Predicate } from "effect";
import { TestClock } from "effect/testing";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { exchangeToken, OAuthTokenError } from "../../src/shared/oauth.js";

const provideClient = <A, E>(
  effect: Effect.Effect<A, E, HttpClient.HttpClient>,
  client: HttpClient.HttpClient,
) => Effect.provideService(effect, HttpClient.HttpClient, client);

describe("OAuth token exchange", () => {
  it.effect("posts the form through HttpClient and returns the tokens it answered with", () =>
    Effect.gen(function* () {
      let method = "";
      let url = "";
      let contentType: string | undefined;
      let body = "";
      const client = HttpClient.make((request, resolved) => {
        method = request.method;
        url = resolved.toString();
        contentType = request.headers["content-type"];
        if (Predicate.isTagged(request.body, "Uint8Array")) {
          body = new TextDecoder().decode(request.body.body);
        }
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({
              access_token: "access",
              refresh_token: "refresh",
              expires_in: 60,
            }),
          ),
        );
      });

      const token = yield* provideClient(
        exchangeToken("https://auth.test/token", {
          grant_type: "refresh_token",
          refresh_token: "secret",
        }),
        client,
      );

      expect({ method, url, contentType, body }).toEqual({
        method: "POST",
        url: "https://auth.test/token",
        contentType: "application/x-www-form-urlencoded",
        body: "grant_type=refresh_token&refresh_token=secret",
      });
      expect(token).toEqual({ access: "access", refresh: "refresh" });
    }),
  );

  it.effect("keeps the caller's fetch options and overrides only redirect", () =>
    Effect.gen(function* () {
      const inits: Array<RequestInit | undefined> = [];
      yield* exchangeToken("https://auth.test/token", {}).pipe(
        Effect.provide(FetchHttpClient.layer),
        Effect.provideService(FetchHttpClient.Fetch, async (_, init) => {
          inits.push(init);
          return Response.json({ access_token: "a", refresh_token: "r", expires_in: 60 });
        }),
        Effect.provideService(FetchHttpClient.RequestInit, {
          cache: "no-store",
          headers: { "x-caller": "kept" },
          redirect: "follow",
        }),
      );
      expect(inits.map((init) => [init?.cache, init?.redirect])).toEqual([["no-store", "manual"]]);
      expect(new Headers(inits[0]?.headers).get("x-caller")).toBe("kept");
    }),
  );

  it.effect("reports the status and only an RFC 6749 error code, never endpoint prose", () =>
    Effect.gen(function* () {
      const failure = (body: Record<string, string>) =>
        Effect.flip(
          provideClient(
            exchangeToken("https://auth.test/token", {
              grant_type: "refresh_token",
              refresh_token: "secret-refresh",
            }),
            HttpClient.make((request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(request, Response.json(body, { status: 400 })),
              ),
            ),
          ),
        );
      // The endpoint echoes part of the refresh token, which no exact-match redaction would catch.
      const listed = yield* failure({
        error: "invalid_grant",
        error_description: "refresh secret-ref… was revoked",
      });
      const unlisted = yield* failure({ error: "secret-ref… was revoked" });

      expect(listed.message).toBe("OAuth token exchange failed (HTTP 400; invalid_grant).");
      expect(unlisted.message).toBe("OAuth token exchange failed (HTTP 400).");
    }),
  );

  it("keeps any numeric status, as an injected HttpClient response may carry", () => {
    // `HttpClientResponse.status` is a plain number; building the error from it must not throw.
    expect(new OAuthTokenError({ message: "failed", status: Infinity }).status).toBe(Infinity);
  });

  it.effect.each([
    ["no object", ["access"]],
    ["an empty refresh token", { access_token: "access", refresh_token: "", expires_in: 60 }],
    ["an empty access token", { access_token: "", refresh_token: "refresh", expires_in: 60 }],
  ])("maps a token body with %s to the stable OAuth error", ([, body]) =>
    Effect.gen(function* () {
      const client = HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body))),
      );
      const error = yield* Effect.flip(
        provideClient(exchangeToken("https://auth.test/token", {}), client),
      );
      expect(error.message).toBe("OAuth token exchange returned an invalid response.");
    }),
  );

  it.effect("times out while reading a hung token response", () =>
    Effect.gen(function* () {
      const client = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(new ReadableStream({ start() {} }), {
              headers: { "content-type": "application/json" },
            }),
          ),
        ),
      );
      const fiber = yield* Effect.forkChild(
        Effect.flip(provideClient(exchangeToken("https://auth.test/token", {}), client)),
        { startImmediately: true },
      );
      yield* TestClock.adjust("15 seconds");
      expect((yield* Fiber.join(fiber))._tag).toBe("TimeoutError");
    }),
  );
});
