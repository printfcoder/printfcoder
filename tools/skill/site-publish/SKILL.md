---
name: site-publish
description: 把 printfcoder 个人站点（本仓库）已发布的文章同步到外部平台——当前为掘金（全文 Markdown 草稿）与 V2EX（一篇导读索引帖）。负责生成发布包、把架构图替换成已部署的静态 PNG、不带任何首发/转载来源声明、保留署名与系列目录/GitHub 源码链接、写对掘金草稿标题与摘要等发布元数据，并通过用户自己的 Chrome 登录态创建/更新掘金草稿。绝不替用户点击发布。
---

# site-publish — 文章外发到掘金 / V2EX

写作规范仍以 `docs/writing-guide.md` 为准。本 skill 只负责"发布"这一段。

## 不可违背的规则

1. **只建草稿，永不代发**。掘金停在草稿页，V2EX 只产出文案；最终发布/发帖由用户本人点击并确认。
2. **不碰凭证**。使用用户自己 Chrome 的登录态（chrome 浏览器能力）；不读取、不存储、不要求用户提供 Cookie 或密码。登录失效时交还用户登录，不代填。
3. **外发不带来源声明**。掘金发布包不写"本文首发于个人站点"，也不写"掘金首发"或任何
   平台排他、转载声明；文章以无来源归属的独立形态出现，署名（human/human-ai）照常保留。
   技术上仍要求本站先完成部署（PR 合并、Actions 成功、图 URL 可访问），因为正文图片托管
   在 me.shux.me，未部署会导致外链图片全部裂开——这是图片可达性前提，不是首发顺序要求。
4. 发布包是生成物，不手改。要改内容就改 `src/content/posts/` 源文，重新生成。

## 前置条件（每次发布前核对）

```bash
pnpm check:i18n                    # 中英成对闸门
pnpm diagrams                      # 渲染 HTML reader + 导出 PNG（需要本机 Chrome）
pnpm exec astro build
```

- 确认 `public/architecture-assets/<slug>.zh.png` 存在；PNG 随仓库提交。
- 确认线上图可访问：`https://me.shux.me/architecture-assets/<slug>.zh.png` 返回 200。
  站点未部署就发掘金，正文图片会全部裂开。

## 生成发布包

```bash
node tools/publish/build-bundle.mjs <slug> --platform juejin
node tools/publish/build-bundle.mjs <slug> --platform v2ex
```

产物在 `.publish/`（gitignored）：剥掉 frontmatter、figure 占位替换为线上 PNG、
掘金包只带署名行 + 系列目录 + GitHub 源码尾链，无任何首发/转载声明；V2EX 包是短导读帖
（不是全文搬运，其导读性质决定了正文天然包含本站链接，不在此限）。

## 站内互链必须转成平台链接

正文里的「第 NN 篇」在源文中是本站根相对链接（`/zh/posts/<slug>/`、
`/posts/<slug>/`）。生成器会按 `tools/publish/platform-links.json`
（公开文章 id 清单，非凭证）逐链改写，规则同一：

1. 该篇在**目标平台**已发布并登记了 id → 改成平台内 URL
   （掘金 `https://juejin.cn/post/<id>`），把读者留在平台内；
2. 否则该篇在本站已发布 → 保留本站 URL；
3. 两边都没有（尚未写的篇目，源文本就该是纯文本）→ 去掉链接只留锚文字，
   绝不产出死链。

文末系列目录走同一个解析器，行为与正文一致；V2EX 导读没有平台文章 id，
一律落回本站链接。

**发布新篇目后的必做动作**：把平台返回的文章 id 登记进
`platform-links.json`（`平台 → locale → slug`），然后重新生成所有引用它
的旧篇目发布包并更新对应草稿，旧篇正文与系列目录才会指向平台内链接。

系列目录由生成器自动渲染，规则不要手改产物：

- 发布状态判据与站点一致：`src/content/posts/<slug>.<lang>.md` 存在且非 `draft`
  才算已发布。本篇标「本文」（zh）/「this post」（en）并加粗；已发布的其他篇
  带站点链接；未写篇目标「待写」/「upcoming」，不给链接。
- 必须输出合法的松散有序列表：列表标记留在行内加粗之外（写
  `1. **标题（本文）**`，不能写 `**1. 标题**`）。否则掘金解析器把第一条当段落，
  第二条会被吸到同一行。

