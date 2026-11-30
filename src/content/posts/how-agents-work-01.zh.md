---
title: 一个 turn 的一生
description: 按下回车之后到底发生了什么：一个 turn 不是一次请求，而是一条事件流驱动的循环，人始终在环上。
pubDate: 2026-11-04
tags: [learning, tech, agent, harness]
series: how-agents-work
series_order: 2
lang: zh
authorship: human-ai
draft: false
---

你在输入框里写下“这个测试挂了，修一下”，按下回车。按传统客户端的直觉，这是一次请求：界面发出去，等一个响应回来。在 coding agent 里，这个直觉是错的。回车之后的几分钟里，系统可能向模型发起几十次推理调用，读写十几个文件，运行多条命令，并在某个危险动作前停下来等你点头。

本系列把从一次提交到系统重新进入空闲的整段过程称作一个 turn[^turn]。先给结论：它不是一次请求/响应，而是一个由事件流驱动的循环——模型每返回一步，harness（套在模型外面、负责装配请求与执行工具的那层程序）就执行一步、把结果喂回去，直到模型不再请求工具。人在这段过程里占据两个位置：在副作用边界上同步地批准或否决，在任意时刻异步地打断或改向。turn 结束时，它走过的每一步都作为事件落库，成为日后恢复与记忆的事实源。这篇把这条时间线完整走一遍；它同时是后面九篇的目录。

## 一个天然需要多轮工具的任务

先把任务摆具体。你让 agent 修一个失败的测试，这个任务几乎不可能一轮完成：它得先读测试和被测代码，定位失败原因；再改动某个文件；然后运行测试，看到新的输出；大概率第一次改得不对，根据报错再修一轮，直到测试转绿。

“读 → 改 → 跑测试 → 据结果再改”这个链条里，只有“想下一步”是模型做的，且这一步的结果事先无法枚举；读文件、写文件、起进程跑测试都是 harness 在环境里执行的确定性动作。任务之所以需要多轮，不是因为模型一句话说不完，而是因为每次执行都会产生模型事先不知道的新观察，必须带着观察重新推理。这条“推理与观察交替”的性质，决定了 turn 的基本形状是循环，而不是一次往返。

## 时间线全景

下面这张图把整条时间线画成四条泳道之间的消息序列[^rev]。四条泳道沿用[第 00 篇](/zh/posts/how-agents-work-00/)的角色：人、harness、模型、环境。

<figure class="diagram-embed" data-slug="turn-life" data-aspect="0.88" data-wide="true">
<figcaption>图 1 · 一个 turn 的时间线（把 codex 与 opencode 共有的环节画在一起，不是任一系统的真实调用栈）</figcaption>
</figure>

图里的环节从两家实现中挑出结构相同的部分，按[第 00 篇](/zh/posts/how-agents-work-00/)的四条泳道重新命名。两者循环各有几层、事件切到多细并不相同，差异放在本节末尾和第 02 篇，这里只讲共有部分。

沿时间线从上往下走：

1. **提交。** 人下达任务，harness 接收输入。
2. **装配后的第一次推理。** 发给模型的不是一句裸指令，而是 harness 装配出的一个结构化请求：消息部分是提示词——系统指令加历史对话（其中也含以往的工具调用与结果）；此外还单独带着一份用 schema 描述的工具清单（把每个工具叫什么、要哪些参数、参数什么类型，写成机器可读的声明，而不是一句自然语言，模型因此能回一个可执行的调用）和若干控制参数。每轮重新装配，使上下文与本轮工具调用共用同一个视图[^ref-assembly]。请求越过推理边界——也就是 harness 这层程序与模型 API 之间的分界——到达模型。
3. **流式事件返回。** 回来的不是一个完整响应，而是一串带类型的事件：推理增量、文本增量、以及模型这一步选择的工具调用。
4. **危险动作前的批准。** 如果模型选择的动作落在需要确认的策略范围内，harness 在副作用边界上暂停，转而向人请求批准；turn 在此挂起，直到人回答。可被策略自动放行的动作不停。
5. **执行工具。** 获批后，harness 在环境里读文件、写文件或起进程，执行结果——标准输出、退出码、补丁 diff——沿原路回流；同一批事件也推给界面，输出与 diff 实时呈现给人。
6. **带着结果再推理。** 工具结果被拼进历史、重新装配，发起下一轮推理。
7. **模型这一步不再请求工具（通常以一段收尾文本结束），循环结束，turn 收尾。**

图中只画了一次“推理 → 执行 → 回灌 → 再推理”。真实 turn 可能重复几十轮，循环段的括号表达的正是这种可重复性，不逐轮重画。取消与批准被单独画成消息以突出人本边界，但它们不是每个 turn 都发生：只有危险动作才暂停，取消则是一条可选的异步路径。

