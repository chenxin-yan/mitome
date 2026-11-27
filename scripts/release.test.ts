import { expect, test } from "vite-plus/test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { checkArchives, releasePackages, unpublishedPackages } from "./release.ts";

const root = resolve(import.meta.dirname, "..");
const packages = releasePackages();

test("the cohort and dependency order are checked, including drift in one package's version", () => {
  const directory = mkdtempSync(join(tmpdir(), "release-cohort-"));
  try {
    for (const pkg of packages) {
      const destination = join(directory, relative(root, pkg.directory));
      mkdirSync(destination, { recursive: true });
      cpSync(join(pkg.directory, "package.json"), join(destination, "package.json"));
    }
    mkdirSync(join(directory, ".changeset"));
    cpSync(join(root, ".changeset/config.json"), join(directory, ".changeset/config.json"));
    // The first package depending on the last would be published before its dependency.
    const [first, last] = [packages[0]!, packages.at(-1)!];
    const firstPath = join(directory, relative(root, first.directory), "package.json");
    const firstManifest = readFileSync(firstPath, "utf8");
    const dependent = JSON.parse(firstManifest);
    dependent.dependencies = { ...dependent.dependencies, [last.name]: "workspace:*" };
    writeFileSync(firstPath, JSON.stringify(dependent));
    expect(() => releasePackages(directory)).toThrow(
      `${last.name} must publish before ${first.name}`,
    );
    writeFileSync(firstPath, firstManifest);
    const manifestPath = join(directory, "packages/transcripts/package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.version = "9.9.9";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    expect(() => releasePackages(directory)).toThrow("must match the fixed release group");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a retry selects only missing versions, and rejects registry errors or wrong metadata", async () => {
  const cohort = packages.slice(0, 2);
  const published = cohort[0]!;
  const missing = cohort[1]!;
  const requested: Array<string> = [];
  const pending = await unpublishedPackages(cohort, async (url) => {
    requested.push(url);
    return url.includes(`/${encodeURIComponent(published.name)}/`)
      ? Response.json({ name: published.name, version: published.version })
      : new Response(null, { status: 404 });
  });
  expect(pending).toEqual([missing]);
  expect(requested).toHaveLength(2);
  for (const status of [401, 403, 429, 500, 503]) {
    await assert.rejects(
      unpublishedPackages(cohort, async () => new Response(null, { status })),
      new RegExp(`HTTP ${status}`),
    );
  }
  await assert.rejects(
    unpublishedPackages(cohort, async () =>
      Response.json({ name: published.name, version: "9.9.9" }),
    ),
    /wrong version/,
  );
  await assert.rejects(
    unpublishedPackages(cohort, async () =>
      Response.json({ name: "wrong", version: published.version }),
    ),
    /wrong package/,
  );
  await assert.rejects(
    unpublishedPackages(cohort, async () => {
      throw new Error("network unavailable");
    }),
    /network unavailable/,
  );
});

test("tarballs must match the cohort and resolve workspace protocols", () => {
  const directory = mkdtempSync(join(tmpdir(), "release-archives-"));
  const transcripts = packages.find((pkg) => pkg.name === "@mitome/transcripts")!;
  const contents = join(directory, "contents");
  const archives = join(directory, "archives");
  mkdirSync(join(contents, "package"), { recursive: true });
  mkdirSync(archives);
  const pack = (version: string, effect: string): void => {
    writeFileSync(
      join(contents, "package/package.json"),
      JSON.stringify({ name: transcripts.name, version, dependencies: { effect } }),
    );
    execFileSync("tar", ["-czf", join(archives, transcripts.archive), "-C", contents, "package"]);
  };
  try {
    pack(transcripts.version, "1.0.0");
    expect(() => checkArchives([transcripts], archives)).not.toThrow();
    pack("9.9.9", "1.0.0");
    expect(() => checkArchives([transcripts], archives)).toThrow(assert.AssertionError);
    pack(transcripts.version, "catalog:");
    expect(() => checkArchives([transcripts], archives)).toThrow("retains workspace protocols");
    pack(transcripts.version, "1.0.0");
    writeFileSync(join(archives, "unexpected.tgz"), "unexpected");
    expect(() => checkArchives([transcripts], archives)).toThrow(assert.AssertionError);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the CLI tarball must contain what the mitome launcher runs", () => {
  const directory = mkdtempSync(join(tmpdir(), "release-archives-"));
  const cli = packages.find((pkg) => pkg.name === "@mitome/cli")!;
  const contents = join(directory, "contents");
  const archives = join(directory, "archives");
  mkdirSync(join(contents, "package/scripts"), { recursive: true });
  mkdirSync(join(contents, "package/dist"), { recursive: true });
  mkdirSync(archives);
  writeFileSync(
    join(contents, "package/package.json"),
    JSON.stringify({ name: cli.name, version: cli.version }),
  );
  const pack = (): void => {
    execFileSync("tar", ["-czf", join(archives, cli.archive), "-C", contents, "package"]);
  };
  try {
    for (const file of ["scripts/mitome.mjs", "scripts/bunfig.toml", "dist/shell.js"]) {
      pack();
      expect(() => checkArchives([cli], archives)).toThrow(`missing ${file}`);
      writeFileSync(join(contents, "package", file), "fixture");
    }
    pack();
    expect(() => checkArchives([cli], archives)).not.toThrow();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("publishing rejects a source that differs from npm's GitHub provenance before reading artifacts", () => {
  const result = spawnSync(
    "node",
    ["scripts/release.ts", "publish", "/nonexistent-release-artifacts"],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, GITHUB_SHA: "0".repeat(40) },
    },
  );
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Publishing source must match GITHUB_SHA for npm provenance");
});

test("the uploader's Node entry point works without installing dependencies", () => {
  // A checkout of only what the uploader reads, with no node_modules in reach.
  const directory = mkdtempSync(join(tmpdir(), "release-uploader-"));
  try {
    const files = [
      "scripts/release.ts",
      ".changeset/config.json",
      ...packages.map((pkg) => join(relative(root, pkg.directory), "package.json")),
    ];
    for (const file of files) {
      mkdirSync(dirname(join(directory, file)), { recursive: true });
      cpSync(join(root, file), join(directory, file));
    }
    // `version` reads HEAD; the commit sets its own identity and skips this machine's signing
    // and hooks.
    const settings = [
      "user.name=release-test",
      "user.email=release-test@example.invalid",
      "commit.gpgsign=false",
      "core.hooksPath=/dev/null",
    ].flatMap((setting) => ["-c", setting]);
    // Under a hook or `git rebase --exec` git exports GIT_DIR and GIT_WORK_TREE. Inherited, they
    // would aim this fixture's `git init` and commit at the repository that runs the tests.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
    );
    execFileSync("git", ["init", "-q"], { cwd: directory, env });
    execFileSync("git", [...settings, "commit", "-q", "--allow-empty", "-m", "fixture"], {
      cwd: directory,
      env,
    });
    expect(
      execFileSync("node", ["scripts/release.ts", "version"], {
        cwd: directory,
        encoding: "utf8",
        env,
      }).trim(),
    ).toBe(packages[0]!.version);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