## 掘金流程（只到草稿，正文走同源 API）

### 登录判定与编辑器入口（2026-11 实测，别再走旧路径）

- **不要用 `document.cookie` 判断登录态**：掘金的 `sessionid` 是 HttpOnly，
  页面 JS 读不到，据此判断会把已登录误判成未登录（已踩坑并被用户纠正）。
  可靠判据：能打开 `https://juejin.cn/creator/home` 创作者中心、页面有头像和
  「写文章」按钮即为已登录；未登录就停止，请用户手动登录，不代填凭证。
- **旧入口 `https://juejin.cn/editor` 已废弃**，访问会被重定向回首页。真实路径：
  创作者中心 `juejin.cn/creator/home` → 点「写文章」→ 新标签打开
  `https://juejin.cn/editor/drafts/<draftId>?v=2`（新建时是 `/editor/drafts/new?v=2`，
  填入标题自动建草稿后 URL 会带上 draftId）。
- **新编辑器是 CodeMirror，UI 粘贴正文走不通**（实测，别再试）：
  - 正文输入层是零尺寸隐藏 `textarea.byte-input__textarea`，hit-test 打不到；
  - 编辑器内部节点没有可点击的 accessibility ref，`snapshot` 在 `.CodeMirror`
    选择器下返回 0 节点；从标题框按 Tab 只会跳到草稿箱按钮，不经过正文。
  - 标题输入框是普通 textbox、有 ref，可以用 UI 填；**正文必须走下面的同源 API**。

### 标准作业顺序

1. chrome 能力连本机 Chrome，按上面的判据确认登录，从创作者中心进编辑器。
2. 用 UI 填标题（读 `…title.txt`，含系列前缀），填完即自动建草稿，从地址栏拿 draftId。
3. 正文不要尝试 UI 粘贴，直接走「同源 API 主通道」写入 mark + html + 摘要。
4. 截图核对：标题、正文小节数、架构图 `naturalWidth` 原图分辨率、文末链接。
5. **停手**。报告草稿链接和核对结果，由用户自己检查并点「发布」。

## V2EX 流程

V2EX 没有草稿 API，只能通过用户自己 Chrome 的登录态操作发帖页
`https://www.v2ex.com/new/create`（分享创造节点；`/new/share_create` 是 404）。

1. 文案来源仍是 `.publish/v2ex-<slug>.zh.md`；用户明确要求时可协助把标题、
   正文填入发帖页并渲染预览核对，但**绝不替用户点「创建」**。
2. 建议节点「分享创造」（作品发布型），最终节点由用户根据当下节点规则决定；
   注意 Anti-Flood 与新账号限制，不连续发多个主题。
3. Cloudflare 人机验证会在操作中途反复弹出，只能交还用户手动通过，不尝试绕过。

### 语法分叉决定图床方案（实测，别再试错）

发帖页右下角「文本标记语法」两档，行为分叉：

- **Default 原生格式（syntax=0）**：`i.imgur.com` / `i.v2ex.co` 的图片裸链
  自动转内嵌 `<img class="embedded_image">`；YouTube / Vimeo 视频裸链自动转
  内嵌播放器；GitHub 附件图链只渲染成链接；HTML / `<iframe>` 被转义。
- **Markdown（syntax=1）**：GitHub 图链可用 `![]()` 内嵌，但 YouTube 只给链接。
- 要「图片 + 视频都内嵌」，唯一组合：**原生格式 + 图放 imgur + YouTube 裸链**。

### 图床：imgur（i.v2ex.co 不可用）

- 官方图床 `i.v2ex.co` 的 `/i/upload?qqfile=` 接口需要账户充值，返回
  「你需要先充值」，不要在这条路上花时间。
- imgur 上传（登录态可能已过期，匿名也能用，URL 效果相同）：
  1. 本地图先拿一个公网可达 URL 做中转：`gh release upload <tag> <file>`
     传到 GitHub Release（附件 Content-Type 强制 octet-stream，不影响被抓取）。
  2. Chrome 打开 `https://imgur.com/upload`，在 **「Paste image or URL」**
     输入框粘贴公网图链并回车，让 imgur 服务器抓取。不要操控
     `input[type=file]`（React 重挂载后 0 尺寸、a11y 树丢失）；旧
     `/upload` multipart 接口已 410。
  3. 成功后跳转到 `https://imgur.com/a/<albumid>`，正文要用的直链是
     `https://i.imgur.com/<id>.png`（页面 DOM 里能读到）。匿名上传的图不在
     账号下，登录后可在该页认领。
