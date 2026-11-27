import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { ConfigProvider, Effect, Schema, Stream } from "effect";
import { LanguageModel, Prompt, Tool, Toolkit } from "effect/ai";
import { FetchHttpClient } from "effect/http";

type SseData = string | Schema.Json;

export const sse = (data: SseData) =>
  `data: ${Schema.is(Schema.String)(data) ? data : JSON.stringify(data)}\n\n`;

export const fakeFetch =
  (handle: (request: Request) => Response | Promise<Response>): typeof globalThis.fetch =>
  async (input, init) =>
    handle(new Request(input, init));

/** Runs `effect` with a fetch and config-backed credentials; `key` names the provider's API key variable. */
export const runWithKey =
  (key: string) =>
  <A, E>(
    effect: Effect.Effect<A, E>,
    fetch: typeof globalThis.fetch = globalThis.fetch,
    config: Record<string, string> = { [key]: "synthetic-key" },
  ) =>
    Effect.runPromise(
      effect.pipe(
        Effect.provideService(FetchHttpClient.Fetch, fetch),
        Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(config)),
      ),
    );

interface ServerOptions {
  readonly fetch: (request: Request) => Response | Promise<Response>;
}

interface TestServer {
  readonly port: number;
  stop(closeActiveConnections?: boolean): Promise<void>;
}

const headers = (value: IncomingHttpHeaders): Array<[string, string]> =>
  Object.entries(value).flatMap(([name, header]) =>
    header === undefined ? [] : [[name, Array.isArray(header) ? header.join(", ") : header]],
  );

export const serve = async ({ fetch }: ServerOptions): Promise<TestServer> => {
  const server = createServer((incoming, outgoing) => {
    void (async () => {
      try {
        const chunks: Array<Uint8Array> = [];
        for await (const chunk of incoming) {
          chunks.push(chunk);
        }
        const body = Buffer.concat(chunks);
        const init =
          body.length === 0
            ? { method: incoming.method ?? "GET", headers: headers(incoming.headers) }
            : { method: incoming.method ?? "GET", headers: headers(incoming.headers), body };
        const request = new Request(`http://${incoming.headers.host}${incoming.url}`, init);
        const response = await fetch(request);
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        if (response.body !== null) {
          for await (const chunk of response.body) {
            outgoing.write(chunk);
          }
        }
        outgoing.end();
      } catch {
        outgoing.writeHead(500).end();
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    // SAFETY: a successfully listening TCP server returns AddressInfo rather than null or a pipe name.
    port: (server.address() as AddressInfo).port,
    stop: (closeActiveConnections = false) => {
      if (closeActiveConnections) {
        server.closeAllConnections();
      }
      return new Promise((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      });
    },
  };
};

export const spawnRuntime = (args: ReadonlyArray<string>) => {
  const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
  return {
    exited: new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? 1));
    }),
    stderr: Readable.toWeb(child.stderr),
  };
};

const echo = Tool.make("echo", {
  parameters: Schema.Struct({ text: Schema.String }),
  success: Schema.String,
});
const Echo = Toolkit.make(echo);
const echoHandlers = Echo.toLayer({ echo: ({ text }) => Effect.succeed(text) });
/** One Tool-resolving streamed generation, then the follow-up generation carrying its results. */
export const toolContinuation = Effect.gen(function* () {
  const prompt = Prompt.make("Hi");
  const first = yield* Stream.runCollect(LanguageModel.streamText({ prompt, toolkit: Echo }));
  const second = yield* Stream.runCollect(
    LanguageModel.streamText({
      prompt: Prompt.concat(prompt, Prompt.fromResponseParts([...first])),
    }),
  );
  return { first: [...first], second: [...second] };
}).pipe(Effect.provide(echoHandlers));
