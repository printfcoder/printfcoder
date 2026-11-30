#!/usr/bin/env node
// Upload one large media file to Cloudflare R2, verify its public URL, and
// register it in tools/media/manifest.json. The binary itself never enters
// git; credentials come from the environment and are never read or printed.
//
// Usage:
//   node tools/media/upload.mjs /abs/path/file.mp4 --slug <slug>
//     [--name file.mp4] [--purpose "why this asset exists"] [--force]
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const optionsPath = join(here, 'options.json');
const manifestPath = join(here, 'manifest.json');
const WRANGLER = ['--yes', 'wrangler@4'];

const CONTENT_TYPES = new Map([
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.mov', 'video/quicktime'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
]);

function fail(message) {
  console.error(`site-media: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const out = { force: false };
  let file;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--force') out.force = true;
    else if (arg.startsWith('--')) out[arg.slice(2)] = argv[++i];
    else if (!file) file = resolve(arg);
  }
  return { file, flags: out };
}

const { file, flags } = parseArgs(process.argv.slice(2));
if (!file) fail('usage: upload.mjs <file> --slug <slug> [--name] [--purpose] [--force]');
if (!existsSync(file)) fail(`file not found: ${file}`);
if (!flags.slug) fail('--slug is required (groups keys by article/series)');

const options = JSON.parse(readFileSync(optionsPath, 'utf8'));
const bucket = options.bucket;
const publicBaseUrl = (options.publicBaseUrl || '').replace(/\/+$/, '');
if (!bucket) fail('tools/media/options.json is missing bucket');

if (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID) {
  fail(
    'Cloudflare credentials missing. Export CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID '
      + 'in your shell first; see tools/skill/site-media/SKILL.md for one-time setup.',
  );
}

const name = flags.name || basename(file);
const contentType = CONTENT_TYPES.get(extname(file).toLowerCase());
if (!contentType) fail(`unsupported extension ${extname(file)}; extend CONTENT_TYPES for this type`);
const key = `${flags.slug}/${name}`;
const bytes = statSync(file).size;
const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');

let manifest = { bucket, files: [] };
if (existsSync(manifestPath)) manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const existing = manifest.files.find((entry) => entry.key === key);
if (existing && existing.sha256 !== sha256 && !flags.force) {
  fail(
    `${key} already exists with a different sha256.\n`
      + `Prefer a versioned file name (-v2); re-upload the same name only to correct an error, `
      + `and pass --force to acknowledge it.`,
  );
}

console.log(`uploading ${name} (${bytes} bytes) -> r2://${bucket}/${key}`);
execFileSync(
  'npx',
  [
    ...WRANGLER,
    'r2', 'object', 'put',
    `${bucket}/${key}`,
    '--file', file,
    '--content-type', contentType,
    '--cache-control', 'public, max-age=86400',
    '--remote',
  ],
  { stdio: 'inherit' },
);

if (!publicBaseUrl) {
  console.log(
    'upload done, but options.json publicBaseUrl is empty. Enable public access '
      + '(`wrangler r2 bucket dev-url allow`) and fill in the pub-*.r2.dev URL, '
      + 'then verify the link manually before using it in an article.',
  );
  process.exit(0);
}

const url = `${publicBaseUrl}/${key}`;
let probe;
try {
  probe = execFileSync(
    'curl',
    ['-s', '-o', '/dev/null', '-L', '-w', '%{http_code} %{content_type}', url],
    { encoding: 'utf8' },
  ).trim();
} catch {
  fail(`HEAD probe failed for ${url}`);
}
const [code, type] = probe.split(' ');
if (code !== '200') fail(`public URL returned ${code}: ${url}`);
if (!type.startsWith(contentType.split('/')[0])) {
  fail(`content-type mismatch at public URL (got ${type}, expected ${contentType}): ${url}`);
}

const record = {
  slug: flags.slug,
  key,
  name,
  bytes,
  sha256,
  contentType,
  purpose: flags.purpose || '',
  uploadedAt: new Date().toISOString(),
  url,
};
manifest.bucket = bucket;
manifest.files = manifest.files.filter((entry) => entry.key !== key).concat(record).sort((a, b) => a.key.localeCompare(b.key));
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

console.log(`verified ${code} ${type}`);
console.log(`manifest updated: ${manifestPath}`);
console.log('\nPaste into the article:');
console.log(
  `<video controls preload="metadata" style="width:100%;height:auto" src="${url}"></video>`,
);
