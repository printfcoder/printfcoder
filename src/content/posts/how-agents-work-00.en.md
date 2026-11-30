---
title: "Agents: The Model Is an Indispensable Part — the Rest Is Engineering"
description: "Before anything else: what a model is, what a harness is, and where an agent system actually differs from ordinary software."
pubDate: 2026-11-02
updated: 2026-11-03
tags: [learning, tech, agent, harness]
series: how-agents-work
series_order: 1
lang: en
authorship: human-ai
draft: false
---

For most of the past year I have been building and refining agents in my own business domain. This harness was not designed whole and then implemented; it grew up piece by piece while prompt-driven AI did the building. First you make it run; only then do the gaps surface, and you close them one by one — safety boundaries, context management, tool integration, state storage, cost control, observability. Starting this series is a chance to look back over that year and consolidate scattered points of knowledge into an experience report on how an agent actually works.

## What exactly are we talking about

The word "agent" has been stretched thin these past two years. Within three sentences, models, frameworks, agents, and harnesses are usually muddled into one pot. Before getting into mechanisms, separate three things.

**The model is a stateless inference function.** Tokens in, tokens out, with probability deciding which token comes next; the weights do not change because of a conversation — feed it the same input and it faces the same distribution, nothing carried over from the previous call. It owns no files and no processes. The "it remembers me" you see in products — cross-session memory, chat history — none of it actually lives in the model. The shell stores it and splices it back into the input before each call; chapter 4 goes into this in depth. By itself the model is not an agent — just a component, and one that is occasionally wrong with complete confidence.

**The harness is all the engineering wrapped around the model.** Who decides the next move; what goes into the context and what stays out; how tools are invoked; where commands run; who approves dangerous actions; how history is stored and a session resumed; what the interface looks like. Every behavior that makes the model look like an "agent" lives in this shell. Almost everything in this series is about the shell.

**The environment is the world the agent acts on.** Filesystems, shells, git repositories, browsers, networks, other services — and people.

<figure class="diagram-embed" data-slug="harness-scope" data-aspect="2.00">
<figcaption>Figure 1 · Model, harness, environment, and the three boundaries between them</figcaption>
</figure>

There are three boundaries between these three things.

First, to be clear: these are not official terminology; they are an analytical frame used in this essay, derived rather than surveyed. Treat the harness as a closed, goal-directed control loop. For such a loop to do work, three roles must be filled: a principal who sets the goal and can veto action (the human), a decision-maker that produces the next choice from current state (the model), and a recipient of action that holds the changed state (the environment). None can be dropped: with no principal there is no goal; with no decision-maker the system is a fixed pipeline; with no recipient, everything stays inside a simulation. Every interaction across the harness boundary addresses one of these three roles, so the boundaries are exactly three. This is completeness by definition, not a statistical finding:

- **The inference boundary**, harness to model: one token round-trip. Across it is the model — the only object whose output is probabilistic, so you cannot assume what comes back. Every uncertainty in the system enters through this one seam; retries, fallbacks, and budgets all orbit it.
- **The side-effect boundary**[^se], harness to environment: where tools actually act, and the only seam through which state outside the process can change. Precisely because state changes here and nowhere else, the two sides differ fundamentally in what happens after a failure: an inference call changes nothing, so after a failure you simply issue it again; once a side effect has run, the world has already changed, and whether it can be redone depends on idempotency. An idempotent action repeated any number of times yields the same result and can be retried safely; a non-idempotent one (deleting a file, transferring funds) does not, and is often irreversible. This is also why the sandbox and approval must sit on this boundary — before the first execution, bounding what the side effect can reach and confirming it is authorized.
- **The human boundary**, between person and harness. Across it is a person — who holds ultimate authority and can interrupt at any time: instructions, approvals, interruption. Permission can be delegated; authority never fully is.

[^se]: "Side effect" is borrowed from functional programming: an operation has a side effect when, in addition to returning a value, it changes observable state outside the function. The term carries no implication of an unintended or harmful effect. Inference is modeled here as a stateless function call — the same input faces the same probability distribution, and the call itself changes no state outside the process.

Why three and not two or five — the test is whether merging or splitting changes trust semantics. Fold the model into the environment and you lose the fact that there is only one probabilistic seam; fold the human into the environment and you lose the non-transferability of authority — a file cannot veto, and treating a person as a callable resource is the root of privilege-confusion errors; splitting files from networks adds no new trust semantics. The frame also states its own falsification condition: an external object with a fourth trust semantics would overturn it. The usual candidates do not qualify — another agent is a composite playing both decision-maker and recipient, crossing two seams in one interaction but adding no new role[^roles]; a local model is still the probabilistic decision-maker regardless of network position; timers and queues are deterministic triggers and belong to the environment. Completeness holds only relative to the definition of a goal-directed control loop; whether the frame is actually useful must be tested against real systems in the chapters that follow. Each later chapter roughly traces one boundary, though real flows cross several at once (a tool call is the model choosing and the harness executing). The boundaries exist to make the system legible, not to carve it into unrelated pieces.

[^roles]: Boundaries are partitioned by role, not by physical channel. One network connection or one MCP service can carry two roles at once, so a single interaction crossing two seams does not violate the tripartition.

