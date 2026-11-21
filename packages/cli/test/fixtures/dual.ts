// A Provider with both sign-in methods, beside one with none. MITOME_FIXTURE_DUAL names the method
// its credential is ready by, if any; signing in or out records the method.
import { Effect } from "effect";
import { Agent, Mitome, Provider } from "@mitome/core";
import { echoModel, scripted } from "./config/config.ts";
import { record } from "./record.ts";

const method = (name: Provider.Method): Provider.SignInMethod => ({
  name,
  label: `By ${name}`,
  signIn: Effect.sync(() => record(`dual:login:${name}`)),
  signOut: Effect.sync(() => record(`dual:logout:${name}`)),
});

const dual = Provider.make("dual", {
  modelIds: [],
  credential: Effect.sync(() => {
    const ready = process.env.MITOME_FIXTURE_DUAL;
    return ready === "apiKey" || ready === "oauth"
      ? { ready: true, method: ready }
      : { ready: false };
  }),
  provision: () => echoModel("dual"),
  methods: [method("apiKey"), method("oauth")],
});

export const config = Mitome.make({ agent: Agent.make({}), providers: [scripted, dual] });
