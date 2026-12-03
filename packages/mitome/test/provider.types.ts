import { Effect, Layer } from "effect";
import type { Types } from "effect";
import { LanguageModel } from "effect/ai";
import { Provider } from "../src/index.js";

// SAFETY: this compile-only fixture never executes the LanguageModel service.
const layer = Layer.succeed(LanguageModel.LanguageModel, {} as LanguageModel.LanguageModel);
const alpha = Provider.make("alpha", {
  modelIds: ["known", "other"] as const,
  provision: () => layer,
});

// @ts-expect-error Provider ids must be non-empty.
Provider.make("", { modelIds: [], provision: () => layer });
// @ts-expect-error Provider ids cannot contain the Model separator.
Provider.make("invalid/id", { modelIds: [], provision: () => layer });

const known: Provider.QualifiedModelId<typeof alpha> = "alpha/known";
const arbitrary: Provider.QualifiedModelId<typeof alpha> = "alpha/private/fine-tune";
void known;
void arbitrary;

// Model metadata is a record of context windows.
const metadata: [
  Types.Equals<Provider.ModelMetadata, { readonly contextWindow: number }>,
  Types.Equals<
    Provider.ModelMetadataMap,
    { readonly [modelId: string]: { readonly contextWindow: number } }
  >,
] = [true, true];
void metadata;

// One list names the methods; a credential is never reported as `device`, which gets `oauth`'s.
const method: [
  Types.Equals<Provider.Method, (typeof Provider.methodNames)[number]>,
  Types.Equals<Provider.Method, "apiKey" | "oauth" | "device">,
  Types.Equals<NonNullable<Provider.CredentialStatus["method"]>, "apiKey" | "oauth">,
] = [true, true, true];
void method;
// @ts-expect-error A credential is kept by `apiKey` or `oauth`.
const deviceCredential: Provider.CredentialStatus = { ready: true, method: "device" };
void deviceCredential;
// A method that another method signs out of has no `signOut`; every method has a label.
const device: Provider.SignInMethod = { name: "device", label: "Device code", signIn: Effect.void };
// @ts-expect-error A menu shows each method by its label.
const unlabelled: Provider.SignInMethod = { name: "oauth", signIn: Effect.void };
void device;
void unlabelled;
