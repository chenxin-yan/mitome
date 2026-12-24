import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Option, Schema } from "effect";
import {
  AbsolutePath,
  configDirectory,
  configuredPath,
  joinPath,
  stateDirectory,
} from "../src/directories.js";

describe("AbsolutePath", () => {
  it("accepts only an absolute path, when made and when decoded", () => {
    const absolute = join(homedir(), "work");
    expect(Schema.decodeUnknownOption(AbsolutePath)(absolute)).toEqual(Option.some(absolute));
    expect(joinPath(AbsolutePath.make(absolute), "auth.json")).toBe(join(absolute, "auth.json"));
    for (const relative of ["work", "./work", "../work", ""]) {
      expect(Option.isNone(Schema.decodeUnknownOption(AbsolutePath)(relative)), relative).toBe(
        true,
      );
      expect(Option.isNone(AbsolutePath.makeOption(relative)), relative).toBe(true);
    }
  });
});

describe("configDirectory", () => {
  it("uses MITOME_HOME before every other variable", () => {
    expect(
      configDirectory({ MITOME_HOME: "/repo/.dev-home", XDG_CONFIG_HOME: "/xdg" }, "linux"),
    ).toBe("/repo/.dev-home");
    expect(
      configDirectory(
        { MITOME_HOME: String.raw`C:\repo\.dev-home`, APPDATA: String.raw`C:\appdata` },
        "win32",
      ),
    ).toBe(String.raw`C:\repo\.dev-home`);
  });

  it("takes a relative MITOME_HOME from the current directory", () => {
    expect(configDirectory({ MITOME_HOME: "mitome" }, "linux", "/work")).toBe("/work/mitome");
    expect(configDirectory({ MITOME_HOME: "mitome" }, "win32", String.raw`C:\work`)).toBe(
      String.raw`C:\work\mitome`,
    );
  });

  it("uses XDG_CONFIG_HOME before every platform fallback", () => {
    expect(configDirectory({ XDG_CONFIG_HOME: "/xdg", HOME: "/home/alice" }, "linux")).toBe(
      join("/xdg", "mitome"),
    );
    expect(
      configDirectory(
        { XDG_CONFIG_HOME: String.raw`C:\xdg`, APPDATA: String.raw`C:\appdata` },
        "win32",
      ),
    ).toBe(String.raw`C:\xdg\mitome`);
  });

  it("ignores a relative XDG_CONFIG_HOME, HOME or APPDATA", () => {
    expect(configDirectory({ XDG_CONFIG_HOME: "xdg", HOME: "/home/alice" }, "linux")).toBe(
      "/home/alice/.config/mitome",
    );
    expect(configDirectory({ HOME: "alice" }, "linux")).toBeUndefined();
    // On the current drive: another place from another drive.
    expect(
      configDirectory({ XDG_CONFIG_HOME: "/xdg", APPDATA: String.raw`C:\appdata` }, "win32"),
    ).toBe(String.raw`C:\appdata\mitome`);
    expect(configDirectory({ APPDATA: "appdata" }, "win32")).toBeUndefined();
  });

  it("uses APPDATA on Windows and HOME on Unix", () => {
    expect(configDirectory({ APPDATA: String.raw`C:\appdata`, HOME: "/home/alice" }, "win32")).toBe(
      String.raw`C:\appdata\mitome`,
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
  it("uses MITOME_HOME before every other variable", () => {
    expect(
      stateDirectory({ MITOME_HOME: "/repo/.dev-home", XDG_STATE_HOME: "/xdg" }, "linux"),
    ).toBe("/repo/.dev-home");
    expect(
      stateDirectory(
        { MITOME_HOME: String.raw`C:\repo\.dev-home`, LOCALAPPDATA: String.raw`C:\local` },
        "win32",
      ),
    ).toBe(String.raw`C:\repo\.dev-home`);
  });

  it("takes a relative MITOME_HOME from the current directory", () => {
    expect(stateDirectory({ MITOME_HOME: "mitome" }, "linux", "/work")).toBe("/work/mitome");
    expect(stateDirectory({ MITOME_HOME: "mitome" }, "win32", String.raw`C:\work`)).toBe(
      String.raw`C:\work\mitome`,
    );
  });

  it("uses XDG_STATE_HOME before every platform fallback", () => {
    expect(stateDirectory({ XDG_STATE_HOME: "/xdg", HOME: "/home/alice" }, "linux")).toBe(
      join("/xdg", "mitome"),
    );
    expect(
      stateDirectory(
        { XDG_STATE_HOME: String.raw`C:\xdg`, LOCALAPPDATA: String.raw`C:\local` },
        "win32",
      ),
    ).toBe(String.raw`C:\xdg\mitome`);
  });

  it("ignores a relative XDG_STATE_HOME, HOME or LOCALAPPDATA", () => {
    expect(stateDirectory({ XDG_STATE_HOME: "xdg", HOME: "/home/alice" }, "linux")).toBe(
      "/home/alice/.local/state/mitome",
    );
    expect(stateDirectory({ HOME: "alice" }, "linux")).toBeUndefined();
    expect(
      stateDirectory({ XDG_STATE_HOME: "/xdg", LOCALAPPDATA: String.raw`C:\local` }, "win32"),
    ).toBe(String.raw`C:\local\mitome`);
    expect(stateDirectory({ LOCALAPPDATA: "local" }, "win32")).toBeUndefined();
  });

  it("uses LOCALAPPDATA on Windows and HOME on Unix, never the config variables", () => {
    expect(
      stateDirectory(
        {
          LOCALAPPDATA: String.raw`C:\local`,
          APPDATA: String.raw`C:\appdata`,
          HOME: "/home/alice",
        },
        "win32",
      ),
    ).toBe(String.raw`C:\local\mitome`);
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
    expect(stateDirectory({ APPDATA: String.raw`C:\appdata` }, "win32")).toBeUndefined();
  });
});
