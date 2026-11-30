# 证据表：一个 turn 的一生（turn-life 时序图）

图中每个语义元素对应真实代码锚点。研究素材路径见仓库根 `.research-sources.json`
（机器相关，不进 git）。本文件只记录相对路径、行号与 commit SHA。

- codex（Rust）：`codex-rs/`，commit `a09812981de703f18f38015cd5d500ab373f616c`（2026-11-01）
- opencode（TS）：`packages/core/`，commit `271f5ef9bcceba185eee4f7225a883f857b04715`（2026-11-01）

## 泳道

| 泳道 | 归并理由 |
|---|---|
| 人 | 授权者：提交指令、同步批准、异步打断。对应 00 篇人本边界。 |
| Harness | 控制器：装配、驱动循环、执行工具、落事件。模型与环境之外的一切都在此壳内。 |
| 模型 | 决策者：无状态概率推理，一次请求只产出 token / 工具调用。 |
| 环境 | 被作用者：文件、进程、网络，进程外部状态唯一可变之处。 |

## 消息 → 代码锚点

| 图中消息 | codex 锚点 | opencode 锚点 |
|---|---|---|
| 提交任务（回车） | `core/src/tasks/regular.rs:40-46`（RegularTask::run 入参 `input: Vec<TurnInput>`） | `packages/core/src/session/runner/llm.ts:68-105`（inbox 取可提升输入） |
| 装配：系统指令·历史·工具声明（infer-1 的 note） | `core/src/session/turn.rs:526-559`（每轮 `capture_step_context_with_required_mcp_servers`，装配上下文与工具） | `packages/core/src/session/runner/llm.ts:223-229`（prepareContext：select agent/model/instructions/skills） |
| 推理请求（推理边界） | `core/src/session/turn.rs:490` 起的循环内发起模型请求；事件枚举见下 | `packages/core/src/session/runner/llm.ts:212-220`（`while(true){ advanceToStep → runStep }`） |
| 流式事件：增量·工具调用 | `protocol/src/protocol.rs:1591` AgentReasoning、`:1585` AgentMessage、`:1724` AgentMessageContentDelta、`:1719-1720` ItemStarted/Completed | `packages/core/src/session/runner/publish-llm-event.ts`（LLM 流式事件发布） |
| 任意时刻可取消/插话 | `core/src/tasks/regular.rs:45,122`（`CancellationToken` 贯穿，子 token 传入 run_turn）；turn.rs:494-513 drain pending input（UI 运行中提交的 steer） | `packages/core/src/session/execution.ts:27-32,151-155`（`interrupt(..., {resume})`，空闲中断为 no-op，resume 续跑 steering 输入） |
| 取消时终止在途进程、回收资源 | `core/src/exec.rs:1043-1073`（`ExecExpirationOutcome::Cancelled`：先 terminate 进程组，宽限期后 SIGKILL 残余），`:1078-1082`（ctrl_c 杀子进程组） | `packages/core/src/session/execution.ts:27-29`（interruption cleanup 异步结算在途工作） |
| 危险动作请求批准（人本边界，同步暂停） | `protocol/src/protocol.rs:1646` ExecApprovalRequest、`:1656` RequestPermissions、`:1669` ApplyPatchApprovalRequest | `packages/core/src/session/runner/step.ts:277-289`（工具 permission 决策与 declines；位置关闭时仍标记 needsContinuation） |
| 批准/拒绝 | 同上审批事件的应答路径（RequestPermissions/ExecApprovalRequest 配对） | step.ts 工具执行前的 permission 结果 |
| 执行工具（副作用边界） | `protocol/src/protocol.rs:1633` ExecCommandBegin、`:1641` ExecCommandEnd、`:1684-1690` PatchApply*；执行在 `core/src/exec.rs` | `packages/core/src/session/runner/step.ts`（runStep 内执行工具并持久化结果） |
| 执行结果回流 | `protocol/src/protocol.rs:1636` ExecCommandOutputDelta、`:1641` ExecCommandEnd（stdout/退出码进入事件流） | step.ts 工具结果写回 message content |
| 界面实时呈现产物（人本边界，回流给人） | `protocol/src/protocol.rs:1636` ExecCommandOutputDelta、`:1684-1690` PatchApplyBegin/Updated/End、`:1692` TurnDiff（结构化事件推前端渲染输出/diff） | 事件经 Bus 发布，server SSE event feed 推订阅客户端：`packages/server/src/event-feed.ts:24-30`（`subscribe()` + `data:` frame） |
| 带着结果再推理（回灌 note） | `core/src/tasks/regular.rs:115-135`（run_turn 后若有 pending/续跑则再来一轮）；turn.rs:490 循环每轮重抓 step context | `llm.ts:212-220`（`step++` 后再次 runStep） |
| 不再调用工具→turn 收尾（停止判据，终态文本可空） | 模型本轮无工具调用时 `needs_follow_up` 不置真；`last_agent_message: Option<String>` 允许为 `None`（`core/src/stream_events_utils.rs:368,409`），即终态不要求文本 | `packages/core/src/session/runner/step.ts:290-292`（`needsContinuation = toolChoice!=="none" && record.needsContinuation`；判据只看是否仍有工具调用，与文本无关；`finish==="length"` 走 OutputLimit） |
| 外部刹车：最大步数/预算 | turn 预算相关 `core/src/rollout_budget.rs`、`turn.rs:518` maybe_record_reminder | `packages/core/src/session/runner/max-steps.ts`（达上限后 `toolChoice:"none"`，强制只回文本）；`llm.ts:271` stepLimitReached 时 toolChoice none |
| 事件流收尾 + 落库为事实源 | `protocol/src/protocol.rs:1568` TurnStarted、`:1578` TurnComplete（serde alias task_started/task_complete）；落盘见 rollout | opencode 事件经 Bus 发布并持久化到 session 数据库（message projection） |

## 归并与省略说明

- codex 把"外层任务续跑"（regular.rs）和"内层 agentic 循环"（session/turn.rs）分成两层；
  opencode 用一个 runner while 循环 + inbox 表达。图里合并为一条 agentic 循环，差异留给正文与 02 篇。
- 图中只画一次"推理→工具→回灌→再推理"。真实 turn 可能有 N 轮，循环段括号表达可重复性，
  不逐轮重复绘制。
- 审批、取消画为独立消息以突出人本边界；它们不是每次 turn 都发生（仅危险动作暂停、
  取消是可选的异步路径），note 中已注明。
- 模型网关（协议/重试/限流）、上下文装配细节、沙箱判定机制在本图只出现为标签，
  分别属于 03/04/06 篇，不在此展开。
