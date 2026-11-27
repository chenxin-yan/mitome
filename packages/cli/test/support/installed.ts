import { mkdir, readdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const packageDirectory = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Gives `root` a `node_modules` as installing a Configuration would: this package's own
 * dependencies stand in for the install, and this package for `@mitome/cli`.
 */
export const installLike = async (root: string) => {
  const installed = join(packageDirectory, "node_modules");
  await mkdir(join(root, "node_modules", "@mitome"), { recursive: true });
  for (const name of await readdir(installed)) {
    if (name === "@mitome" || name === ".bin") {
      continue;
    }
    await symlink(join(installed, name), join(root, "node_modules", name), "dir");
  }
  for (const name of await readdir(join(installed, "@mitome"))) {
    await symlink(join(installed, "@mitome", name), join(root, "node_modules", "@mitome", name));
  }
  await symlink(packageDirectory, join(root, "node_modules", "@mitome", "cli"), "dir");
};
