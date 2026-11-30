#!/usr/bin/env node
// Build a paste-ready syndication bundle from one authored post.
//
// The post Markdown stays the single source of truth. This script only:
//   1. strips frontmatter,
//   2. rewrites diagram figure placeholders to committed PNG URLs,
//   3. rewrites in-body cross-post links for the target platform,
//   4. prepends a canonical-source header,
//   5. appends series index + GitHub links (juejin full repost),
//      or produces a short index topic (v2ex forum post).
//
// Usage:
//   node tools/publish/build-bundle.mjs <slug> --platform juejin [--locale zh]
//   node tools/publish/build-bundle.mjs <slug> --platform v2ex   [--locale zh]
//
// Output: .publish/<platform>-<slug>.<locale>.md (gitignored).
// Nothing is uploaded — publishing is always a manual, human-confirmed step.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '..', '..');

const SITE = 'https://me.shux.me';
const GITHUB = 'https://github.com/printfcoder/printfcoder';

// Public external-platform article ids per locale/slug (see the file header
// for the maintenance rule). Missing file or key means "no platform copy".
const PLATFORM_LINKS_PATH = join(here, 'platform-links.json');
function loadPlatformLinks() {
  if (!existsSync(PLATFORM_LINKS_PATH)) return {};
  return JSON.parse(readFileSync(PLATFORM_LINKS_PATH, 'utf8'));
}
const PLATFORM_URL_BUILDERS = {
  juejin: (id) => `https://juejin.cn/post/${id}`,
};

function parseArgs(argv) {
  const [slug, ...rest] = argv;
  const args = { slug, platform: null, locale: 'zh' };
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--platform') args.platform = rest[i + 1];
    if (rest[i] === '--locale') args.locale = rest[i + 1];
  }
  if (!slug || !['juejin', 'v2ex'].includes(args.platform)) {
    console.error('Usage: build-bundle.mjs <slug> --platform juejin|v2ex [--locale zh|en]');
    process.exit(1);
  }
  if (!['zh', 'en'].includes(args.locale)) {
    console.error(`Unsupported locale: ${args.locale}`);
    process.exit(1);
  }
  return args;
}

function splitFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) throw new Error('frontmatter not found');
  return { fm: match[1], body: match[2].trim() };
}

const field = (fm, name) => {
  const m = fm.match(new RegExp(`^${name}:\\s*(.+?)\\s*$`, 'm'));
  return m ? m[1].trim().replace(/^['"]|['"]$/g, '') : null;
};

function rewriteFigures(markdown, locale) {
  return markdown.replace(
    /<figure[^>]*class="diagram-embed"[^>]*data-slug="([^"]+)"[^>]*>\s*<figcaption>([\s\S]*?)<\/figcaption>\s*<\/figure>/g,
    (_full, slug, caption) =>
      `![${caption.trim()}](${SITE}/architecture-assets/${slug}.${locale}.png)`,
  );
}

function loadSeries(slug) {
  const registry = JSON.parse(
    readFileSync(join(appRoot, 'src', 'data', 'series.json'), 'utf8'),
  );
  return registry.find((s) => s.slug === slug) || null;
}

// Same publication predicate as the site (src/pages/*/posts/[...slug].astro):
// a series part counts as published only when its localized post file exists
// and is not marked draft. Kept filesystem-based so status can never drift
// from the actual content collection.
function isPartPublished(partSlug, locale) {
  const path = join(appRoot, 'src', 'content', 'posts', `${partSlug}.${locale}.md`);
  if (!existsSync(path)) return false;
  const { fm } = splitFrontmatter(readFileSync(path, 'utf8'));
  return field(fm, 'draft') !== 'true';
}

const SERIES_LABELS = {
  zh: {
    heading: (t) => `**《${t}》系列**`,
    planned: '计划篇目：',
    current: '（本文）',
    upcoming: '（待写）',
  },
  en: {
    heading: (t) => `**Series: ${t}**`,
    planned: 'Planned parts:',
    current: ' (this post)',
    upcoming: ' (upcoming)',
  },
};

