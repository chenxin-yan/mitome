// @module-tag dist
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "@effect/vitest";

const packageDirectory = fileURLToPath(new URL("../..", import.meta.url));
const tsc = join(
  dirname(createRequire(import.meta.url).resolve("typescript/package.json")),
  "bin",
  "tsc",
);

// A consumer module importing the built package, as an author publishing an Agent would, the layer
// under an Agent from its own subpath, and an id the package brands.
const consumer = `import { Agent, TranscriptId } from "@mitome/core";
import { Session } from "@mitome/core/kernel";
export const basic = Agent.make({});
export const brief = Agent.make({ ...basic, instructions: "Be brief." });
export const raw = Session.make;
export const saved = TranscriptId.make("saved");
`;

// Helpers generic in the Agent they open or configure. A declaration names a type of one of the
// package's namespaces through the module's own import of it and by the file's path otherwise, so
// this module imports only what such a helper needs.
const helpers = `import { Agent, Mitome, Session } from "@mitome/core";
export const openRecord = <C extends Agent.Config>(agent: Agent.Agent<C>) => Session.make(agent);
export const openAny = <Ag extends Agent.Any>(agent: Ag) => Session.make(agent);
export const configure = <Ag extends Agent.Agent>(agent: Ag) => Mitome.make({ agent });
`;

// A module of a second package, which sees the consumer only through its emitted declarations.
const dependent = `import { basic } from "./out/consumer.js";
import { configure, openAny, openRecord } from "./out/helpers.js";
export const opened = [openRecord(basic), openAny(basic)];
export const configured = configure;
`;

const tsconfig = {
  compilerOptions: {
    declaration: true,
    emitDeclarationOnly: true,
    outDir: "out",
    module: "NodeNext",
    moduleResolution: "NodeNext",
    target: "ES2022",
    strict: true,
    exactOptionalPropertyTypes: true,
    skipLibCheck: true,
    types: [],
  },
  files: ["consumer.ts", "helpers.ts"],
};

// tsc prints diagnostics on stdout, which the rejection's own message leaves out.
const compile = (project: string) =>
  promisify(execFile)(process.execPath, [tsc, "-p", project]).catch(
    (error: { readonly stdout: string; readonly stderr: string }) => {
      throw new Error(`tsc failed:\n${error.stdout}${error.stderr}`);
    },
  );

describe("declarations of a consumer of the built package", () => {
  it("name the types of an Agent without a program and of helpers generic in an Agent", async () => {
    const directory = await mkdtemp(join(tmpdir(), "mitome-consumer-"));
    try {
      await mkdir(join(directory, "node_modules", "@mitome"), { recursive: true });
      await symlink(
        packageDirectory,
        join(directory, "node_modules", "@mitome", "core"),
        "junction",
      );
      // A consumer has Effect installed beside the package, and its declarations name it.
      await symlink(
        dirname(createRequire(import.meta.url).resolve("effect/package.json")),
        join(directory, "node_modules", "effect"),
        "junction",
      );
      await writeFile(join(directory, "consumer.ts"), consumer);
      await writeFile(join(directory, "helpers.ts"), helpers);
      await writeFile(join(directory, "tsconfig.json"), JSON.stringify(tsconfig));
      await compile(directory);
      const declarations = await readFile(join(directory, "out", "consumer.d.ts"), "utf8");
      expect(declarations).toContain("export declare const brief");
      expect(declarations).toContain("export declare const saved");
      // A path into the package's files is one no other package can resolve.
      expect(await readFile(join(directory, "out", "helpers.d.ts"), "utf8")).not.toContain(
        "/dist/",
      );
      // Checked with the declarations themselves, so a type they name that the package does not
      // export is an error and not silently `any`.
      await writeFile(join(directory, "dependent.ts"), dependent);
      await writeFile(
        join(directory, "tsconfig.dependent.json"),
        JSON.stringify({
          compilerOptions: { ...tsconfig.compilerOptions, noEmit: true, skipLibCheck: false },
          files: ["dependent.ts"],
        }),
      );
      await compile(join(directory, "tsconfig.dependent.json"));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);
});
