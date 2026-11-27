export type Shell = "posix" | "powershell";

/**
 * `path` as one word of `shell`: bare when the shell reads it as it is, so that a command name stays
 * one (PowerShell runs a quoted first word as a string), else quoted.
 */
export const shellQuote = (path: string, shell: Shell): string =>
  shell === "powershell"
    ? /^\w[\w./\\:=-]*$/.test(path)
      ? path
      : // PowerShell also takes the typographic single quotes as quote delimiters.
        `'${path.replaceAll(/['\u2018-\u201b]/g, "$&$&")}'`
    : /^[\w@%+=:,./-]+$/.test(path)
      ? path
      : `'${path.replaceAll("'", String.raw`'\''`)}'`;

/** `words` as one command line of `shell`. */
export const shellCommand = (words: ReadonlyArray<string>, shell: Shell): string =>
  words.map((word) => shellQuote(word, shell)).join(" ");

/** The shell of this platform, which printed commands are written for. */
export const shell: Shell = process.platform === "win32" ? "powershell" : "posix";
