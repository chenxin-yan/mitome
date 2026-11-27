import {
  Clock,
  Effect,
  Exit,
  FileSystem,
  Path,
  PlatformError,
  Predicate,
  Schema,
  Scope,
} from "effect";
import type { AbsolutePath } from "@mitome/core/internal";

/** A credential file's contents: any JSON, whose shape belongs to whoever reads it. */
const Stored = Schema.fromJsonString(Schema.Json);
type Stored = Schema.Json;

export class CredentialStoreError extends Schema.TaggedError<
  CredentialStoreError,
  { readonly brand: unique symbol }
>()("CredentialStoreError", {
  message: Schema.String,
  code: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {}

const lockTimeout = 30_000;

/** Fails as a storage error carrying what the operating system reported, as the platform's cause. */
const attempt = <A, R>(
  operation: Effect.Effect<A, PlatformError.PlatformError, R>,
): Effect.Effect<A, CredentialStoreError, R> =>
  Effect.mapError(operation, (error) => {
    const cause = error.cause ?? error;
    // The cause is unknown: building the error from it must never throw, or the failure
    // would become a defect.
    const message = Predicate.hasProperty(cause, "message") ? cause.message : undefined;
    const code = Predicate.hasProperty(cause, "code") ? cause.code : undefined;
    return new CredentialStoreError({
      message: Predicate.isString(message) ? message : "Credential storage failed",
      code: Predicate.isString(code) ? code : undefined,
      cause,
    });
  });

/** Makes the directory that holds `file`, private to its owner when this call made it. */
export const ensureDirectory = Effect.fnUntraced(function* (
  file: AbsolutePath,
): Effect.fn.Return<void, CredentialStoreError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.dirname(file);
  // Made without `recursive`, so that succeeding means this call made it and no other process did.
  const make = Effect.as(fs.makeDirectory(directory, { mode: 0o700 }), true);
  const created = yield* attempt(
    make.pipe(
      Effect.catchReason("PlatformError", "NotFound", () =>
        Effect.andThen(
          fs.makeDirectory(path.dirname(directory), { recursive: true, mode: 0o700 }),
          make,
        ),
      ),
      // Already there: `recursive` accepts a directory and still refuses a file.
      Effect.catchReason("PlatformError", "AlreadyExists", () =>
        Effect.as(fs.makeDirectory(directory, { recursive: true, mode: 0o700 }), false),
      ),
    ),
  );
  // An existing directory keeps its mode: the Configuration may name a file in a shared one.
  if (created) {
    yield* attempt(fs.chmod(directory, 0o700));
  }
});

/**
 * Creates the lock file at `path`, waiting while another holder has it. Only the waits between
 * attempts are interruptible (through `restore`): an attempt always finishes, so a lock it creates
 * is always returned to be released.
 */
const acquireLock = (
  fs: FileSystem.FileSystem,
  path: string,
  restore: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>,
  startedAt: number,
): Effect.Effect<FileSystem.File, CredentialStoreError, Scope.Scope> =>
  fs.open(path, { flag: "wx", mode: 0o600 }).pipe(
    Effect.catchReason(
      "PlatformError",
      "AlreadyExists",
      () =>
        Effect.flatMap(Clock.currentTimeMillis, (now) =>
          now - startedAt >= lockTimeout
            ? Effect.fail(
                new CredentialStoreError({
                  message: `Credential storage lock timed out: ${path}. If no other process is authenticating, delete ${path} and retry.`,
                }),
              )
            : Effect.andThen(restore(Effect.sleep(10)), acquireLock(fs, path, restore, startedAt)),
        ),
      (_, error) => attempt(Effect.fail(error)),
    ),
  );

/**
 * Runs `use` while holding the lock file at `path`, created exclusively, so a token exchange
 * inside it cannot race another process that takes the same lock. Waiting for the lock and `use`
 * stay interruptible.
 */
export const withLock = <A, E, R>(
  path: string,
  use: Effect.Effect<A, E, R>,
): Effect.Effect<A, CredentialStoreError | E, R | FileSystem.FileSystem> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      // The lock's own Scope, closed below, so its handle is closed after the unlink.
      const lock = yield* Scope.make();
      const startedAt = yield* Clock.currentTimeMillis;
      yield* Scope.provide(acquireLock(fs, path, restore, startedAt), lock);
      return yield* restore(use).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            // Unlink before close so a close failure cannot leave the lock behind.
            // Cleanup failures are ignored so they never replace the transaction's cause.
            yield* Effect.ignore(attempt(fs.remove(path)));
            yield* Effect.ignoreCause(Scope.close(lock, Exit.void));
          }),
        ),
      );
    }),
  );

