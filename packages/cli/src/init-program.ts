/**
 * `mitome init`, the one command that needs no Configuration: the launcher runs this module with
 * Bun, with the arguments after `init`.
 */
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import { providerChoices } from "create-mitome/template";
import { Command, Flag } from "effect/cli";
import cliPackage from "../package.json" with { type: "json" };
import { initConfiguration } from "./init.js";
import { asProgram } from "./program.js";

const init = Command.make(
  "init",
  {
    provider: Flag.ChoiceWithValue(
      "provider",
      providerChoices.map((choice) => [choice.id, choice] as const),
    ).pipe(
      Flag.withDescription(
        "Provider the Configuration runs with; asked on a terminal when omitted",
      ),
      Flag.optional,
    ),
    model: Flag.String("model").pipe(
      Flag.withDescription(
        "That Provider's Model id, without the provider/ prefix; asked on a terminal when omitted",
      ),
      Flag.optional,
    ),
    noInstall: Flag.Boolean("no-install").pipe(
      Flag.withoutNegation,
      Flag.withDefault(false),
      Flag.withDescription("Write the files without installing their dependencies"),
    ),
  },
  initConfiguration,
).pipe(
  Command.withDescription(
    "Write the default Configuration into the config directory and install its dependencies",
  ),
);

export const runInit = Command.runWith(init, { version: cliPackage.version });

if (import.meta.main) {
  asProgram(runInit).pipe(BunRuntime.runMain);
}
