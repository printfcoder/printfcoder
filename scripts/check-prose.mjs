#!/usr/bin/env node
// Natural-language gate for posts.
//
// i18n/structure gates cannot tell whether prose is readable to a person.
// This check enforces the parts of docs/writing-guide.md §6 (rules 13-14)
// that are mechanically decidable:
//   1. banned reader-hostile jargon (author-internal shorthand and business
//      buzzwords) — the writer must say it in plain language;
//   2. clauses that run too long without a pause, which is a reliable signal
//      of a sentence nobody can parse in one breath.
//
// Scope: narrative prose in src/content/posts. Excluded: frontmatter, fenced
// code blocks, inline code, links' URL parts, and the footnote reference zone
// (references may carry file paths and symbols by design). Figure captions are
// reader-facing and therefore checked.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const POSTS_DIR = 'src/content/posts';
// One uninterrupted Chinese clause longer than this (in non-space characters)
// is treated as a run-on. The current corpus tops out around 38.
const ZH_CLAUSE_LIMIT = 45;
// One English segment without a comma/semicolon longer than this many words.
const EN_WORD_LIMIT = 45;

const BANNED_ZH = [
  { re: /示意/g, why: '“示意/示意简化”是作者黑话；要直接说明省略了什么、顺序是否压缩、是不是真实抓包' },
  { re: /归并/g, why: '“归并”是内部说法；写成“画到一张图上 / 把两层画成一层”' },
  { re: /同构/g, why: '直接说“结构相同的环节”，不要用数学词“同构”' },
  { re: /抓手|赋能|颗粒度|拉通|打法|闭环(?!图)/g, why: '互联网黑话，本站文风禁用' },
  { re: /露面/g, why: '“让它露面”是作者口吻；用“点到为止 / 先提一句”' },
];

const BANNED_EN = [
  { re: /simplified for illustration/gi, why: 'say plainly what was omitted and whether it is a verbatim capture' },
  { re: /authorial\b/gi, why: 'writer-internal word; say it in plain terms' },
  { re: /isomorphic\b/gi, why: 'use "parts with the same shape", not "isomorphic"' },
];

function narrative(raw) {
  return raw
    .replace(/^---[\s\S]*?---/, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\[\^[^\n]*$/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`[^`]*`/g, ' ')
    .replace(/\[\^[^\]]+\]/g, '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<[^>]+>/g, ' ');
}

const failures = [];

function checkZh(file, raw) {
  const text = narrative(raw);
  text.split('\n').forEach((line, i) => {
    for (const { re, why } of BANNED_ZH) {
      const m = re.exec(line);
      if (m) failures.push(`${file}:${i + 1} 禁用表达「${m[0]}」— ${why}`);
    }
  });
  const clauses = text
    .split(/[，；、。！？：…—\n（）()「」“”"'\s]+/)
    .map((c) => [...c].filter((ch) => /\S/.test(ch)).length);
  clauses.forEach((len) => {
    if (len > ZH_CLAUSE_LIMIT) {
      failures.push(`${file} 出现 ${len} 字无停顿长句（上限 ${ZH_CLAUSE_LIMIT}）；拆句或加逗号`);
    }
  });
}

function checkEn(file, raw) {
  const text = narrative(raw);
  for (const { re, why } of BANNED_EN) {
    const m = re.exec(text);
    if (m) failures.push(`${file} banned wording "${m[0]}" — ${why}`);
  }
  for (const segment of text.split(/[,;:.!?\n—–-]+/)) {
    const words = segment.trim().split(/\s+/).filter(Boolean).length;
    if (words > EN_WORD_LIMIT) {
      failures.push(`${file} segment of ${words} words without a comma (limit ${EN_WORD_LIMIT}); split it`);
    }
  }
}

const files = readdirSync(POSTS_DIR).filter((f) => f.endsWith('.md'));
for (const file of files) {
  const raw = readFileSync(join(POSTS_DIR, file), 'utf8');
  if (file.endsWith('.zh.md')) checkZh(file, raw);
  else checkEn(file, raw);
}

if (failures.length) {
  console.error('Prose gate failed:\n');
  for (const f of failures) console.error(`- ${f}`);
  console.error('\nSee docs/writing-guide.md §6 rules 13-14. Plain language is mandatory.');
  process.exit(1);
}
console.log(`✓ Prose gate passed (${files.length} posts): no banned jargon, no run-on clauses.`);
