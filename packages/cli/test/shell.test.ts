import { describe, expect, it } from "@effect/vitest";
import { shellCommand, shellQuote } from "../src/shell.ts";

describe("shellQuote", () => {
  it("leaves a word bare when the shell reads it as one, and quotes any other", () => {
    expect(shellQuote("/usr/local/bin/mitome", "posix")).toBe("/usr/local/bin/mitome");
    expect(shellQuote("/opt/my tools/it's/mitome", "posix")).toBe(
      String.raw`'/opt/my tools/it'\''s/mitome'`,
    );
    // PowerShell runs only a bare first word as a command.
    expect(shellQuote("mitome", "powershell")).toBe("mitome");
    expect(shellQuote(String.raw`C:\Users\me\index.ts`, "powershell")).toBe(
      String.raw`C:\Users\me\index.ts`,
    );
    expect(shellQuote(String.raw`C:\Program Files\it's\mitome.exe`, "powershell")).toBe(
      String.raw`'C:\Program Files\it''s\mitome.exe'`,
    );
    // PowerShell also ends a single-quoted string at a typographic single quote.
    expect(shellQuote("C:\\Users\\O\u2018\u2019\u201a\u201bBrien\\mitome.exe", "powershell")).toBe(
      "'C:\\Users\\O\u2018\u2018\u2019\u2019\u201a\u201a\u201b\u201bBrien\\mitome.exe'",
    );
    // A leading dash, `@`, `$` or comma means something else to PowerShell.
    for (const word of ["--config", "@args", "$home", "a,b"]) {
      expect(shellQuote(word, "powershell")).toBe(`'${word}'`);
    }
  });
});

describe("shellCommand", () => {
  it("starts the launcher's and Bun's commands with a command name in either shell", () => {
    expect(shellCommand(["mitome", "--config", "C:/My Agent"], "powershell")).toBe(
      "mitome '--config' 'C:/My Agent'",
    );
    expect(shellCommand(["bun", String.raw`C:\My Agent\index.ts`], "powershell")).toBe(
      String.raw`bun 'C:\My Agent\index.ts'`,
    );
    expect(shellCommand(["mitome", "--config", "/my agent"], "posix")).toBe(
      "mitome --config '/my agent'",
    );
    expect(shellCommand(["bun", "/home/me/index.ts"], "posix")).toBe("bun /home/me/index.ts");
  });
});
