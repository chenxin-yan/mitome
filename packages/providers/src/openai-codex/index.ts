/**
 * Best-effort Provider for a ChatGPT subscription through the unofficial Codex service endpoint.
 *
 * @module @mitome/providers/openai-codex
 */

import { configuredPath, Provider, stateDirectory, stateDirectoryMessage } from "@mitome/core";
import { Effect, Layer, Path } from "effect";
import { MissingCredentialError } from "../shared/api-key-client.js";
import { platformLayer } from "../shared/platform.js";
import { provider } from "./constants.js";
import { defaultHome } from "./defaults.js";
import { chatGptSignIn, deviceSignIn, status } from "./login.js";
import { codexLayer } from "./model.js";
import { knownModelIds } from "./models.js";
import { type CodexOptions } from "./types.js";

export { knownModelIds, type KnownModelId } from "./models.js";
export { MissingCredentialError } from "../shared/api-key-client.js";
export type { CodexOptions } from "./types.js";

/**
 * Creates the Codex Provider. It signs in with OpenAI's `codex login` into the Codex home
 * `oauth.home`, by default `codex` in Mitome's state directory, and reads and refreshes
 * `<home>/auth.json`. Throws a `TypeError` for a home that is neither absolute nor starts with `~/`.
 */
export const codex = (options: CodexOptions = {}) => {
  const home = options.oauth?.home;
  const given = home === undefined ? undefined : configuredPath(home);
  // Without a state directory there is no default home: everything that needs it says so.
  const located =
    given === undefined
      ? Effect.flatMap(Path.Path, (path) => {
          const directory = stateDirectory();
          return directory === undefined
            ? Effect.fail(
                new MissingCredentialError({
                  message: `No state directory for the Codex home. ${stateDirectoryMessage} Or name one in the oauth.home option of codex().`,
                }),
              )
            : Effect.succeed(path.join(directory, defaultHome));
        }).pipe(Effect.provide(platformLayer))
      : Effect.succeed(given);
  const file = Effect.flatMap(located, (home) =>
    Effect.map(Path.Path, (path) => path.join(home, "auth.json")).pipe(
      Effect.provide(platformLayer),
    ),
  );
  return Provider.make(provider, {
    modelIds: knownModelIds,
    credential: Effect.matchEffect(file, {
      onFailure: (error): Effect.Effect<Provider.CredentialStatus> =>
        Effect.succeed({ ready: false, problem: error.message }),
      onSuccess: status,
    }),
    provision: (model) =>
      Layer.unwrap(Effect.map(file, (found) => codexLayer(model, found, options))),
    methods: [chatGptSignIn(located), deviceSignIn(located)],
  });
};
