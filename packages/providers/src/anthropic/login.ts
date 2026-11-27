import { Effect } from "effect";
import { Interaction } from "@mitome/core";
import type { Provider } from "@mitome/core";
import { runSignInCommand, SignInCommandError } from "../shared/command.js";
import { invalidProfileName, isProfileName } from "./profile.js";

const missing =
  "`ant` is not on PATH; install it from https://github.com/anthropics/anthropic-cli.";

/** Runs Anthropic's CLI to sign the profile in or out. */
const runAnt = (operation: "login" | "logout", profile: string) =>
  isProfileName(profile)
    ? // One argument: `ant` stops parsing flags when any argument is `__complete`
      // (`cmd/ant/main.go`), and a name starting with `-` could read as a flag of its own.
      runSignInCommand("ant", ["auth", operation, `--profile=${profile}`], { missing })
    : Effect.fail(new SignInCommandError({ message: invalidProfileName(profile) }));

/** The Claude Console sign-in of `profile`, which Anthropic's CLI, `ant`, keeps. */
export const consoleSignIn = (profile: string): Provider.SignInMethod => ({
  name: "oauth",
  label: "Claude Console (ant)",
  signIn: Effect.andThen(
    // `ant` activates a profile named on its command line (`cmd_auth.go`), and other Anthropic
    // tools that name none follow the active one.
    Effect.flatMap(Interaction, ({ show }) =>
      show(
        `This also makes "${profile}" the active \`ant\` profile; switch back with \`ant profile activate <name>\`.`,
      ),
    ),
    runAnt("login", profile),
  ),
  signOut: runAnt("logout", profile),
});
