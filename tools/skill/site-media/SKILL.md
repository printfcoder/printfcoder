---
name: site-media
description: 管理 printfcoder 站点文章引用的大型二进制媒体（当前主要是视频）。视频与超过 1MB 的二进制不进 git，统一托管在 Cloudflare R2（出口流量免费），通过 wrangler 上传，文章只引用公开 URL。负责上传、覆盖、登记 manifest 与上传后可达性校验。
---

# site-media — 视频等大文件托管（Cloudflare R2）

写作规则以 `docs/writing-guide.md` 为准；本 skill 只管媒体文件放哪、怎么引用。

## 铁律

1. 视频与 >1MB 的二进制不进仓库：不进 `public/`，不用 git LFS，不复制进 `src/`。
   PNG 架构图等小图仍随仓提交，规则不变。源文件留在仓库外（deliverables、
   下载目录等），上传命令接收绝对路径。
2. 唯一托管位是 Cloudflare R2 bucket（名字见 `tools/media/options.json`）。
   R2 出口流量免费，存储免费额度 10GB/月，本站点用量长期在免费层。
3. 用本机 wrangler 与用户自己的凭证，不读取、不存储、不打印 token。
   未认证时停下，交还用户完成一次性配置（见下）。
4. 上传后必须验证公开 URL 返回 200、Content-Type 正确，再更新 manifest；
   未验证的链接不写进文章。
5. 删除远端对象是不可逆操作，必须用户明确点名文件；skill 不提供自动清理。

## 一次性配置（只做一次）

凭证的唯一存放位是 env 仓的 git-crypt 文件
`peers-touch-infra/cloudflare/runtime.env`（另有 inventory.yml 记录
bucket 与公开域名）。不写 `~/.zshrc`，不复制进本站点仓。

1. Cloudflare 控制台启用 R2（首次需绑卡验证，本站用量在免费层，不会实际扣费；
   支持银联信用卡）。
2. 建 API Token：R2 模板（权限 R2 编辑），把 token 与 Account ID 填入
   env 仓的 `runtime.env`，非密信息（公开域名等）同步进 `inventory.yml`。
3. 建 bucket 并开启公开访问（r2.dev 托管域名，零配置 HTTPS）：

   ```bash
   npx wrangler@4 r2 bucket create printfcoder-media
   npx wrangler@4 r2 bucket dev-url allow printfcoder-media
   ```

   公开域名形如 `https://pub-<hash>.r2.dev`，同时填进 env 仓 inventory.yml
   与本站点 `tools/media/options.json` 的 `publicBaseUrl`（非密钥，可提交）。
   以后视频变多或要自定义域名时，换成绑在自己域名下的公开 URL，
   只改这一处基址，文章结构不动。

上传前从 env 仓载入凭证（shell-safe 字面量，`set -a` 导出，不执行）：

```bash
set -a
source /path/to/env/peers-touch-infra/cloudflare/runtime.env
set +a
```

## 命名与覆盖

- 对象 key 带文章 slug：`<slug>/<name>`，例：`trae-peers-film/peers-touch-film.mp4`。
- 内容有变优先换文件名（加 `-v2` 等），避免 CDN/浏览器缓存让读者拿到旧版；
  同名覆盖（`--force`）只用于纠错重传。
- manifest 已存在同 key 且 sha256 不同时，脚本默认拒绝，要求显式 `--force`。

## 用法

```bash
pnpm media:upload /abs/path/to/file.mp4 --slug trae-peers-film \
  [--name peers-touch-film.mp4] [--purpose "系列 00 引子视频"] [--force]
```

脚本按顺序：校验凭证 → 计算 sha256/字节数 → wrangler 上传并显式设置
Content-Type → `curl` 校验公开链接 → 回写 `tools/media/manifest.json` →
打印可直接粘贴的 `<video>` 标签。manifest 入 git，媒体不入 git。

## 文章中的引用

```html
<video controls preload="metadata" style="width:100%;height:auto"
  src="https://pub-<hash>.r2.dev/trae-peers-film/peers-touch-film.mp4">
</video>
```

不自动播放、不加静音循环；`preload="metadata"` 省流量。

## 出问题时

- `wrangler` 报未认证：检查两个环境变量是否在当前 shell 生效，不代填 token。
- 公开链接 403/404：先确认 bucket 已 `dev-url allow`，等几秒传播后重试；
  仍失败就停下报告，不把未验证链接写进文章。
- r2.dev 在某个网络不可达：记录为已知限制；自定义域名是后续选项，
  不在单次上传任务里临时搭。
