---
title: The life of one turn
description: "What actually happens after you press enter: a turn is not one request but an event-stream-driven loop, with the person still on it."
pubDate: 2026-11-04
tags: [learning, tech, agent, harness]
series: how-agents-work
series_order: 2
lang: en
authorship: human-ai
draft: false
---

You type "this test is failing, fix it" and press enter. By the intuition of a traditional client, that is one request: the interface sends it and waits for one response to come back. In a coding agent that intuition is wrong. In the minutes after enter, the system may issue several dozen inference calls, read and write a dozen files, run several commands, and pause at some dangerous action for your nod.

This series calls the entire span from one submission to the system going idle again a turn[^turn]. The conclusion first: it is not a request/response exchange but an event-stream-driven loop — each time the model returns a step, the harness (the layer wrapped around the model that assembles requests and runs tools) executes it and feeds the result back, until the model stops calling tools. The person occupies two positions during this span: synchronously approving or denying at the side-effect boundary, and asynchronously interrupting or redirecting at any moment. When the turn ends, every step it took has been persisted as events, the source of truth for later recovery and memory. This essay walks that timeline end to end; it is also the table of contents for the next nine parts.

## A task that inherently needs several tool rounds

Make the task concrete. You ask an agent to fix a failing test, and the job almost cannot finish in one round: it must read the test and the code under test, locate the failure, edit a file, run the test and read fresh output, then — since the first fix will probably be wrong — revise against the new errors until the test goes green.

In the chain "read → edit → run tests → revise from the result," only "decide the next step" belongs to the model, and its output cannot be enumerated in advance; reading files, writing files, and spawning a test process are deterministic actions the harness executes in the environment. The task needs multiple rounds not because the model cannot fit an answer into one sentence, but because each execution produces a fresh observation the model did not have beforehand, and reasoning must start again carrying that observation. This alternation of reasoning and observation is what makes the basic shape of a turn a loop rather than a single round trip.

## The timeline at a glance

The next figure draws the timeline as a sequence of messages across four lifelines[^rev]. The lifelines carry over the roles from [part 00](/posts/how-agents-work-00/): person, harness, model, environment.

<figure class="diagram-embed" data-slug="turn-life" data-aspect="0.88" data-wide="true">
<figcaption>Figure 1 · The timeline of one turn (the steps codex and opencode share, drawn together; not the literal call stack of either system)</figcaption>
</figure>

The figure picks the steps that share the same shape in both systems and renames them onto the four lifelines from [part 00](/posts/how-agents-work-00/). The two systems differ in how many layers their loops have and how finely they cut events; those differences are addressed at the end of this section and in part 02. This essay covers only what the two share.

Top to bottom along the timeline:

