import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { Schema } from "effect";

type Environment = Readonly<Record<string, string | undefined>>;

const flavourOf = (platform: string) => (platform === "win32" ? win32 : posix);

/**
 * Whether `path` is absolute on `platform`. On Windows that means fully qualified, with a drive or a
 * UNC root: `/var/x` is on whichever drive is current.
 */
const isAbsolutePath = (path: string, platform: string = process.platform): boolean =>
  // A root of one separator has no drive or server.
  flavourOf(platform).isAbsolute(path) &&
  (platform !== "win32" || win32.parse(path).root.length > 1);

/**
 * A path that names the same place from every working directory: what Mitome resolves its own
 * directories to, and what a path a Configuration names becomes through `configuredPath`. Making or
 * decoding one refuses a path that is not absolute on this platform.
 */
export const AbsolutePath = Schema.String.check(
  Schema.makeFilter((path) => isAbsolutePath(path), { expected: "an absolute path" }),
).pipe(Schema.brand("mitome/AbsolutePath"));
export type AbsolutePath = typeof AbsolutePath.Type;

/**
 * Brands a path this module has already checked against `platform`, which a test may set to
 * another than the host's, the one the schema checks against.
 */
const checked = (path: string): AbsolutePath => AbsolutePath.make(path, { disableChecks: true });

/** `directory` with fixed `names` joined on, which stays absolute. */
export const joinPath = (directory: AbsolutePath, ...names: ReadonlyArray<string>): AbsolutePath =>
  checked(join(directory, ...names));

/**
 * The variable's value when it is an absolute path. A relative one is ignored, as the XDG Base
 * Directory specification requires of its variables, so no directory depends on where Mitome runs.
 */
const absoluteVariable = (value: string | undefined, platform: string) =>
  value && isAbsolutePath(value, platform) ? value : undefined;

/** `$MITOME_HOME`, a relative value taken from the current directory `cwd`. */
const mitomeHome = (env: Environment, platform: string, cwd: string) =>
  env.MITOME_HOME ? checked(flavourOf(platform).resolve(cwd, env.MITOME_HOME)) : undefined;

/** `names` joined onto `root`; undefined without a root. */
const under = (platform: string, root: string | undefined, ...names: ReadonlyArray<string>) =>
  root === undefined ? undefined : checked(flavourOf(platform).join(root, ...names));

/**
 * Resolves Mitome's shared config directory (`$MITOME_HOME`, else `$XDG_CONFIG_HOME/mitome`, with
 * APPDATA/HOME fallbacks). A relative MITOME_HOME is taken from the current directory; any other
 * relative variable is ignored. Undefined when no config root is set. `env`/`platform`/`cwd` are
 * injectable so tests need no process globals.
 */
export const configDirectory = (
  env: Environment = process.env,
  platform: string = process.platform,
  cwd: string = process.cwd(),
): AbsolutePath | undefined => {
  const home = mitomeHome(env, platform, cwd);
  if (home !== undefined) {
    return home;
  }
  const xdg = absoluteVariable(env.XDG_CONFIG_HOME, platform);
  if (xdg !== undefined) {
    return under(platform, xdg, "mitome");
  }
  return platform === "win32"
    ? under(platform, absoluteVariable(env.APPDATA, platform), "mitome")
    : under(platform, absoluteVariable(env.HOME, platform), ".config", "mitome");
};

/** The canonical remedy shown when no config root is set. */
export const configDirectoryMessage =
  "Set MITOME_HOME, XDG_CONFIG_HOME, APPDATA (on Windows), or HOME.";

/**
 * Resolves Mitome's shared state directory (`$MITOME_HOME`, else `$XDG_STATE_HOME/mitome`, with
 * LOCALAPPDATA/HOME fallbacks): the home of Credential stores like `auth.json`. A relative
 * MITOME_HOME is taken from the current directory; any other relative variable is ignored.
 * Undefined when no state root is set. `env`/`platform`/`cwd` are injectable so tests need no
 * process globals.
 */
export const stateDirectory = (
  env: Environment = process.env,
  platform: string = process.platform,
  cwd: string = process.cwd(),
): AbsolutePath | undefined => {
  const home = mitomeHome(env, platform, cwd);
  if (home !== undefined) {
    return home;
  }
  const xdg = absoluteVariable(env.XDG_STATE_HOME, platform);
  if (xdg !== undefined) {
    return under(platform, xdg, "mitome");
  }
  return platform === "win32"
    ? under(platform, absoluteVariable(env.LOCALAPPDATA, platform), "mitome")
    : under(platform, absoluteVariable(env.HOME, platform), ".local", "state", "mitome");
};

/** The canonical remedy shown when no state root is set. */
export const stateDirectoryMessage =
  "Set MITOME_HOME, XDG_STATE_HOME, LOCALAPPDATA (on Windows), or HOME.";

/**
 * A path a Configuration names, such as where a sign-in or the conversations are kept: absolute, or
 * starting with `~/` for the home directory. Anything else throws a `TypeError`, since a relative
 * path would mean another place in every directory Mitome is run from. On Windows absolute means
 * fully qualified, with a drive or a UNC root. `platform` is injectable so tests need no process
 * globals.
 */
export const configuredPath = (path: string, platform: string = process.platform): AbsolutePath => {
  if (path.startsWith("~/")) {
    return checked(flavourOf(platform).join(homedir(), path.slice(2)));
  }
  if (isAbsolutePath(path, platform)) {
    return checked(path);
  }
  throw new TypeError(`"${path}" must be an absolute path or start with ~/`);
};