- 直链必须验证后再写进文案：`curl -sIL` 确认 200 + `content-type: image/*`，
  下载后用 `sips -g pixelWidth -g pixelHeight` 确认是原图分辨率。
- 截图内容在发帖前由用户审核；用户指出敏感内容时整图重传换新 URL，
  不复用旧链，不做局部裁剪糊一下。

### 视频：YouTube 裸链

- 正文里放 `https://www.youtube.com/watch?v=<id>` 裸链，原生格式自动转播放器。
- V2EX 嵌入播放器无法锁定清晰度，在视频链接前用一句话提示读者点齿轮切 1080p。
- YouTube 不支持替换视频文件保留同一个 video id，改片必须重传换新 id，
  文案里的链接同步替换。

### 发帖前预览核对（自动化只做到这一步）

点发帖页「预览」后用 DOM 实测，不能只看编辑器纯文本（图和视频只在预览渲染）：

- 图片：`document.querySelectorAll('.markdown_body img')` 的 `src` 与
  `naturalWidth` 应为原始分辨率；
- 视频：`.markdown_body iframe[src*=youtube]` 存在且尺寸非 0（约 750×422）；
- 滚动到视频位置截图确认封面和播放按钮真实渲染（iframe 区域可能空白）。
- 核对完停手，由用户本人点「创建」。

## 同源 API 主通道：直写草稿（正文的默认路径，不是备用）

在已登录的 juejin.cn 标签页里用页面 `fetch` 调官方接口，**必须带
`credentials: 'include'`**（不带会返回 `err_no 403 must login`，已踩坑）；
cookie 留在浏览器自己的 jar，不导出、不落盘、不要求用户提供。以下事实均由实测
得到，不要相信第三方 MCP/文档的相反假设：

- 先读后写：新建草稿（填标题自动产生 draftId，在编辑器地址栏）后，先调
  `article_draft/detail`（body `{draft_id}`）读回全字段，按原值回填，避免漏字段。
  实测新草稿无 `pics` 字段，不要硬造；以 detail 实际返回的键为准。
- `article_draft/update` 是**整单替换，不是部分更新**：请求体必须带全字段
  （id、title、mark_content、html_content、brief_content、category_id、tag_ids、
  link_url、cover_image、is_gfw、is_english、is_original、edit_type、theme_ids，
  以及 detail 里实际存在的其他键）。只传 id+某字段会把其余字段清空（已踩坑）。
- `tag_ids` 必须是**字符串数组**（如 `["7516396389476401162"]`），发数字会报
  `cannot unmarshal number into ... of type string`。标签/分类 ID 是 19 位
  大整数，超过 JS 安全整数：不能 `JSON.parse` 后当 number 用（末几位会被改写成
  000），必须从 detail 的**原始响应文本**用正则提取精确字符串，再以字符串回传，
  否则会清掉作者已选的分类标签。
- `html_content` **没有被废弃，它就是发布/编辑器渲染的正文**。必须同时写
  `mark_content`（Markdown）和渲染好的 `html_content`，否则编辑器正文显示成
  占位符。渲染用 markdown-it + markdown-it-footnote（临时目录 npx，不入仓库）。
- 写完后必须**立刻关闭该草稿的编辑器标签页**：编辑器会自动保存其内存状态，
  若它打开时正文是旧的/占位的，会反向覆盖 API 刚写入的内容。
- `is_original` 在草稿阶段不可写（接口返回成功但值不变）；原创/转载开关在发布弹窗
  由作者本人按实际情况选择，skill 不预设、不代选，只在交还发布动作时如实说明该文章
  在本站是否已有副本这一事实，不替作者做合规判断。
- 大文本不要手抄进 evaluate（视觉混淆字符会导致静默错字；嵌套模板字符串里的
  正则转义也容易写坏，判断字符串包含关系优先用 `indexOf` 而不是正则字面量）。
  可靠传输：secret gist 暂存 → 页面
  `fetch('https://gist.githubusercontent.com/<user>/<id>/raw/<file>')`
  （CORS 开放）→ 页内 sha256 与本地比对 → 成功后**立即
  `gh gist delete <id> --yes`**。回读 detail 接口，按 mark/html 双 sha256
  核验一致后才算完（2026-11 实测双 sha 与本地字节级一致）。
