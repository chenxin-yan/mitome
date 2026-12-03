import { Context } from "effect";
import type { Effect } from "effect";

/**
 * How a sign-in talks to the person signing in: it shows a line, or asks one question and reads
 * the answer. A Host supplies it, as it supplies the `Approver`; the terminal supplies its console.
 */
export class Interaction extends Context.Service<
  Interaction,
  {
    /** Shows one line. */
    readonly show: (line: string) => Effect.Effect<void>;
    /**
     * Asks `question` and reads the answer, not shown as it is typed when `hidden`; `undefined`
     * once the person can answer no more.
     */
    readonly ask: (
      question: string,
      options?: { readonly hidden?: boolean },
    ) => Effect.Effect<string | undefined, Error>;
  }
>()("mitome/Interaction") {}