What is not covered, stated plainly: model training, weights, inference kernels, GPU scheduling — that is the model team's world, and this series does not touch it. Nor is it a collection of prompt tricks. It answers one question only: **what engineering does it take to turn a model into a system that does real work?**

## Where it differs from ordinary software

I take one sentence as the thesis of the whole series: 90% of a harness is ordinary software engineering. The other 10% is not "harder engineering" — it is the chain reaction set off when the component in charge of "what happens next" changes from a deterministic program to a probabilistic model.

An abstract claim is weak, so take an industrial coding agent apart. The next diagram maps the module layout of OpenAI's open-source codex — written in Rust, a hundred-plus crates, one of the most complete specimens available today.

<figure class="diagram-embed" data-slug="harness-map" data-aspect="2.00">
<figcaption>Figure 2 · Module map of an industrial harness (after codex's crate layout): four pillars — grey, orange, red, cyan — classified by how they relate to the model</figcaption>
</figure>

Four pillars:

- **Grey: the 90% floor.** Interface, network proxy, secrets, files and git, installers. These modules exist with or without an LLM; you build them the way you always have, with craft earned over years.
- **Red: the ten percent that is genuinely new.** The turn loop, context engineering, instruction layers, tool-result feedback, decision replay. Nothing in classic software maps to them.
- **Cyan: old craft at a new posting.** Model gateways, protocol adapters, event storage, and one kernel powering several faces — a CLI, an IDE, and a cloud surface. Built around the LLM, but the genuinely hard parts are rate limits, retries, failover, and version compatibility — nothing probabilistic.
- **Orange: the contamination belt.** Geographically inside traditional territory and doing old jobs, but its contracts were rewritten by the probability boundary — the pillar that actually bites, discussed separately below.

The orange pillar collects modules that used to be thoroughly familiar:

- The sandbox used to defend against outside attackers. Now it defends against your own agent — not malicious, just genuinely convinced that `rm -rf` is the correct next step.
- The process executor used to receive commands typed by humans. Now it receives strings generated by a model. The injection surface and the semantics of a hung process both change.
- Configuration used to be a formal language like YAML. AGENTS.md is natural language, and it fails in ways formal config never did.
- Logs and metrics used to locate errors. Now they must let you replay why the model thought a move was reasonable.

**Old modules. New contracts.** That is the contamination belt.

Root cause in one sentence:

> In a classic system the control flow is enumerable; an agent hands control of "what happens next" to a probabilistic function.

So the design target shifts wholesale: it used to be "the interface is correct"; now it is "**even when the model misunderstands, the system stays safe, recoverable, and observable**." Every design choice in the red and orange modules traces back to this sentence.

## Closing: indispensable, and only one part

Return to the title. Its two halves describe one structural fact.

The model occupies a remarkably narrow surface in the system: one token round-trip, no state of its own, no access to files or processes. Measured in modules or lines of code, it really is just one part. But that one part replaced the most central element of a classic system — the control logic that decides what happens next. Remove it, and the sandbox, gateway, context, tools, and interface can still be excellent software, yet the result is no longer an agent: nothing is left to produce a next step that could not have been enumerated in advance. "Indispensable" does not mean large. It means this is the only component that introduces probability into the control loop, and all the surrounding engineering is reorganized around it. A part can be small and still be load-bearing.

Nor is "the rest is engineering" a dismissal of that engineering. Reliability does not come from the model; it comes from the shell around it. The model will state a wrong answer with confidence; engineering is what makes that error interceptable, recoverable, and observable. The model alone is useless — it cannot touch the world. The harness alone is just ordinary software — it has no autonomous decision-making. An agent is their conjunction; remove either side and it does not exist.

The lesson for an engineer is direct: do not mythologize the model, and do not belittle the work because "most of it is old craft." What is scarce, and what fails most often, is the new ten percent and the orange contamination belt — engineering safety, recovery, and observability for a component that is certain even when it is wrong. That is exactly what the following chapters take apart.

## How the series is built

The spine is the lifecycle of **one turn**: from the moment you press enter to the end of the task, every link taken apart. The two primary specimens are open source: codex (Rust, the complete industrial specimen) and opencode (TypeScript, a contrasting style). Each chapter follows the same pattern: one core question, the two implementations side by side, key code slices, and one diagram.

Planned chapters:

1. The life of one turn — what actually happens after you press enter
2. The core loop: plan, reflect, and a state machine that may not stop
3. The model boundary: protocols, rate limits, failover, cost
4. Context and memory: registers, RAM, and disk
5. Tools and execution: how the model actually acts
6. Sandbox, trust, and the human boundary: defending against the insider
7. Instruction layers: programming in natural language
8. Extensions: what MCP, hooks, and plugins actually are
9. One kernel, many faces; and multi-agent
10. Testing a probabilistic system; closing principles for harness design

The order and the list will move around as the series is written. After more than a decade of backend and platform work, the question I care about is narrower: which parts of an agent are old engineering skills carried over, and which are genuinely unseen problems. Taking that apart matters more than chasing terminology.

Next time: the life of one turn.
