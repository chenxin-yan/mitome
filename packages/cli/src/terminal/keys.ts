/** The terminal's keys and its own Commands. */

import type { Command } from "@mitome/core";
import { controls, keyNotation } from "./options.js";
import type { Binding, Control, TerminalOptions } from "./options.js";
import type { KeyEvent } from "@opentui/core";
import { Effect, Predicate } from "effect";
import { userError } from "../errors.js";

export const quitCommand = { name: "quit", description: "Close the terminal" };
export const newCommand = {
  name: "new",
  description: "Start a new conversation in this directory",
};

/** The Commands the terminal names itself, as an Extension names its own. */
export const terminalCommands: ReadonlyArray<Pick<Command.Command, "name" | "description">> = [
  quitCommand,
  newCommand,
];

/** The starter keys, as the program `mitome init` writes passes them to the terminal. */
export const starterKeys = `{
  keys: {
    enter: terminal.submit,
    "shift+enter": terminal.newline,
    "ctrl+j": terminal.newline,
    escape: terminal.interrupt,
    "ctrl+d": "/${quitCommand.name}",
  },
}`;

/**
 * The key the base layout has where the terminal reports a non-Latin `name`, as a Latin letter or a
 * digit, when it reports one: OpenTUI's own key-binding lookup falls back to it in the same cases.
 */
const baseLayoutName = (name: string, baseCode: number | undefined): string | undefined => {
  if (baseCode === undefined || baseCode <= 32 || baseCode === 127) {
    return undefined;
  }
  const digitCode = baseCode >= 48 && baseCode <= 57;
  if (!/^\P{ASCII}$/u.test(name) && !digitCode) {
    return undefined;
  }
  const base = String.fromCodePoint(baseCode).toLowerCase();
  return /^[a-z0-9]$/.test(base) ? base : undefined;
};

/**
 * The names `+`-notation gives a key the terminal reports, to look its binding up by in order: the
 * key as reported, then the base layout's Latin key, so `ctrl+j` works on any layout. None for a
 * key no binding names.
 */
export const keysOf = (key: KeyEvent): ReadonlyArray<string> => {
  if (key.super === true || key.hyper === true) {
    return [];
  }
  // Without the enhanced keyboard protocol Ctrl+J arrives as a line feed, with it as Ctrl and J.
  const linefeed = key.name === "linefeed";
  const name = linefeed
    ? "j"
    : key.name === "return" || key.name === "kpenter"
      ? "enter"
      : key.name.toLowerCase();
  const modifiers = [
    key.ctrl || linefeed ? "ctrl" : "",
    key.meta ? "alt" : "",
    key.shift ? "shift" : "",
  ].filter((part) => part !== "");
  const base = baseLayoutName(key.name, key.baseCode);
  return [name, ...(base === undefined || base === name ? [] : [base])].map((each) =>
    [...modifiers, each].join("+"),
  );
};

const letter = /^[a-z]$/;
const digit = /^[0-9]$/;

/** Why the terminal does not bind `key`, if it does not: the terminal keeps it, or it types text. */
const refusal = (key: string): string | undefined => {
  const parts = key.split("+");
  const name = parts.at(-1) ?? "";
  if (key === "ctrl+c") {
    return "it always closes the terminal";
  }
  if (key === "tab") {
    return "it always moves between an Approval and the input";
  }
  if (
    (letter.test(name) || digit.test(name) || name === "space") &&
    !parts.includes("ctrl") &&
    !parts.includes("alt")
  ) {
    return "it types text; add ctrl or alt to it";
  }
  return undefined;
};

/**
 * The keys the terminal binds, checked: each is written in the one notation, none is a key the
 * terminal keeps or one that types text, and one sends the input. Fails with what to change.
 */
export const terminalKeys = Effect.fnUntraced(function* (options: TerminalOptions) {
  const keys = new Map<string, Binding>(Object.entries(options.keys));
  for (const key of keys.keys()) {
    if (!keyNotation.test(key)) {
      return yield* userError(
        `Key "${key}" must be written in lowercase as its modifiers ctrl, alt and shift, in that order, then one key name, joined by +, such as ctrl+d.`,
      );
    }
    const reason = refusal(key);
    if (reason !== undefined) {
      return yield* userError(`Key "${key}" cannot be bound: ${reason}.`);
    }
  }
  if (![...keys.values()].some((binding) => isControl(binding, controls.submit))) {
    return yield* userError(
      "No key sends the input: bind one to terminal.submit in the terminal's keys, for example:\n  enter: terminal.submit,",
    );
  }
  return keys;
});

/** Whether `binding` is `control`. */
export const isControl = (binding: Binding, control: Control): boolean =>
  !Predicate.isString(binding) && binding.id === control.id;
