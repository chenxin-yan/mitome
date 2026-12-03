import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { configDirectory, configuredPath, stateDirectory } from "../src/directories.js";

describe("configDirectory", () => {
  it("uses MITOME_HOME verbatim, before every other variable", () => {
    expect(
      configDirectory({ MITOME_HOME: "/repo/.dev-home", XDG_CONFIG_HOME: "/xdg" }, "linux"),
    ).toBe("/repo/.dev-home");
    expect(
      configDirectory({ MITOME_HOME: String.raw`C:\repo\.dev-home`, APPDATA: "/appdata" }, "win32"),
    ).toBe(String.raw`C:\repo\.dev-home`);
  });

  it("uses XDG_CONFIG_HOME before every platform fallback", () => {
    expect(configDirectory({ XDG_CONFIG_HOME: "/xdg", HOME: "/home/alice" }, "linux")).toBe(
      join("/xdg", "mitome"),
    );
    expect(configDirectory({ XDG_CONFIG_HOME: "/xdg", APPDATA: "/appdata" }, "win32")).toBe(
      join("/xdg", "mitome"),
    );
  });

  it("uses APPDATA on Windows and HOME on Unix", () => {
    expect(configDirectory({ APPDATA: "/appdata", HOME: "/home/alice" }, "win32")).toBe(
      join("/appdata", "mitome"),
    );
    expect(configDirectory({ HOME: "/home/alice" }, "linux")).toBe(
      join("/home/alice", ".config", "mitome"),
    );
  });

  it("treats empty-string variables as unset", () => {
    expect(configDirectory({ MITOME_HOME: "", HOME: "/home/alice" }, "linux")).toBe(
      join("/home/alice", ".config", "mitome"),
    );
    expect(configDirectory({ XDG_CONFIG_HOME: "", HOME: "/home/alice" }, "linux")).toBe(
      join("/home/alice", ".config", "mitome"),
    );
    expect(configDirectory({ XDG_CONFIG_HOME: "", HOME: "" }, "linux")).toBeUndefined();
  });

  it("returns undefined when no config root is set", () => {
    expect(configDirectory({}, "linux")).toBeUndefined();
    expect(configDirectory({}, "win32")).toBeUndefined();
  });
});

describe("configuredPath", () => {
  it("takes an absolute path as it is and ~/ as the home directory", () => {
    expect(configuredPath("/var/mitome/auth.json", "linux")).toBe("/var/mitome/auth.json");
    expect(configuredPath("~/.local/state/mitome/auth.json", "linux")).toBe(
      posix.join(homedir(), ".local/state/mitome/auth.json"),
    );
  });

  it("refuses a relative path, which would change with the working directory", () => {
    for (const platform of ["linux", "win32"]) {
      for (const relative of ["auth.json", "./auth.json", "~auth.json", ""]) {
        expect(() => configuredPath(relative, platform)).toThrow(TypeError);
      }
    }
  });

  it("takes on Windows only a path with a drive or a UNC root", () => {
    for (const qualified of [
      String.raw`C:\mitome\auth.json`,
      "C:/mitome/auth.json",
      String.raw`\\server\share\auth.json`,
      "//server/share/auth.json",
    ]) {
      expect(configuredPath(qualified, "win32")).toBe(qualified);
    }
    expect(configuredPath("~/mitome", "win32")).toBe(win32.join(homedir(), "mitome"));
    // Each of these is on the current drive, or relative to it: another place from another drive.
    for (const driveRelative of [
      "/var/mitome/auth.json",
      String.raw`\mitome\auth.json`,
      "C:auth.json",
    ]) {
      expect(() => configuredPath(driveRelative, "win32")).toThrow(
        new TypeError(`"${driveRelative}" must be an absolute path or start with ~/`),
      );
    }
  });
});

describe("stateDirectory", () => {
  it("uses MITOME_HOME verbatim, before every other variable", () => {
    expect(
      stateDirectory({ MITOME_HOME: "/repo/.dev-home", XDG_STATE_HOME: "/xdg" }, "linux"),
    ).toBe("/repo/.dev-home");
    expect(
      stateDirectory(
        { MITOME_HOME: String.raw`C:\repo\.dev-home`, LOCALAPPDATA: "/local" },
        "win32",
      ),
    ).toBe(String.raw`C:\repo\.dev-home`);
  });

  it("uses XDG_STATE_HOME before every platform fallback", () => {
    expect(stateDirectory({ XDG_STATE_HOME: "/xdg", HOME: "/home/alice" }, "linux")).toBe(
      join("/xdg", "mitome"),
    );
    expect(stateDirectory({ XDG_STATE_HOME: "/xdg", LOCALAPPDATA: "/local" }, "win32")).toBe(
      join("/xdg", "mitome"),
    );
  });

  it("uses LOCALAPPDATA on Windows and HOME on Unix, never the config variables", () => {
    expect(
      stateDirectory({ LOCALAPPDATA: "/local", APPDATA: "/appdata", HOME: "/home/alice" }, "win32"),
    ).toBe(join("/local", "mitome"));
    expect(stateDirectory({ XDG_CONFIG_HOME: "/xdg", HOME: "/home/alice" }, "linux")).toBe(
      join("/home/alice", ".local", "state", "mitome"),
    );
  });

  it("treats empty-string variables as unset", () => {
    expect(stateDirectory({ MITOME_HOME: "", HOME: "/home/alice" }, "linux")).toBe(
      join("/home/alice", ".local", "state", "mitome"),
    );
    expect(stateDirectory({ XDG_STATE_HOME: "", HOME: "/home/alice" }, "linux")).toBe(
      join("/home/alice", ".local", "state", "mitome"),
    );
    expect(stateDirectory({ XDG_STATE_HOME: "", HOME: "" }, "linux")).toBeUndefined();
  });

  it("returns undefined when no state root is set", () => {
    expect(stateDirectory({}, "linux")).toBeUndefined();
    expect(stateDirectory({ APPDATA: "/appdata" }, "win32")).toBeUndefined();
  });
});