## 两个性质：事件流，与一个由工具调用驱动的循环

走完时间线，先提炼两个贯穿全系列的性质。

**第一，模型这一步的输出是一条事件流，不是一个响应。**

传统请求/响应接口里，一次调用对应一个完整返回值。跨过推理边界回来的东西不同：它是一串有类型、有时序的事件。turn 的首尾、文本与推理的增量、一条命令从起到止、审批请求，乃至错误与中止，都作为普通消息走这同一条流——出错时也不会另开一条专门的错误通道来抛异常[^ref-events]。

对比一下就直观了。传统接口是一发一收，一个请求换回一个完整结果：

```text
POST /respond
→ { "text": "修好了，改了 3 个文件" }
```

agent 回来的则是一条持续到达、逐秒长出来的消息序列。下面用的都是 codex 的真实事件名；为了好读，我省略了中间的大量事件、只留关键几步，顺序也做了压缩，所以它不是逐字的抓包记录：

```text
TurnStarted
AgentReasoning            "先复现这个失败……"
ExecApprovalRequest       command: "npm test"   ← turn 在这里挂起，等人批准
ExecCommandBegin
ExecCommandOutputDelta    "F……"
ExecCommandOutputDelta    "1 failed, 4 passed"
ExecCommandEnd            exit_code: 1
AgentMessage              "失败出在边界条件……"
ExecCommandBegin          ……                    ← 模型看到结果，再来一轮
……
TurnComplete
```

如果命令根本没能启动，流上按顺序来一条 `StreamError`，最后以 `TurnAborted` 收尾。上面输出里第一行的 `F` 是测试框架打的失败标记，紧接着就是统计。

由此得到一个推论：界面的增量渲染、审批挂起、中断信号、持久化落库，可以作为同一条有序流上的不同消费者各自挂接，而不必为每一种信号单开通道。输出是流，是后面一切“边生成边处理”机制的前提。

**第二，控制权是一个循环，是否再来一轮取决于模型是否仍在调用工具。**

opencode 把这件事写成一个直白的循环：每轮先判断能不能进入下一步，不能就结束，能就执行这一步、计数加一[^ref-loop]。是否继续由两个并列条件决定：工具没有被外部禁用，且模型这一步仍请求了工具。两个条件同时成立才进入下一轮；模型不再请求工具时循环结束——无论它有没有同时回文本。

这里必须把「终止条件」和「文本」分开。判据只看有没有工具调用，不要求这一步产出文本，终态一条消息都不留也是合法的收尾[^ref-empty]。更要紧的是，turn 的产物并不封装在文本里。模型的最终文本只是一条给人看的叙述；真正的成果——被修改的文件、运行过的命令、提交——是工具在环境里造成的副作用，并以事件落库。文本可以汇报“我改了三个文件”，但它既不包含、也不承载那三个文件。

那人看到的产物从哪来？还是同一条事件流——它同时是界面的数据源，命令输出、补丁过程和 diff 都经它推到前端（opencode 走服务端订阅通道）[^ref-ui]。但界面只是投影，改动本身在环境里：文件已经落在磁盘上，编辑器里随时可以直接查看。

至于循环本身长什么样，两家写法不同：codex 分成“内层逐轮执行 + 外层吸收运行中追加的新输入”两层，opencode 是一个循环加一个收件箱[^ref-loop]。分几层、怎么命名是各自的实现选择，共通的结构判断只有一句：**再来一轮的触发权在模型手里，依据是它是否仍在调用工具**，harness 只负责把这个决定忠实而安全地兑现成动作。术语也有一处分叉：codex 的 “turn” 指内层循环，opencode 把 “turn” 留给一个尚未启用的更大单元、把单次模型调用称作 “step”[^turn]。

## 人本边界在时间线之内

[第 00 篇](/zh/posts/how-agents-work-00/)把人本边界列为三条边界之一。放到时间线上，人不是只在开头下令、结尾收结果，而是在过程中有两个位置。

**同步的一面，是在副作用边界上暂停等待批准。** 危险动作会作为一个审批请求发回给人，turn 在此挂起，直到批准或拒绝到达才继续[^ref-human]。注意这里的范围限定：并非每个动作都暂停，被策略判定为可以自动放行的动作直接执行；只有越过预设授权范围的动作才需要一次显式批准。授权是逐次确认的，harness 并不因为任务开始就拿到一张空白支票。

**异步的一面，是人不必等到 turn 结束才能介入。** 一个贯穿全程的取消信号随时可触发；任务运行中人从界面追加的话，会在下一轮开头被取走，作为对正在执行的任务的转向。opencode 的中断语义还补充了一点：对一个本就空闲的会话喊停是空操作，只有明确要求续跑时，才会把中断时积压的转向接上[^ref-human]。两条实现回答的是同一件事：人可以在任意时刻改主意，系统要为“计划执行到一半被改变”留出确定的入口。

