# What is saved, and what resumes: Mitome, pi and Pi Durable

Status: research for after the MVP. Nothing here is decided or built. Durable execution is issue #170.

Sources, all read locally in `.agent-sources/pi-mono` at `cdf740625` (2026-11-27, packages at 1.7.0):

- pi coding agent: `packages/coding-agent/src/core/session-manager.ts` (`_persist`, `_hasConversation`),
  `packages/coding-agent/src/core/agent-session.ts` (the `message_end` handler),
  `packages/agent/src/agent.ts` (`continue`), `packages/ai/src/api/transform-messages.ts`.
- Pi Durable: `packages/durable/README.md` ("Concepts", "Persist and Resume", "Failures and Recovery",
  "Tools") and `packages/durable/docs/spec.md` sections 1, 5.2 and 8.4.
- Effect: `packages/effect/src/workflow/Activity.ts` (module header only).
- Mitome: a run on `feat/native-session` (`ee5c40d9`), script `/tmp/walk/217-q.ts`.

Not run: pi and Pi Durable were read, not executed.

## The question

Mitome saves one Entry per completed Step. Is "the Step" our unit of persistence, with resuming
inside a Turn left for later? Yes. The table shows where the two pi products sit.

## Side by side

|                               | Mitome today                                                                                   | pi (coding agent)                                                                                           | Pi Durable                                                                                                 |
| ----------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Unit saved                    | One Entry per completed Step: the staged Messages, the reply and all its Tool results together | One line per finished Message: user, assistant, each Tool result                                            | One atomic commit per change: an entry, a task checkpoint, documents                                       |
| User message saved            | With Step 1's Entry. A crash in Step 1 loses it                                                | When it is sent, before the first reply exists                                                              | When it is submitted, before any Model call, with an optional `requestId` so a retry is not a second input |
| Saved before a Tool runs      | Nothing                                                                                        | The assistant Message that asked for it                                                                     | The assistant entry and the Tool call's intent (arguments and replay policy)                               |
| Tool cut off by a crash       | No trace. The conversation ends at the previous Step                                           | The call is on disk with no result. The next request gives it a made-up failed result, "No result provided" | Runs again only if declared `replay: "safe"`. Otherwise the Model gets an `interrupted` error result       |
| Model call cut off            | No trace                                                                                       | No trace (a reply is saved when it ends)                                                                    | Counts as a failed attempt and is retried with backoff. The partial answer is kept as an aborted entry     |
| Who continues after a restart | Nobody. The conversation waits for the next input                                              | Nobody. The person reopens the session and says continue                                                    | `harness.resume()` restarts every unfinished task from its last checkpoint                                 |
| A crash that repeats          | Not applicable                                                                                 | Not applicable                                                                                              | Counted. After `restartLimit` (default 5) the work ends with an error instead of running again             |
| Default store                 | Memory. A store is opt-in                                                                      | A JSONL file per session                                                                                    | Whatever the host opens: memory, SQLite, JSONL, IndexedDB                                                  |

Mitome's unit is coarser than pi's (a Step, not a Message). The gain is that saved history never
holds a Tool Call without its result, so no repair is needed when it is read back. The cost is the
user message and a finished reply are lost when the crash comes before the Step's save.

## How Pi Durable gets from "saved" to "resumed"

Five mechanisms, each small.

1. **Write down what you are about to do, then do it, then write down what happened.** The spec
   calls it the effect sandwich: commit intent, perform the effect, commit the outcome. Reopening
   in the intent phase means the effect may or may not have happened.
2. **Each Tool says whether running it twice is harmless.** `replay: "safe"` reruns it. Anything else
   is not rerun: the Model is told the call was interrupted and decides what to do.
3. **A Tool can make its own effect safe to repeat.** `api.memo(key, value)` stores a value once
   (first writer wins), so a rerun finds the same idempotency key it used the first time.
4. **Work is a task with checkpoints.** A generation and each Tool call are tasks. A task continues
   from its last checkpoint, and a phase reruns from its top.
5. **Crash loops end.** Restarts are counted per task, and the count stops the work.

Their own summary: "Conversations, model turns, tool calls, and your own state are committed to
storage before anything is shown."

## What Mitome would add to resume inside a Turn

The current design does not block any of this. An Entry per Step is already the checkpoint between
Steps. What is missing sits inside a Step and around a Turn:

| Missing piece                                                   | Why                                                                    |
| --------------------------------------------------------------- | ---------------------------------------------------------------------- |
| A record of a Tool Call's intent, saved before the handler runs | Without it a restart cannot tell "never ran" from "ran, result lost"   |
| A per-Tool statement of whether a rerun is safe                 | Decides between rerun and stop                                         |
| The input saved as accepted work, with an identity              | So a restart knows a Turn was owed, and a retry is not a second Turn   |
| Something that restarts the work                                | A Host with a store; an embedded Session lives and dies with its Scope |
| A bound on restarts                                             | So a crashing Tool does not loop forever                               |

One deliberate difference is already written in #170. For a Tool whose outcome is unknown and whose
rerun is not safe, Pi Durable tells the Model "interrupted" and carries on. #170 chose to stop new
work on that conversation until someone or a configured check settles what happened. That is the
same idea as today's fence, extended to Tools.

Effect ships `effect/workflow` (unstable). Its `Activity` is "an Effect with a stable name and
schemas for its success and error values" that the engine can "execute, store its result, or replay
that result". That is mechanism 1 as a library, and a candidate building block. Only the module
header was read.

## Found on the way

- #170's title and first section still say a Turn commits once, after its program succeeds
  ("whole-Turn commits"). ADR-0066 replaced that with one commit per Step. The issue needs that
  correction before it is used as a brief.
- A cheap step short of resume: save the user message when the Turn starts instead of with Step 1.
  pi made that change for the same reason ("keeps the prompt on disk if the first turn never
  completes"). It would make a Turn's first Entry hold only the input.