1. **Submit.** The person issues the task and the harness takes the input.
2. **The first inference, after assembly.** What is sent is not a bare instruction but a structured request the harness assembles: the message part is the prompt — system instructions plus conversation history (which also contains earlier tool calls and their results); separately it carries a schema-described catalogue of tools (a machine-readable declaration of each tool's name, its parameters and their types — not prose — which is what lets the model return an executable call) and several control parameters. It is reassembled every round, so context and this round's calls share one view[^ref-assembly]. The request crosses the inference boundary — the divide between the harness and the model API — to the model.
3. **Streamed events come back.** What returns is not one complete response but a typed stream of events: reasoning deltas, text deltas, and the tool call the model chose this step.
4. **Approval before a risky action.** If the chosen action falls inside the policy band that requires confirmation, the harness pauses at the side-effect boundary and turns to the person for approval; the turn stays suspended there until an answer arrives. Actions the policy can auto-approve do not pause.
5. **Execute the tool.** Once approved, the harness reads, writes, or spawns a process in the environment, and the result — stdout, exit code, patch diff — flows back along the same path; the same events are pushed to the interface, which renders the output and diff live for the person.
6. **Infer again with the result.** The tool result is spliced into history, the request is reassembled, and the next round of inference begins.
7. **The model requests no tool this step (usually ending with a short closing text); the loop ends and the turn finishes.**

The figure draws only one "infer → execute → feed back → infer again." A real turn may repeat this dozens of times; the loop bracket expresses that repeatability rather than redrawing every round. Cancellation and approval are drawn as separate messages to expose the human boundary, but neither happens on every turn: only risky actions pause, and cancellation is an optional asynchronous path.

## Two properties: an event stream, and a loop driven by tool calls

Having walked the timeline, distill two properties that run through the whole series.

**First, the model's output for a step is an event stream, not a response.**

In a classic request/response interface one call yields one complete return value. What comes back across the inference boundary is different: a typed, ordered stream of events. The turn's start and end, text and reasoning increments, the life of one command from launch to finish, an approval request, and even an error or an abort all ride this same stream as ordinary messages — when something fails it is not thrown on a separate error channel either[^ref-events].

A contrast makes it concrete. A classic interface is one send, one receive — one request in, one complete result out:

```text
POST /respond
→ { "text": "Fixed. Changed 3 files." }
```

What comes back from an agent is a stream of messages that keep arriving and grow second by second. The names below are codex's real event names; for readability I have cut most of the intermediate events, kept only the key ones, and compressed the order — so this is not a verbatim capture:

```text
TurnStarted
AgentReasoning            "First reproduce the failure…"
ExecApprovalRequest       command: "npm test"   ← the turn hangs here, awaiting approval
ExecCommandBegin
ExecCommandOutputDelta    "F…"
ExecCommandOutputDelta    "1 failed, 4 passed"
ExecCommandEnd            exit_code: 1
AgentMessage              "The failure is a boundary condition…"
ExecCommandBegin          ……                    ← the model reads the result and runs another round
……
TurnComplete
```

If the command cannot even start, a `StreamError` arrives in stream order and the turn ends with `TurnAborted`. The `F` on the first output line is the test runner's failure marker, followed immediately by the tally.

A consequence follows: incremental rendering, approval suspension, interruption, and durable persistence can each attach as a different consumer of one ordered stream, rather than opening a separate channel for every signal. That the output is a stream is the precondition for every "process while generating" mechanism later.

**Second, control is a loop, and whether another round happens turns on whether the model is still calling a tool.**

opencode writes this as a plain loop: each round it first checks whether it can enter the next step, stops if it cannot, and otherwise performs the step and advances the count[^ref-loop]. Continuation has two conjunctive conditions: tools have not been disabled from outside, and the model requested a tool this step. Another round begins only when both hold; when the model requests no tool the loop ends — whether or not it also returned text.

The stop condition has to be kept separate from text. The test looks only for tool calls; it does not require this step to produce text, and a final step that leaves no message at all is a legal ending[^ref-empty]. More importantly, a turn's products are not packaged inside the text. The model's final text is just a narrative for the person; the actual results — the edited files, the commands run, a commit made — are side effects the tools produced in the environment, recorded as events. The text can report "I changed three files," but it neither contains nor carries those three files.

So how does the person see the results? Through that same event stream — it is also the interface's data source, carrying command output, patches, and diffs to the front end (opencode uses a server-side subscription channel)[^ref-ui]. But the interface is only a projection; the change itself lives in the environment: the file is already on disk and can be opened directly in an editor.

The two systems shape the loop differently: codex has two layers — an inner loop that performs each round and an outer one that absorbs new input appended while the task ran — whereas opencode has one loop plus an inbox[^ref-loop]. How many layers and what they are called are each project's own implementation choice; the shared structural claim is one sentence: **the trigger for another round is in the model's hands, grounded in whether it is still calling tools**, and the harness's job is simply to honor that decision faithfully and safely as action. One naming fork is worth noting: codex's "turn" means the inner loop, whereas opencode reserves "turn" for a larger not-yet-enabled unit and calls a single model call a "step"[^turn].

## The human boundary sits inside the timeline

[Part 00](/posts/how-agents-work-00/) listed the human boundary among the three. On the timeline, the person does not merely issue a command at the start and collect the result at the end; they occupy two positions along the way.

**The synchronous face is pausing for approval at the side-effect boundary.** A risky action is sent back to the person as an approval request, and the turn is suspended until an approval or denial arrives[^ref-human]. Note the scope: not every action pauses. Actions the policy judges auto-approvable run straight through; only actions beyond the pre-authorised range require an explicit approval. Authorisation is confirmed per action; the harness is not handed a blank cheque when the task begins.

**The asynchronous face is that the person need not wait for the turn to end before stepping in.** A cancellation token threaded all the way through can fire at any moment; words the person submits from the UI while the task runs are picked up at the head of the next round as a redirection of the running task. opencode's interrupt adds a nuance: halting an already idle session is a no-op, and only an explicit request to resume continues the steering that piled up at interruption[^ref-human]. Both implementations answer the same question — a person can change their mind at any moment, and the system must leave a determinate entry point for a plan redirected halfway through.

## Cancellation must stop side effects already in flight

The easiest way to get cancellation wrong is to read it as "stop issuing the next request to the model." That halts inference alone; if a command is running in the environment at that moment, it will not end merely because the client stopped reasoning. For example, if the agent is running a test that takes a few minutes and you press stop, what halts is its thinking; the test process itself does not exit.

Correct cancellation acts on the process: it first signals the whole process group to terminate, grants programs that clean up a grace period, and force-kills whatever remains afterward; ctrl-C kills the child process group outright[^ref-cancel]. It works on the process group rather than the direct child because a shell spawns descendants, and killing only the shell leaves orphan processes still running. On opencode the counterpart is asynchronous settlement of in-flight work after the interrupt.

This is continuous with the side-effect boundary from [part 00](/posts/how-agents-work-00/). Inference changes no state outside the process, so on cancellation it is simply discarded and reissued later; once a side effect has started, the world has already changed, so cancellation cannot mean "pretend it never happened." It means "stop what was started as best it can be stopped and reclaim the resources it held." Whether a clean rollback is even possible depends on the operation; cancellation can terminate an action in flight but cannot automatically undo a non-idempotent one that already finished (an action whose second run differs or that cannot be repeated at all — deleting a file, sending a notification).

## External brakes: max-steps and budget

Even if the model keeps wanting to call tools, the loop is not allowed to run forever. Once an agent's maximum step count is reached, the harness disables tools and forces the model to spend that step on text alone — what is done and what remains; on codex the counterpart is a token budget that is reminded each round and enforced when exhausted[^ref-brakes]. These are external brakes on the loop: the brake sits with the harness, not the model. This essay only mentions them in passing; the full taxonomy of stop conditions — the model declaring done, a person interrupting, the budget running out, failure — together with the shapes the loop takes when it runs away, belongs to part 02.

## What a turn leaves behind: the persisted event stream is the source of truth

When a turn ends, not everything vanishes. The ordered events produced throughout are persisted and become that session's source of truth: codex appends each step as a JSONL line to the session record, while opencode projects its events into the session database[^ref-persist].

This closes the seam left open in [part 00](/posts/how-agents-work-00/): the model itself is stateless and carries nothing from the previous call, and it is the event stream the harness stores externally that makes the system appear to "remember." A stateless model plus a persisted event stream is what makes post-interruption recovery, after-the-fact replay, and splicing history back into the input at the start of the next turn possible. Why the system is built this way, as event sourcing (append-only events treated as the single source of truth, with state rebuilt by replaying them), is the subject of part 02; how those stored records are later selected, compressed, and loaded back into the model as context is part 04.

## Closing: this timeline is the table of contents for the next nine parts

The life of a turn is this chain from submission to idle: a loop driven by the model's tool calls, two positions for the person — the side-effect boundary and any moment in between — cancellation that takes in-flight processes with it, and an event stream persisted throughout as the source of truth. The "life" the title asks about is not any single response; it is the stream of events left behind.

Every link on the timeline maps to a later part:

- How the loop plans and reflects, what it stops on, and how it runs away — part 02;
- Each crossing of the inference boundary: protocols, rate limits, failover, cost — part 03;
- What each request actually assembles, and memory across turns — part 04;
- How tools are declared and how they actually execute at the side-effect boundary — part 05;
- The full treatment of sandbox, approval policy, and the human boundary — part 06;
- The natural-language instruction layers assembled into the request — part 07;
- Where tools come from: MCP, hooks, and plugins — part 08;
- One kernel powering many faces, and multi-agent — part 09;
- How to test a probabilistic system, and the closing principles — part 10.

Next time, into the loop itself: where planning and reflection happen, and the state machine that may not stop.

[^turn]: A note on terminology is due first. codex uses "turn" for its inner agentic loop; opencode instead reserves "turn" for a larger not-yet-enabled unit and calls a single model call a "step" (see its `AGENTS.md` and the [runner loop](https://github.com/sst/opencode/blob/271f5ef9bcceba185eee4f7225a883f857b04715/packages/core/src/session/runner/llm.ts)). "Turn" in this essay is the series' neutral word for the entire span from one submission to the system going idle again, and is not bound to either specimen's naming.

[^rev]: The figure and text are pinned to the two specimens' 2026-11-01 revisions: codex (Rust, openai/codex) commit `a098129`, opencode (TypeScript, sst/opencode) commit `271f5ef`, both local research clones. The references below point at the same revisions in the public repositories; the file and line anchor for every message in the figure is listed in the evidence table `architecture/turn-life.evidence.md`.

[^ref-assembly]: codex recaptures context at the head of every round so instructions, history, advertised tools, and this round's calls share one request view: [`core/src/session/turn.rs` · `capture_step_context_with_required_mcp_servers`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/core/src/session/turn.rs#L526). Beside the messages (`input`) the envelope separately carries structured `tools`, `tool_choice`, and other fields — it is not a plain-text prompt: [`codex-api/src/common.rs` · `ResponsesApiRequest`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/codex-api/src/common.rs#L281).

[^ref-events]: codex enumerates these types in one event enum — turn brackets, message and reasoning increments, the command life cycle, approvals, stream errors and aborts: [`protocol/src/protocol.rs` · `EventMsg`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/protocol/src/protocol.rs#L1566). opencode's counterpart is published in [`publish-llm-event.ts`](https://github.com/sst/opencode/blob/271f5ef9bcceba185eee4f7225a883f857b04715/packages/core/src/session/runner/publish-llm-event.ts).

[^ref-loop]: opencode's main loop is in [`runner/llm.ts`](https://github.com/sst/opencode/blob/271f5ef9bcceba185eee4f7225a883f857b04715/packages/core/src/session/runner/llm.ts#L212), and the continuation test (tools enabled and a tool still requested this round) is in [`runner/step.ts`](https://github.com/sst/opencode/blob/271f5ef9bcceba185eee4f7225a883f857b04715/packages/core/src/session/runner/step.ts#L290). codex's inner agentic loop is in [`core/src/session/turn.rs`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/core/src/session/turn.rs#L490), and the outer resume that absorbs new input is in [`core/src/tasks/regular.rs`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/core/src/tasks/regular.rs#L115).

[^ref-empty]: In codex the last agent message is a nullable type (`Option<String>`), and "follow-up needed" is set only when a tool call is dispatched: [`core/src/stream_events_utils.rs`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/core/src/stream_events_utils.rs#L409).

[^ref-ui]: codex pushes command output, the patch in progress, and the turn diff to the front end as events ([the output, patch, and diff events in `protocol.rs`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/protocol/src/protocol.rs#L1636)); opencode delivers events to clients over a server-side subscription channel (SSE): [`server/src/event-feed.ts`](https://github.com/sst/opencode/blob/271f5ef9bcceba185eee4f7225a883f857b04715/packages/server/src/event-feed.ts#L24).

[^ref-human]: In codex a risky action suspends the turn as an approval-request event ([the approval events in `protocol.rs`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/protocol/src/protocol.rs#L1646)); a cancellation token is threaded into the main loop and input appended while running is drained each round ([`tasks/regular.rs`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/core/src/tasks/regular.rs#L122), [`session/turn.rs`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/core/src/session/turn.rs#L494)). opencode's interrupt — a no-op when idle, optionally resuming — is in [`session/execution.ts`](https://github.com/sst/opencode/blob/271f5ef9bcceba185eee4f7225a883f857b04715/packages/core/src/session/execution.ts#L27).

[^ref-cancel]: At command execution codex first terminates the whole process group and force-kills survivors after a grace period: [`core/src/exec.rs` · the cancellation branch](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/core/src/exec.rs#L1043).

[^ref-brakes]: Once the cap is reached opencode disables tools and forces text alone: [`runner/max-steps.ts`](https://github.com/sst/opencode/blob/271f5ef9bcceba185eee4f7225a883f857b04715/packages/core/src/session/runner/max-steps.ts) and the step check in [`runner/llm.ts`](https://github.com/sst/opencode/blob/271f5ef9bcceba185eee4f7225a883f857b04715/packages/core/src/session/runner/llm.ts#L271). codex's counterpart is the rollout budget [`core/src/rollout_budget.rs`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/core/src/rollout_budget.rs), reminded each round.

[^ref-persist]: codex appends the session record line by line as JSONL: [`rollout/src/recorder.rs`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/rollout/src/recorder.rs#L2071); opencode projects events over the bus into the session database.
