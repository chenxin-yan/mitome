import { terminal } from "@mitome/cli";
import type { TerminalOptions } from "@mitome/cli";

/** The starter keys `mitome init` writes, and a key that runs the billing Command. */
export const keys: TerminalOptions = {
  keys: {
    enter: terminal.submit,
    "shift+enter": terminal.newline,
    "ctrl+j": terminal.newline,
    escape: terminal.interrupt,
    "ctrl+d": "/quit",
    "ctrl+b": "/balance",
  },
};
