import type { Provider } from "@mitome/core";
import { Console, Effect } from "effect";
import { Command } from "effect/cli";

/** What `providers` uses of a Configuration: its Providers and its Model. */
export interface ProvidersConfiguration {
  readonly providers?: ReadonlyArray<Provider.Any>;
  readonly model?: string;
}

/** The `providers` subcommand. */
export const providers = (configuration: ProvidersConfiguration) => {
  const declared = configuration.providers ?? [];

  /** Lists declared Providers and their catalog hints; nothing is acquired or authenticated. */
  const listProviders = Effect.gen(function* () {
    if (declared.length === 0) {
      return yield* Console.log("No Providers declared.");
    }
    const lines = declared.flatMap(({ id, modelIds, models }) => [
      id,
      ...[...new Set([...modelIds, ...Object.keys(models)])].map((modelId) => {
        const window = models[modelId]?.contextWindow;
        return `  ${id}/${modelId}${window === undefined ? "" : ` (context window ${window})`}`;
      }),
    ]);
    if (configuration.model !== undefined) {
      lines.push(`default: ${configuration.model}`);
    }
    lines.push("Catalogs are hints; any Provider-native Model id can be selected.");
    yield* Console.log(lines.join("\n"));
  });

  return Command.make("providers", {}, () => listProviders).pipe(
    Command.withDescription("List the Configuration's Providers and Model hints"),
  );
};
