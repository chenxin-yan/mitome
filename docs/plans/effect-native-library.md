# Library plan

What comes after the MVP, in order, and the rules that work must keep. The [MVP plan](mvp-plan.md) says what is built. [Roadmap #174](https://github.com/chenxin-yan/mitome/issues/174) tracks delivery, and each open design question has its own issue.

## What Mitome is

Mitome is a TypeScript library for defining an Agent and running it, and a set of Hosts that connect that Agent to people and programs. An Agent is data that a Configuration runs ([ADR-0058](../adr/0058-describe-an-agent-as-data-and-run-it-through-a-configuration.md)), its program is an ordinary Effect function ([ADR-0057](../adr/0057-use-effect-native-functions-and-optional-host-composition.md)), and a Host is a function from a Configuration to a program ([ADR-0069](../adr/0069-make-a-host-a-function-and-mitome-a-launcher.md)). It ships as one package with subpaths, plus packages for outside dependencies ([ADR-0061](../adr/0061-ship-one-package-and-gate-what-enters-its-core.md)).

The library comes first. The command line is one Host among several, and the terminal UI is parked: it may return later as an optional Host.

## What is built

Everything in the [MVP plan](mvp-plan.md): Sessions, Turns and Steps; Agents, Extensions, Commands and Configurations; the Providers; the `mitome` command line; `mitome init` and `npm create mitome`; and a History tree kept in memory or in files ([ADR-0066](../adr/0066-keep-history-as-a-tree-of-steps.md)).

## What comes next

In this order, each building on the one before:

1. **Streaming.** A Step shows the Model's output as it arrives, and what is saved does not change ([ADR-0062](../adr/0062-stream-for-display-only.md), [#237](https://github.com/chenxin-yan/mitome/issues/237)). The Extension fields `context` and `events` arrive with it ([ADR-0058](../adr/0058-describe-an-agent-as-data-and-run-it-through-a-configuration.md)).
2. **Coding Tools.** A first-party Extension with the Tools a coding Agent needs, as a subpath of `@mitome/core` ([#238](https://github.com/chenxin-yan/mitome/issues/238)). It settles who supplies the file system to a first-party piece, and `@mitome/transcripts` then moves into the core package the same way ([ADR-0061](../adr/0061-ship-one-package-and-gate-what-enters-its-core.md)).
3. **A Host for the Agent Client Protocol over stdio**, so that an editor, or a tool such as T3 Code, drives the Agent ([ADR-0057](../adr/0057-use-effect-native-functions-and-optional-host-composition.md), [#239](https://github.com/chenxin-yan/mitome/issues/239)).
4. **A chat Host**: a Host that keeps running and that a person talks to over days ([#240](https://github.com/chenxin-yan/mitome/issues/240)). It follows the rules for Hosts that keep running, below.

Beside that order, each when it is ready:

- **Durable execution**, opt-in: the [durable execution plan](durable-execution-plan.md), design issue [#170](https://github.com/chenxin-yan/mitome/issues/170) and prototype [#235](https://github.com/chenxin-yan/mitome/issues/235). Saving the input when a Turn starts can land at any time; continuing a Turn after a restart lands before or with the chat Host.
- **Compaction**: [#168](https://github.com/chenxin-yan/mitome/issues/168), then [#169](https://github.com/chenxin-yan/mitome/issues/169), once #170 has settled the store.
- **Skills**: [#172](https://github.com/chenxin-yan/mitome/issues/172); research in [skills-compatibility.md](../research/skills-compatibility.md).
- **Steering, Follow-ups and limits**: [#171](https://github.com/chenxin-yan/mitome/issues/171), which owns the queue and control protocol; the earlier draft below has the detail.
- **Delegation**: [#173](https://github.com/chenxin-yan/mitome/issues/173).
- **Tools described by a raw JSON Schema**, such as an MCP server's: [#199](https://github.com/chenxin-yan/mitome/issues/199).
- **Tools a Provider runs itself**, behind a Provider capability grant: [#200](https://github.com/chenxin-yan/mitome/issues/200).

Issues written before ADR-0058 describe an earlier design in places. Where one disagrees with an ADR, the ADR holds.

## Release gates

The MVP stack is a merge milestone, and nothing is published from it. The first public release is the coding agent: streaming, the coding Tools and the Host for the Agent Client Protocol, with the owner using it for real work in place of pi. The full replacement of the owner's setup still includes durable recovery, navigating the History tree, Compaction, Skills, controls such as Steering, Follow-ups and limits, Delegation ([ADR-0057](../adr/0057-use-effect-native-functions-and-optional-host-composition.md)) and the terminal UI, and [#174](https://github.com/chenxin-yan/mitome/issues/174) tracks their delivery; none of them gates the first release, and each ships when it is ready.

## Rules later work keeps

These are decided and recorded nowhere else.

### Runtimes

The library, and first-party durable storage once it exists, run on Node 24 or newer and on Bun. The command line runs on Bun ([ADR-0064](../adr/0064-build-with-vite-plus-on-pnpm-and-keep-bun-for-the-cli.md)). Check the lowest supported version on each runtime before claiming it, and test each supported runtime on each platform it claims, on that platform.

### Hosts that keep running

A Host that serves more than one Turn (the chat Host, a server, a Channel) keeps these rules:

- Shared infrastructure is acquired once for the application. If starting fails, what was acquired is released.
- Once started, a Host that fails is reported and the other Hosts keep running. Nothing restarts it silently.
- A failure of shared infrastructure is not the failure of one Host.
- Shutting down stops accepting work first, then cancels running work and waits for it, then releases resources. A deadline does not skip cleanup that must run. Only the command line exits the process; a Host inside an application never does ([ADR-0050](../adr/0050-discriminate-hosts-by-kind.md)).
- Accepted work belongs to the application, not to a connection: a disconnect ends only that client's view, and only an explicit cancel stops the work ([ADR-0056](../adr/0056-separate-history-compaction-and-execution-recovery.md)).
- A Session the application owns stays open while idle, until it is closed on purpose or the application stops. It is not closed when its last client leaves.
- A Host sends an Agent program's typed result over a wire only through a Schema the author declares. Nothing is serialized by default.

### Limits

Owner-selected defaults for Follow-ups and Steering (#171), each configurable. Size is the byte length of the encoded input, not its character count:

- 1 MiB for one submitted input, a queued Follow-up included.
- 8 MiB of pending Follow-up input per Transcript.
- 64 KiB for one Steering input, and 1 MiB of pending Steering input per Transcript.

Input over a limit is refused, never cut short. The count limits are in #171. One more, for Delegation (#173): at most four application-owned jobs per application that are accepted and not yet settled. A Turn has no default limit on Model calls or Tool Calls; the 64 and 256 that #171 lists were withdrawn ([turn-limit-defaults.md](../research/turn-limit-defaults.md)).

### Skills

#### Selected compatibility profile

#172 records the profile: names, encoding, YAML and shallow collections. Its default limits, each configurable (1 KiB is 1,024 bytes):

| What                                       | Default limit                   |
| ------------------------------------------ | ------------------------------- |
| One `SKILL.md`                             | 256 KiB                         |
| Its frontmatter                            | 32 KiB                          |
| One catalog load                           | 256 Skills, 8 MiB read in total |
| Entries looked at in one catalog load      | 10,000                          |
| One resource file a Skill reads            | 8 MiB                           |
| Resources read across all Skills in a Turn | 128 files, 32 MiB kept in total |

A Skill that fails its checks counts toward these limits. Going over a limit fails that load or read where the person can see it. Nothing is cut short, and a catalog that worked is not replaced by part of a new one.

## Deferred

Not planned now, and not rejected: workers spread over several machines; undoing changes to workspace files, or a workspace per Branch; running a Step's Tool Calls in parallel; Compaction that retries on its own when the context is full; starting a background owner when a conversation is resumed; Discord and Telegram.

## Earlier drafts

Issues #170 to #174 name sections of a longer version of this plan, [kept at commit 584f408b](https://github.com/chenxin-yan/mitome/blob/584f408bab09d00599cc9f9e3982350898a4072d/docs/plans/effect-native-library.md), the head of the closed pull request #214; the research notes they cite are in the same commit. It drafts durable execution, queues, Skills and Delegation for a runtime that committed once per Turn. Read it as input to those issues, not as a decision.