## 取消必须终止在途副作用

取消最容易被做错的地方，是把它理解成“不再向模型发下一轮请求”。那只停住了推理；若此刻有一条命令正在环境里运行，它不会因为客户端不再推理而自行结束。比如 agent 正在跑一个要几分钟的测试，你点停止，停掉的只是它的思考，那个测试进程并不会自己退出。

正确的取消作用在进程上：先对整个进程组发终止信号，给会善后的程序一段宽限期清理，宽限期满仍残留的再强制杀死；ctrl-C 则直接杀掉子进程组[^ref-cancel]。之所以按进程组而不是只杀直接子进程，是因为 shell 会派生子孙进程，只杀壳会留下仍在运行的孤儿进程。opencode 一侧则是在中断后由执行方异步结算在途工作。

这与[第 00 篇](/zh/posts/how-agents-work-00/)的副作用边界一脉相承。推理不改变进程外部状态，取消时丢弃即可，下次重新发起；副作用一旦开始执行，世界已经被改变，取消的语义因此不是“当作没发生过”，而是“把已经启动的尽力停下、把占用的资源收回”。能否干净回滚取决于操作本身，取消只能终止在途动作，不能让一条已经执行完的非幂等操作（做第二遍结果不一样、甚至无法重复的动作，比如删文件、发一条通知）自动复原。

## 外部刹车：最大步数与预算

即使模型一直想调用工具，循环也不允许无限进行。达到一个 agent 允许的最大步数后，harness 会禁用工具、强制模型这一步只用文本交代已完成和未完成的部分；codex 一侧则有按 token 计的预算，每轮提醒还剩多少，用尽就结束循环[^ref-brakes]。这两者是循环的外部刹车：刹车权在 harness，不在模型。本文对它们只点到为止，停止条件的完整分类——模型宣告完成、人主动打断、预算耗尽、失败退出——以及循环跑飞的几种形态，留给第 02 篇。

## turn 的遗物：事件流落库为事实源

turn 结束后，并非什么都不剩。全程产生的有序事件被持久化下来，成为这个会话的事实源：codex 把每一步以 JSONL 逐条追加到会话记录文件，opencode 则让事件投影进会话数据库[^ref-persist]。

这一步补上了[第 00 篇](/zh/posts/how-agents-work-00/)留下的那个接口：模型本身无状态、上一轮调用不留任何东西，是 harness 外部存储的事件流让系统表现出“记忆”。无状态的模型加上落库的事件流，才使中断后恢复、事后回放、以及在下一个 turn 开始前把历史重新装配进输入成为可能。为什么要这样做事件溯源（只追加事件、把事件记录当作唯一事实，靠重放它们来重建状态），是第 02 篇的主题；这些落库记录日后如何被筛选、压缩、当作上下文装回模型，则是第 04 篇。

## 收口：这张时间线就是后面九篇的目录

一个 turn 的一生，就是这条从提交到空闲的链条：循环由模型的工具调用驱动，人在副作用边界和任意时刻各有一个位置，取消要连同在途进程一起终止，全程事件落库成为事实源。标题问的“一生”，答案不在某一次响应里，而在这条留下遗物的事件流里。

时间线上的每一环，都对应后面一篇：

- 循环本身如何规划与反思、靠哪些条件停下、怎样跑飞——第 02 篇；
- 每一次跨推理边界的往返：协议、限流、故障切换与成本——第 03 篇；
- 每轮请求里到底装配什么，以及跨 turn 的记忆——第 04 篇；
- 工具如何声明、又如何在副作用边界上真正执行——第 05 篇；
- 沙箱、审批策略与人本边界的完整展开——第 06 篇；
- 被装配进请求的自然语言指令层级——第 07 篇；
- 工具从哪里来：MCP、hooks 与 plugin——第 08 篇；
- 同一副内核如何支撑多张面孔，以及多智能体——第 09 篇；
- 概率系统如何测试，以及造 harness 的收口原则——第 10 篇。

下一篇，钻进循环内部：规划和反思发生在哪，以及一个为什么可能停不下来的状态机。