// Render the series index as a valid loose ordered list. The list marker must
// stay outside inline emphasis: a line like "**1. title**" is a paragraph, and
// the following "2." line then gets absorbed onto the same visual line.
function renderSeriesParts(series, currentSlug, locale, platform, platformLinks) {
  const labels = SERIES_LABELS[locale];
  return series.parts
    .map((part, i) => {
      const title = part.title[locale];
      if (part.slug === currentSlug) {
        return `${i + 1}. **${title}${labels.current}**`;
      }
      const href = resolvePartHref(part.slug, locale, platform, platformLinks);
      if (href) {
        return `${i + 1}. [${title}](${href})`;
      }
      return `${i + 1}. ${title}${labels.upcoming}`;
    })
    .join('\n\n');
}

function renderSeriesIndex(series, currentSlug, locale, platform, platformLinks) {
  const labels = SERIES_LABELS[locale];
  return [
    labels.heading(series.title[locale]),
    '',
    renderSeriesParts(series, currentSlug, locale, platform, platformLinks),
  ].join('\n');
}

function postUrl(slug, locale) {
  return locale === 'zh' ? `${SITE}/zh/posts/${slug}/` : `${SITE}/posts/${slug}/`;
}

// Resolve one series-part href for the target platform:
//   1. a published copy on the platform itself (keeps readers in-platform);
//   2. else the own-site URL when the part is published there;
//   3. else null (link must be dropped to plain text).
function resolvePartHref(partSlug, locale, platform, platformLinks) {
  const platformId = platformLinks?.[platform]?.[locale]?.[partSlug];
  if (platformId && PLATFORM_URL_BUILDERS[platform]) {
    return PLATFORM_URL_BUILDERS[platform](platformId);
  }
  return isPartPublished(partSlug, locale) ? postUrl(partSlug, locale) : null;
}

// Recognize an authored internal post link and return its slug, or null.
// Accepts root-relative (/posts/<slug>/, /zh/posts/<slug>/), absolute
// me.shux.me equivalents, and sibling .md links.
function parseInternalPostHref(href, locale) {
  const rootRelative = new RegExp(`^/(?:zh/)?posts/([a-z0-9-]+)/?$`);
  let path = href;
  if (/^https?:\/\//.test(href)) {
    try {
      const url = new URL(href);
      if (url.host !== 'me.shux.me') return null;
      path = url.pathname;
    } catch {
      return null;
    }
  }
  const rootMatch = path.match(rootRelative);
  if (rootMatch) return rootMatch[1];
  const sibling = new RegExp(`^\\.?/?([a-z0-9-]+)\\.${locale}\\.md$`);
  const sibMatch = href.match(sibling);
  return sibMatch ? sibMatch[1] : null;
}

// Rewrite in-body cross-post links for the platform. Unresolved targets
// (part not published anywhere) become plain anchor text, never a dead link.
function rewritePostLinks(markdown, locale, platform, platformLinks) {
  return markdown.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (full, anchor, href) => {
    const partSlug = parseInternalPostHref(href, locale);
    if (!partSlug) return full;
    const resolved = resolvePartHref(partSlug, locale, platform, platformLinks);
    return resolved ? `[${anchor}](${resolved})` : anchor;
  });
}

function blogUrl(locale) {
  return locale === 'zh' ? `${SITE}/zh/blog` : `${SITE}/blog`;
}

// Juejin has no page-top series kicker, so series membership is carried in the
// draft title: 《系列名》NN｜本篇标题. The site title and the canonical link in
// the body keep the bare article title.
function juejinTitle(fm, slug, locale) {
  const title = field(fm, 'title');
  const seriesSlug = field(fm, 'series');
  if (!seriesSlug) return title;
  const series = loadSeries(seriesSlug);
  if (!series) return title;
  const index = series.parts.findIndex((p) => p.slug === slug);
  if (index < 0) return title;
  const num = String(index + 1).padStart(2, '0');
  if (locale === 'zh') {
    return `《${series.title.zh}》${num}｜${title}`;
  }
  const seriesName = series.title.en.replace(/\b\w/g, (c) => c.toUpperCase());
  return `${seriesName} ${num} | ${title}`;
}

const AUTHORSHIP_LABELS = {
  zh: { human: '人手撰写', 'human-ai': '人机共著（AI 参与研究与起草，作者逐条审定）' },
  en: { human: 'Written by hand', 'human-ai': 'Human + AI (AI assisted research and drafting; the author verified every claim)' },
};

