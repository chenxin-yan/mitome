import { spawnSync } from "node:child_process";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The `mitome` launcher as npm installs it. */
export const launcher = fileURLToPath(new URL("../../scripts/mitome.mjs", import.meta.url));

// npm runs the launcher on Node. Under `bun --bun` the first `node` on PATH is Bun itself, and
// another may be a shim that needs PATH, which the child does not get: this asks each for the Node
// executable behind it and takes the first answer.
export const realNode = () => {
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    const probe = spawnSync(
      join(directory, "node"),
      ["--print", "process.versions.bun ? '' : process.execPath"],
      { encoding: "utf8" },
    );
    if (probe.status === 0 && probe.stdout.trim() !== "") {
      return probe.stdout.trim();
    }
  }
  throw new Error("The launcher tests need Node on PATH");
};
