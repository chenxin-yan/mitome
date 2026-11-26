import { describe, expect, it } from "@effect/vitest";
import { terminal } from "@mitome/cli";
import { keyNotation } from "../../src/terminal/options.ts";

describe("terminal options", () => {
  it("has controls with distinct ids", () => {
    const controls = [terminal.submit, terminal.newline, terminal.interrupt];
    expect(controls.map((control) => control.id)).toEqual([
      "mitome/terminal/submit",
      "mitome/terminal/newline",
      "mitome/terminal/interrupt",
    ]);
  });

  it("writes a key in one notation only", () => {
    for (const key of [
      "Ctrl+d",
      "ctrl-d",
      "shift+ctrl+d",
      "alt+ctrl+d",
      "ctrl+ctrl+d",
      "ctrl+",
      "ctrl",
      "return",
      "esc",
      "f13",
      "f0",
      "ctrl+/",
      "super+d",
      "meta+d",
      "D",
      " enter",
    ]) {
      expect(keyNotation.test(key), key).toBe(false);
    }
  });

  it("accepts every key name with every ordered set of modifiers", () => {
    const names = [
      ..."abcdefghijklmnopqrstuvwxyz0123456789".split(""),
      "enter",
      "escape",
      "tab",
      "space",
      "backspace",
      "delete",
      "up",
      "down",
      "left",
      "right",
      "home",
      "end",
      "pageup",
      "pagedown",
      ...Array.from({ length: 12 }, (_, index) => `f${index + 1}`),
    ];
    const prefixes = ["", "ctrl+", "alt+", "shift+", "ctrl+alt+", "ctrl+shift+", "alt+shift+"];
    const keys = [...prefixes, "ctrl+alt+shift+"].flatMap((prefix) =>
      names.map((name) => `${prefix}${name}`),
    );
    expect(keys.filter((key) => !keyNotation.test(key))).toEqual([]);
  });
});
