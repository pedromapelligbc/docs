#!/usr/bin/env node
/**
 * Validates docs.json, MDX frontmatter, internal links, assets and OpenAPI
 * references. Run with `npm run validate`.
 */
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { validateDocs } from './lib/docs-validation.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRECTORIES = new Set(['node_modules', 'scripts', 'snippets']);
const isSkipped = (name) => name.startsWith('.') || SKIP_DIRECTORIES.has(name);
const PAGE_EXTENSIONS = new Set(['.mdx', '.md']);

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (isSkipped(entry.name)) continue;
      files.push(...(await walk(absolute)));
    } else {
      files.push(absolute);
    }
  }
  return files;
}

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

async function readOptionalJson(file) {
  try {
    return await readJson(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function main() {
  const docsJson = await readJson(path.join(ROOT, 'docs.json'));
  const ignore = (await readOptionalJson(path.join(ROOT, '.docs-validate.json'))) ?? {};
  const openApi = await readOptionalJson(path.join(ROOT, 'api-reference', 'openapi.json'));

  const pages = new Map();
  const assets = new Set();
  for (const file of await walk(ROOT)) {
    const relative = path.relative(ROOT, file);
    const extension = path.extname(file).toLowerCase();
    if (PAGE_EXTENSIONS.has(extension)) {
      if (relative.toLowerCase() === 'readme.md') continue;
      pages.set(relative.slice(0, -extension.length), await readFile(file, 'utf8'));
    } else {
      assets.add(`/${relative}`);
    }
  }

  const { errors, warnings } = validateDocs({ docsJson, pages, assets, openApi, ignore });

  for (const warning of warnings) console.warn(`warning: ${warning}`);
  for (const error of errors) console.error(`error: ${error}`);

  console.log(
    `\nChecked ${pages.size} pages and ${assets.size} assets: ${errors.length} error(s), ${warnings.length} warning(s).`,
  );
  if (errors.length > 0) process.exitCode = 1;
}

await main();
