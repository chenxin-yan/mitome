// oxlint-disable-next-line jsdoc/check-tag-names
/** @effect-diagnostics floatingEffect:skip-file */
// Compile-only fixture: what the terminal is given is in the type, so only what a type cannot
// express (the key notation, the keys it keeps, a key that sends) is checked when it opens.
import { BunRuntime } from "@effect/platform-bun";
import { terminal } from "@mitome/cli";
import { config } from "../fixtures/config/config.ts";

// @ts-expect-error The terminal's keys are required: it has no default keys.
terminal(config, {});
// @ts-expect-error So are its options.
terminal(config);
// @ts-expect-error A key is bound to a control or to text starting with `/`.
terminal(config, { keys: { "ctrl+d": "quit" } });
// @ts-expect-error A control is one of the terminal's own.
terminal(config, { keys: { "ctrl+d": { id: "mitome/terminal/quit" } } });
// @ts-expect-error `keys` is the only option.
terminal(config, { keys: {}, theme: "dark" });
// The program needs nothing from its caller, so the runtime runs it as it is.
const program = terminal(config, { keys: { enter: terminal.submit } });
export const run = () => BunRuntime.runMain(program);