function juejinBundle({ fm, body, slug, locale, platform, platformLinks }) {
  const title = field(fm, 'title');
  const seriesSlug = field(fm, 'series');
  const lines = [];

  lines.push(
    `> 本文首发于个人站点：[《${title}》](${postUrl(slug, locale)})。` +
      '掘金版保留全部正文与图示；后续篇目在个人站点更新，转载请注明出处。',
    '',
  );

  // Juejin has no frontmatter badge, so carry the authorship declaration as a
  // muted line directly under the canonical notice.
  const authorship = field(fm, 'authorship');
  const authorLabel = AUTHORSHIP_LABELS[locale][authorship];
  if (authorLabel) {
    lines.push(`<small>${authorLabel}</small>`, '', '---', '');
  }

  lines.push(body);

  if (seriesSlug) {
    const series = loadSeries(seriesSlug);
    if (series) {
      lines.push('', '---', '', renderSeriesIndex(series, slug, locale, platform, platformLinks));
    }
  }

  lines.push(
    '',
    '---',
    '',
    `系列目录与后续更新：[me.shux.me 博客](${blogUrl(locale)})  `,
    `文章与图示源码：[printfcoder on GitHub](${GITHUB})`,
  );

  return lines.join('\n');
}

function v2exBundle({ fm, slug, locale, platform, platformLinks }) {
  const title = field(fm, 'title');
  const description = field(fm, 'description');
  const seriesSlug = field(fm, 'series');
  const series = seriesSlug ? loadSeries(seriesSlug) : null;

  const lines = [];
  lines.push(
    `我在写一个系列《${series?.title.zh ?? 'Agent 是如何工作的'}》，刚发了第一篇：[《${title}》](${postUrl(slug, locale)})。`,
    '',
    description,
    '',
  );

  if (series) {
    lines.push(SERIES_LABELS[locale].planned, '', renderSeriesParts(series, slug, locale, platform, platformLinks), '');
  }

  lines.push(
    `全文、架构图（可交互）和后续更新都在个人站点：${blogUrl(locale)}  `,
    `文章与图示源码在 GitHub：${GITHUB}`,
    '',
    '欢迎对内容和论点拍砖。',
  );

  return lines.join('\n');
}

const { slug, platform, locale } = parseArgs(process.argv.slice(2));
const postPath = join(appRoot, 'src', 'content', 'posts', `${slug}.${locale}.md`);
if (!existsSync(postPath)) {
  console.error(`Post not found: ${postPath}`);
  process.exit(1);
}

const raw = readFileSync(postPath, 'utf8');
const { fm, body } = splitFrontmatter(raw);
if (field(fm, 'draft') === 'true') {
  console.error('Refusing to bundle a draft.');
  process.exit(1);
}

const platformLinks = loadPlatformLinks();
const rewritten = rewritePostLinks(rewriteFigures(body, locale), locale, platform, platformLinks);
const bundle =
  platform === 'juejin'
    ? juejinBundle({ fm, body: rewritten, slug, locale, platform, platformLinks })
    : v2exBundle({ fm, body: rewritten, slug, locale, platform, platformLinks });

const outDir = join(appRoot, '.publish');
mkdirSync(outDir, { recursive: true });
const outPath = join(outDir, `${platform}-${slug}.${locale}.md`);
writeFileSync(outPath, `${bundle}\n`);

const title = field(fm, 'title');
console.log(`bundle written: ${outPath}`);
if (platform === 'juejin') {
  // Juejin carries series membership in the draft title; write it next to the
  // bundle so the API sync step sets the title field (the body's canonical
  // link still uses the bare title).
  const jTitle = juejinTitle(fm, slug, locale);
  writeFileSync(join(outDir, `${platform}-${slug}.${locale}.title.txt`), `${jTitle}\n`);
  // Juejin's publish dialog fills brief_content from the body's first lines
  // when it is empty, which grabs the wrong text. Pin it to the post's
  // frontmatter description (dialog limit is 100 chars).
  const desc = (field(fm, 'description') || '').trim().slice(0, 100);
  writeFileSync(join(outDir, `${platform}-${slug}.${locale}.brief.txt`), `${desc}\n`);
  console.log(`site title:  ${title}`);
  console.log(`juejin title: ${jTitle}`);
  console.log(`juejin brief: ${desc} (${desc.length}/100)`);
} else {
  console.log(`title: ${title}`);
  console.log('suggested node: /go/create (程序员) — review node rules before posting');
}
