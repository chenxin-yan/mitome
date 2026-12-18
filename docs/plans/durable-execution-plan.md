# Durable execution: plan

Status: proposal, 2026-11-29. Nothing here is built or decided beyond the owner's direction below.
Research behind it: [step durability in Mitome, pi and Pi Durable](../research/step-durability-pi.md).
Design issue: #170. Prototype: #235.

## Direction (owner)

- Resume is wanted after the MVP, as an opt-in: a small seam in the kernel and a package that uses
  it. Persistence is never the default.
- Unstable Effect packages are acceptable, so `effect/workflow` is the first candidate engine.
- The MVP stack does not change for this. One small item is already on the after-MVP list: save the
  input when the Turn starts.

## Where we are

A Turn commits one Entry per completed Step. With a Configuration that provides `Transcripts`
(`@mitome/transcripts`), the conversation is there after a crash up to the last finished Step, and
nothing continues it; without one, history lives in memory and ends with the process. A Step in flight leaves no trace, though its Tools may
have run.

## Target shape

| Piece                                                                                                                                                      | Where                                       | Note                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------- |
| Save the input when the Turn starts                                                                                                                        | kernel                                      | Only the Session orders saves                                          |
| One service, shaped like `Approver`, through which a Step runs its Model call and each Tool Call, each under a stable name. The default does nothing extra | kernel                                      | The kernel does not import `effect/workflow`                           |
| "Safe to run twice" per Tool                                                                                                                               | nothing new                                 | `effect/ai` has `Tool.Idempotent`, `Tool.Readonly`, `Tool.Destructive` |
| A Layer for that service that runs each call as an `effect/workflow` `Activity`, so a finished one is not run again                                        | opt-in package, given through `provide`     | Brings the engine and a SQL store                                      |
| `resume`, a bound on restarts, the input kept as accepted work                                                                                             | the same package                            |                                                                        |
| Calling `resume` at start                                                                                                                                  | a long-running Host (a server, a chat Host) | An embedded Session lives and dies with its Scope                      |

Resume for the default `loop` is "settle the Step that was in flight, then run `loop` again on the
stored history": the history is the state, so the program is not replayed from its top. A custom
`program` stops and asks after a crash unless it opts in (#170 already says this).

For a Tool that is not safe to run twice and whose outcome is unknown, #170 chose to stop new work
on that conversation until it is settled. Pi Durable tells the Model "interrupted" and carries on.
The plan keeps #170's choice unless the prototype shows a reason to revisit it.

## Step 0: a prototype, before any design is written down

Throwaway code on top of the MVP stack, with a scripted Model. It answers:

1. Does resume from history work when each `Activity` is named by the position it builds on and
   each Tool Call by its id?
2. What does the engine do with an `Activity` that was cut off mid-run, and can a Tool that is not
   `Tool.Idempotent` be kept from running again?
3. Does the single-process engine (`SingleRunner` and `ClusterWorkflowEngine` over SQLite) run
   under Bun and Node, what does it cost in dependencies and start time, and is the failed-COMMIT
   problem #170 recorded on Effect rc.117 gone in 4.1? A database transaction is never held across a
   Model call or an Approval wait.
4. Does `DurableDeferred` carry an Approval that is answered after a restart?
5. The engine keeps its own tables and the Transcript keeps the conversation. Which one is the truth
   for what, and can they disagree after a crash between the two writes?

If `effect/workflow` fails these, the fallback for stages 2 and 3 is our own record of a Tool
Call's intent and outcome through two optional operations on the store contract, and stage 4 waits.

## Stages after the prototype

Each is useful alone and is its own pull request on top of the merged MVP.

1. **Save the input at Turn start.** A crash in Step 1 then keeps what the person typed.
2. **Resume between Steps.** A mark that a Turn is unfinished, and `resume` runs the default `loop`
   again. Covers a crash that fell between two Steps.
3. **Resume inside a Step.** The kernel service, Activities for the Model call and each Tool Call,
   the rule for a Tool that is not safe to run twice, and a bound on restarts.
4. **Waiting across restarts.** An Approval answered tomorrow, schedules, sleeping until a time.

## Order among other work

The owner's targets are a coding agent first, then an always-on personal agent. pi, the coding agent
being replaced, has no resume either. So the order after the MVP is streaming, coding
Tools, a Host that speaks the Agent Client Protocol over stdio, then a chat Host. Durable execution
is opt-in beside that order: stage 1 can go in at any time, the prototype can run in parallel, and
stages 2 to 4 land before or with the chat Host, where a process that runs for days makes them
matter.

## Tracking

No new umbrella issue. The work already has issues, written before the redesign:

| Issue                        | What it says                                                                                               | What it needs                                                                                                                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| #170                         | Design: durable history and execution recovery                                                             | Corrected for per-Step commits on 2026-11-29. Becomes the home of this plan and of the prototype's answers                                                               |
| #186                         | Commit and reopen Transcripts in the new store                                                             | Largely covered by #232 (`@mitome/transcripts`); check and close or narrow once it merges                                                                                |
| #188                         | Recover controlled Steps and local Tool outcomes                                                           | Stages 2 and 3; rewrite after the prototype                                                                                                                              |
| #187, #189, #190, #192, #203 | HTTP submission, durable control from the terminal, reconciliation, budgets, machine-failure qualification | Later; they lean on stages 2 to 4                                                                                                                                        |
| #174                         | The roadmap                                                                                                | Its "Effect-native architecture" section predates the redesign (it rules out an Extension framework and says a Turn commits once) and needs the same correction #170 got |

A decision record (the next ADR number) is written once the prototype has answered step 0, not
before.