- 掘金没有页头眉题，系列归属放进**草稿标题**，不放正文：生成器除正文包
  外另写 `<platform>-<slug>.<lang>.title.txt`，形如中文
  `《Agent 是如何工作的》01｜本篇标题`、英文 `How Agents Work 01 | Title`。
  API 更新时标题字段读这个文件；正文用本站裸标题，两者不要混用。
  本站文章标题本身不加此前缀。
- 端点：草稿列表是 `article_draft/list_by_user`（`list` 路由不存在）；
  详情是 `article_draft/detail`，正文在 `data.article_draft`；
  删除是 `article_draft/delete`，请求体用 `{draft_id}`（用 `{id}` 会报
  err_no 2，第三方 MCP 这里也写错了）。删除不可逆，删前必须用 detail 核对
  目标 id 的 mark/html 长度，确认是废稿再删，删后 list 复核只剩一篇。

### 为什么不用社区掘金 MCP（2026-12 评估结论）

业界有现成社区方案（如 `iceycn/juejin-release-mcp`，封装的接口与本通道相同），
但它要求把 `sessionid` 手动导出并明文写进 MCP 配置的 `JUEJIN_COOKIE` 环境变量，
违反本 skill「不碰凭证、只用 Chrome 登录态」铁律，且其 `publish_article` 会
自动发布、越过「只建草稿」边界。TRAE 插件市场未上架该类插件。故保留零凭证的
页面同源 fetch 方案；若作者将来明确接受 cookie 落盘，再重新评估引入。

## 发布元数据（建草稿时一并写对，别留给发布弹窗）

发布弹窗（截图那一层）有这些字段，建草稿时就要通过 API 写对，否则掘金会用
错误默认值（如摘要去抓正文开头）。生成器已为部分字段产出 sidecar
（都在 gitignored 的 `.publish/`）：

| 弹窗字段 | 草稿接口字段 | 取值与处理 |
|---|---|---|
| 标题 | `title` | 读 `…title.txt`（含系列前缀），不用本站裸标题 |
| 编辑摘要（≤100 字） | `brief_content` | 读 `…brief.txt`，取自文章 frontmatter `description` 截断 100 字。**严禁留空**，留空掘金会抓正文前几句（导语/署名），抓出来是错的 |
| 分类（必选） | `category_id` | 默认 `'0'`（未选）。分类由作者在发布弹窗确认；建议本篇选「人工智能」，但**不替作者定**，可建议不代选 |
| 添加标签 | `tag_ids` | 掘金标签是平台受控词表，ID 需现场从 `tag_api/v1/query_tag_list` 查，不要写死。Agent 类可建议 `Agent`，最终作者定 |
| 文章封面 | `cover_image` | 可不传（首页信息流用，建议 192×128）。需要时由作者提供，不擅自抓图 |
| 收录专栏 / 创作话题 | `theme_ids` | 可选项，作者本人决定，默认空数组 |
| 原创开关 | `is_original` | 草稿接口**写不进去**（实测恒为 1）。发布弹窗由作者本人选择；skill 不代选，只如实告知本站是否已有同文副本 |

要点：

- 建/改草稿的 API 调用里，`brief_content` 必须用 brief sidecar 填好；
  每次都走整单替换，缺字段即被清空，所以上表字段每次都要带。
- 分类 ID、标签 ID 不进仓库、不写死在脚本里：它们是平台侧会变的受控词表，
  需要时在已登录页用接口实时查。
- 封面、专栏、话题属于编辑判断，skill 只提示，不替作者决定。

## 最终发布（只能由作者本人完成）

skill 的边界到"草稿元数据正确、可直接发布"为止。最后一步明确交还作者：

1. 作者打开草稿 → 点「发布」打开弹窗。
2. 作者核对：分类、标签、原创/转载开关（按实际情况自行选择）、封面/专栏/话题（可选）、摘要。
3. 作者本人点「确定并发布」。
agent 不点发布、不模拟确认、不调用 `article/publish`。

## 出问题时

- 掘金编辑器再次改版导致 DOM/接口变化：停下来报告差异，不要在旧选择器上反复试错；
  同源 API 通道的每条铁律（只草稿、`credentials:'include'`、不导出 cookie、
  双 sha 核验、关编辑器标签）照做，失效的字段以新的 detail 实测返回为准。
- 图片 404：先让站点部署完成，不允许先发后补图。