[^turn]: 术语需先行说明。codex 用 “turn” 指内层 agentic 循环；opencode 反过来把 “turn” 保留给一个尚未启用的更大单元，把单次模型调用称作一个 “step”（见其仓库 `AGENTS.md` 与 [runner 主循环](https://github.com/sst/opencode/blob/271f5ef9bcceba185eee4f7225a883f857b04715/packages/core/src/session/runner/llm.ts)）。本文的 “turn” 是本系列的中立用词，指从一次提交到系统重新进入空闲的整段过程，不绑定任一样本的命名。

[^rev]: 图与正文锚定两个样本 2026-11-01 的 revision：codex（Rust，openai/codex）commit `a098129`，opencode（TypeScript，sst/opencode）commit `271f5ef`，均为作者本地研究 clone。下方参考链接指向这两个公开仓库的同一 revision；图中每条消息对应的文件与行号，见证据表 `architecture/turn-life.evidence.md`。

[^ref-assembly]: codex 在每轮开头重新抓取一次上下文，使系统指令、历史、工具声明与本轮工具调用共用同一请求视图：[`core/src/session/turn.rs` · `capture_step_context_with_required_mcp_servers`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/core/src/session/turn.rs#L526)。请求信封除消息（`input`）外还独立携带结构化的 `tools`、`tool_choice` 等字段，并非一段纯文本提示词：[`codex-api/src/common.rs` · `ResponsesApiRequest`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/codex-api/src/common.rs#L281)。

[^ref-events]: codex 在一个事件枚举里穷举了这些类型——turn 首尾、消息与推理增量、命令生命周期、审批、流错误与中止：[`protocol/src/protocol.rs` · `EventMsg`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/protocol/src/protocol.rs#L1566)；opencode 的对应发布在 [`publish-llm-event.ts`](https://github.com/sst/opencode/blob/271f5ef9bcceba185eee4f7225a883f857b04715/packages/core/src/session/runner/publish-llm-event.ts)。

[^ref-loop]: opencode 的主循环在 [`runner/llm.ts`](https://github.com/sst/opencode/blob/271f5ef9bcceba185eee4f7225a883f857b04715/packages/core/src/session/runner/llm.ts#L212)，继续判据（工具未被禁用且本轮仍请求工具）在 [`runner/step.ts`](https://github.com/sst/opencode/blob/271f5ef9bcceba185eee4f7225a883f857b04715/packages/core/src/session/runner/step.ts#L290)。codex 的内层 agentic 循环在 [`core/src/session/turn.rs`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/core/src/session/turn.rs#L490)，外层吸收运行中新输入的续跑在 [`core/src/tasks/regular.rs`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/core/src/tasks/regular.rs#L115)。

[^ref-empty]: codex 中最后一条 agent 消息是可空类型（`Option<String>`），“需要后续”只在派生出工具调用时置真：[`core/src/stream_events_utils.rs`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/core/src/stream_events_utils.rs#L409)。

[^ref-ui]: codex 把命令输出、补丁过程、本轮 diff 作为事件推给前端（[`protocol.rs` 中的输出、补丁与 diff 事件](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/protocol/src/protocol.rs#L1636)）；opencode 让事件经服务端订阅通道（SSE）推给客户端：[`server/src/event-feed.ts`](https://github.com/sst/opencode/blob/271f5ef9bcceba185eee4f7225a883f857b04715/packages/server/src/event-feed.ts#L24)。

[^ref-human]: codex 的危险动作以审批请求事件挂起 turn：[`protocol.rs` 中的审批事件](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/protocol/src/protocol.rs#L1646)；取消信号以一个贯穿全程的令牌传入主循环，运行中追加的输入每轮开头被取出（[`tasks/regular.rs`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/core/src/tasks/regular.rs#L122)、[`session/turn.rs`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/core/src/session/turn.rs#L494)）。opencode 的中断（空闲中断为空操作、可带续跑）在 [`session/execution.ts`](https://github.com/sst/opencode/blob/271f5ef9bcceba185eee4f7225a883f857b04715/packages/core/src/session/execution.ts#L27)。

[^ref-cancel]: codex 在命令执行处先终止整个进程组、宽限期后再强杀残余：[`core/src/exec.rs` · 取消分支](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/core/src/exec.rs#L1043)。

[^ref-brakes]: opencode 到上限后禁用工具并强制只回文本：[`runner/max-steps.ts`](https://github.com/sst/opencode/blob/271f5ef9bcceba185eee4f7225a883f857b04715/packages/core/src/session/runner/max-steps.ts) 与主循环里的步数判断 [`runner/llm.ts`](https://github.com/sst/opencode/blob/271f5ef9bcceba185eee4f7225a883f857b04715/packages/core/src/session/runner/llm.ts#L271)；codex 的对应物是 rollout 预算 [`core/src/rollout_budget.rs`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/core/src/rollout_budget.rs)，每轮记录提醒。

[^ref-persist]: codex 以 JSONL 逐条追加会话记录：[`rollout/src/recorder.rs`](https://github.com/openai/codex/blob/a09812981de703f18f38015cd5d500ab373f616c/codex-rs/rollout/src/recorder.rs#L2071)；opencode 把事件经总线投影进会话数据库。