/** The JSON `path` holds; `undefined` before anything was stored. */
const readStored = Effect.fnUntraced(function* (
  path: string,
): Effect.fn.Return<Stored | undefined, CredentialStoreError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* attempt(
    // Absent storage is the pre-login state, not a failure.
    Effect.catchReason(
      fs.readFileString(path),
      "PlatformError",
      "NotFound",
      () => Effect.undefined,
    ),
  );
  if (text === undefined) {
    return undefined;
  }
  // Every write reads first, so an unreadable file would otherwise block re-authentication
  // with a bare SyntaxError naming neither the file nor the way out.
  const corrupted = new CredentialStoreError({
    message: `Credential storage at ${path} is corrupted; delete it and authenticate again.`,
  });
  return yield* Schema.decodeEffect(Stored)(text).pipe(Effect.mapError(() => corrupted));
});

/** Replaces the file at `path` with `contents`, readable by the owner only, through `temporary`. */
export const writePrivateFile = Effect.fnUntraced(function* (
  path: AbsolutePath,
  temporary: string,
  contents: string,
): Effect.fn.Return<void, CredentialStoreError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  // Removal covers the write, sync and close too: a failure there must not strand a plaintext copy.
  yield* Effect.gen(function* () {
    const write = Effect.gen(function* () {
      const handle = yield* attempt(fs.open(temporary, { flag: "wx", mode: 0o600 }));
      // Set after the exclusive create, since the umask may have narrowed the mode it was
      // created with.
      yield* attempt(fs.chmod(temporary, 0o600));
      yield* attempt(handle.writeAll(new TextEncoder().encode(contents)));
      yield* attempt(handle.sync);
    });
    yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const staged = yield* Scope.make();
        const written = yield* Effect.exit(restore(Scope.provide(write, staged)));
        // The platform closes a file as a defect; here a failure to close is a storage failure
        // like any other, and must stop the rename.
        const closed = yield* Effect.exit(
          attempt(
            Effect.catchDefect(Scope.close(staged, Exit.void), (defect) =>
              PlatformError.isPlatformError(defect) ? Effect.fail(defect) : Effect.die(defect),
            ),
          ),
        );
        yield* written;
        yield* closed;
      }),
    );
    yield* attempt(fs.rename(temporary, path));
  }).pipe(Effect.ensuring(Effect.ignore(attempt(fs.remove(temporary, { force: true })))));
});

const writeStored = Effect.fnUntraced(function* (file: AbsolutePath, contents: Stored) {
  const path = yield* Path.Path;
  return yield* writePrivateFile(
    file,
    // Staged beside it, so the rename that replaces it stays on one file system.
    path.join(path.dirname(file), `.${path.basename(file)}-${process.pid}-${crypto.randomUUID()}`),
    `${JSON.stringify(contents)}\n`,
  );
});

/** Reads the credential file `file`, unvalidated; `undefined` before login. */
export const readCredential = (
  file: AbsolutePath,
): Effect.Effect<Stored | undefined, CredentialStoreError, FileSystem.FileSystem> =>
  readStored(file);

/**
 * Runs `update` as a locked transaction over the credential file `file`, so a token exchange can
 * happen inside the lock without racing another Mitome process. The lock is Mitome's own, under a
 * name the program that also writes the file does not use, so that program's leftover lock files
 * never block it. A replacement of `undefined` removes the file; returning the current contents
 * itself writes nothing. The result is written only while the file still holds what `update` was
 * given: a sign-in or sign-out made meanwhile by a program that does not take this lock stays.
 * `update` and the write of its result are uninterruptible, so a token exchange sent from `update`
 * is always written; `update` marks what may be interrupted before it sends one.
 */
export const modifyCredential = Effect.fnUntraced(function* <A, E, R>(
  file: AbsolutePath,
  update: (current: Stored | undefined) => Effect.Effect<readonly [Stored | undefined, A], E, R>,
): Effect.fn.Return<A, CredentialStoreError | E, R | FileSystem.FileSystem | Path.Path> {
  yield* ensureDirectory(file);
  const fs = yield* FileSystem.FileSystem;
  return yield* withLock(
    `${file}.mitome-lock`,
    Effect.gen(function* () {
      const current = yield* readStored(file);
      return yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const [next, value] = yield* update(current);
          if (next === current) {
            return value;
          }
          // shortcut: the check and the write below are not atomic with Codex's own lock, an OS
          // lock Node cannot take without native code, so a sign-in landing between them is
          // overwritten; take that lock when the runtime can.
          const latest = yield* readStored(file);
          if (JSON.stringify(latest) !== JSON.stringify(current)) {
            return value;
          }
          if (next === undefined) {
            yield* attempt(fs.remove(file, { force: true }));
          } else {
            yield* writeStored(file, next);
          }
          return value;
        }),
      );
    }),
  );
});
