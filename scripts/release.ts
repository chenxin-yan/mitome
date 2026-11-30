// Runs with plain Node and no dependencies installed, as the release workflow runs it, so it parses
// JSON itself rather than with Effect's Schema.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
// What the `mitome` launcher runs: itself, its empty Bun configuration and the shell quoting it
// imports as `#shell`.
const launcherFiles = ["scripts/mitome.mjs", "scripts/bunfig.toml", "dist/shell.js"];

type PackageManifest = {
  name: string;
  version: string;
  private?: boolean;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

export type ReleasePackage = {
  directory: string;
  name: string;
  version: string;
  archive: string;
};

export function releasePackages(directory = root): Array<ReleasePackage> {
  const directories = [
    "mitome",
    "providers",
    "transcripts",
    // The terminal Host writes Configurations with create-mitome's template.
    "create-mitome",
    "cli",
  ];
  const manifests = directories.map((name): PackageManifest & { directory: string } => {
    const path = join(directory, "packages", name);
    const manifest: PackageManifest = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
    return { ...manifest, directory: path };
  });
  const config: { fixed: Array<Array<string>> } = JSON.parse(
    readFileSync(join(directory, ".changeset/config.json"), "utf8"),
  );
  assert.deepEqual(manifests.map((pkg) => pkg.name).sort(), config.fixed.flat().sort());
  const [first] = manifests;
  assert.ok(first, "There are no packages to release");
  const version = first.version;
  // The release channel is stable/latest; prereleases need an explicit dist-tag policy.
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const positions = new Map(manifests.map((pkg, index) => [pkg.name, index]));
  for (const [index, pkg] of manifests.entries()) {
    assert.equal(pkg.private, undefined, `${pkg.name} must be public`);
    assert.equal(pkg.version, version, `${pkg.name} must match the fixed release group`);
    assert.match(pkg.name, /^(?:@[a-z0-9-]+\/)?[a-z0-9-]+$/);
    for (const dependency of Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies })) {
      const dependencyIndex = positions.get(dependency);
      if (dependencyIndex !== undefined) {
        assert.ok(dependencyIndex < index, `${dependency} must publish before ${pkg.name}`);
      }
    }
  }
  return manifests.map((pkg) => ({
    directory: pkg.directory,
    name: pkg.name,
    version: pkg.version,
    archive: `${pkg.name.replace(/^@/, "").replace("/", "-")}-${pkg.version}.tgz`,
  }));
}

export async function unpublishedPackages(
  packages: ReadonlyArray<ReleasePackage>,
  request: (url: string, options: RequestInit) => Promise<Response> = fetch,
): Promise<Array<ReleasePackage>> {
  const missing = [];
  // Finish registry checks before the first upload, so an outage cannot start a partial release.
  for (const pkg of packages) {
    const response = await request(
      `https://registry.npmjs.org/${encodeURIComponent(pkg.name)}/${pkg.version}`,
      { signal: AbortSignal.timeout(30_000) },
    );
    if (response.status === 404) {
      missing.push(pkg);
    } else {
      assert.ok(response.ok, `Registry lookup failed for ${pkg.name}: HTTP ${response.status}`);
      const metadata: { name: string; version: string } = JSON.parse(await response.text());
      assert.equal(metadata.name, pkg.name, "Registry returned the wrong package");
      assert.equal(metadata.version, pkg.version, "Registry returned the wrong version");
    }
  }
  return missing;
}

function run(command: string, args: Array<string>, cwd = root): void {
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

export function checkArchives(packages: ReadonlyArray<ReleasePackage>, directory: string): void {
  const archives = readdirSync(directory)
    .filter((name) => name.endsWith(".tgz"))
    .sort();
  assert.deepEqual(archives, packages.map((pkg) => pkg.archive).sort());
  for (const pkg of packages) {
    const archive = join(directory, pkg.archive);
    const text = execFileSync("tar", ["-xOf", archive, "package/package.json"], {
      encoding: "utf8",
    });
    const manifest: PackageManifest = JSON.parse(text);
    assert.equal(manifest.name, pkg.name);
    assert.equal(manifest.version, pkg.version);
    assert.ok(!/"(?:catalog|workspace):/.test(text), `${pkg.name} retains workspace protocols`);
    if (pkg.name === "@mitome/cli") {
      const files = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).split("\n");
      for (const file of launcherFiles) {
        assert.ok(files.includes(`package/${file}`), `${pkg.name} is missing ${file}`);
      }
    }
  }
}

if (import.meta.main) {
  const [command = "", archiveDirectory] = process.argv.slice(2);
  const packages = releasePackages();
  const source = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  switch (command) {
    case "version": {
      const [first] = packages;
      assert.ok(first, "There are no packages to release");
      console.log(first.version);
      break;
    }
    case "pack": {
      assert.ok(archiveDirectory, "Provide an artifact directory");
      const directory = resolve(archiveDirectory);
      mkdirSync(directory, { recursive: true });
      assert.equal(readdirSync(directory).length, 0, "Artifact directory must be empty");
      for (const pkg of packages) {
        cpSync(join(root, "LICENSE"), join(pkg.directory, "LICENSE"));
        run(
          "pnpm",
          ["pack", "--out", join(directory, pkg.archive), "--ignore-scripts"],
          pkg.directory,
        );
      }
      checkArchives(packages, directory);
      writeFileSync(join(directory, "source-sha"), `${source}\n`);
      break;
    }
    case "publish": {
      // npm provenance uses the event SHA, not the checkout's HEAD.
      assert.equal(
        source,
        process.env.GITHUB_SHA,
        "Publishing source must match GITHUB_SHA for npm provenance",
      );
      assert.ok(archiveDirectory, "Provide the checked artifact directory");
      const directory = resolve(archiveDirectory);
      assert.equal(readFileSync(join(directory, "source-sha"), "utf8").trim(), source);
      checkArchives(packages, directory);
      const missing = await unpublishedPackages(packages);
      for (const pkg of missing) {
        run("npm", [
          "publish",
          join(directory, pkg.archive),
          "--access",
          "public",
          "--tag",
          "latest",
          "--ignore-scripts",
        ]);
      }
      console.log(
        `Published ${missing.length} packages; skipped ${packages.length - missing.length} existing versions.`,
      );
      break;
    }
    case "verify-published":
      assert.deepEqual(
        (await unpublishedPackages(packages)).map((pkg) => pkg.name),
        [],
        "Cannot finalize an incomplete npm release",
      );
      break;
    default:
      throw new Error(
        "Usage: release.ts <version|pack|publish|verify-published> [artifact-directory]",
      );
  }
}
