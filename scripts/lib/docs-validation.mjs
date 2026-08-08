/**
 * Pure validation helpers for a Mintlify documentation site.
 *
 * Everything in this module is filesystem free: callers pass in already read
 * data so the rules can be unit tested without touching disk.
 */

const CODE_FENCE = /^[ \t]*(`{3,}|~{3,})/;
const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

/** Blanks out fenced code blocks and inline code, preserving line numbers, so examples are not treated as real links. */
export function stripCode(content) {
  const lines = content.split('\n');
  const kept = [];
  let fence = null;
  for (const line of lines) {
    const match = CODE_FENCE.exec(line);
    if (fence) {
      if (match && line.trimStart().startsWith(fence)) fence = null;
      kept.push('');
      continue;
    }
    if (match) {
      fence = match[1];
      kept.push('');
      continue;
    }
    kept.push(line.replace(/`[^`]*`/g, ''));
  }
  return kept.join('\n');
}

/** Parses the YAML-ish frontmatter block of an MDX file into a flat object. */
export function parseFrontmatter(content) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!match) return null;
  const data = {};
  for (const line of match[1].split('\n')) {
    const entry = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!entry) continue;
    const value = entry[2].trim().replace(/^['"]|['"]$/g, '');
    data[entry[1]] = value;
  }
  return data;
}

/** Collects every page reference from the `navigation` tree of docs.json. */
export function collectNavigationPages(docsJson) {
  const pages = [];
  const walk = (node) => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'pages' && Array.isArray(value)) {
        for (const page of value) {
          if (typeof page === 'string') pages.push(page);
          else walk(page);
        }
        continue;
      }
      walk(value);
    }
  };
  walk(docsJson.navigation ?? {});
  return pages;
}

/** Collects local (site relative) asset paths declared in docs.json. */
export function collectConfigAssets(docsJson) {
  const assets = [];
  const push = (value) => {
    if (typeof value === 'string' && value.startsWith('/')) assets.push(value);
  };
  push(docsJson.favicon);
  if (typeof docsJson.logo === 'string') push(docsJson.logo);
  else if (docsJson.logo && typeof docsJson.logo === 'object') Object.values(docsJson.logo).forEach(push);
  return assets;
}

const isExternal = (target) =>
  /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//') || target.startsWith('#');

/**
 * Extracts site relative links and asset references from MDX content.
 * Returns `{ links, assets }`, each entry `{ target, line }`.
 */
export function extractReferences(content) {
  const body = stripCode(content);
  const links = [];
  const assets = [];
  const lines = body.split('\n');

  const record = (bucket, target, index) => {
    const clean = target.trim().split(/[?#]/)[0];
    if (!clean || isExternal(clean) || !clean.startsWith('/')) return;
    bucket.push({ target: clean, line: index + 1 });
  };

  lines.forEach((line, index) => {
    for (const match of line.matchAll(/!\[[^\]]*\]\(([^)\s]+)[^)]*\)/g)) record(assets, match[1], index);
    for (const match of line.matchAll(/(?<!!)\[[^\]]*\]\(([^)\s]+)[^)]*\)/g)) record(links, match[1], index);
    for (const match of line.matchAll(/\bsrc=["']([^"']+)["']/g)) record(assets, match[1], index);
    for (const match of line.matchAll(/\bhref=["']([^"']+)["']/g)) record(links, match[1], index);
  });

  return { links, assets };
}

/** Normalizes a page reference or link into a docs.json style page id. */
export function toPageId(target) {
  return target.replace(/^\//, '').replace(/\.(mdx?|md)$/i, '').replace(/\/$/, '');
}

/** Returns the set of `METHOD /path` operations declared by an OpenAPI document. */
export function collectOpenApiOperations(spec) {
  const operations = new Set();
  for (const [path, item] of Object.entries(spec?.paths ?? {})) {
    if (!item || typeof item !== 'object') continue;
    for (const method of Object.keys(item)) {
      if (HTTP_METHODS.includes(method.toLowerCase())) operations.add(`${method.toUpperCase()} ${path}`);
    }
  }
  for (const name of Object.keys(spec?.webhooks ?? {})) operations.add(`webhook ${name}`);
  return operations;
}

/** Parses an `openapi:` frontmatter value into `{ method, path }`, or null when unparsable. */
export function parseOpenApiReference(value) {
  const match = /^([A-Za-z]+)\s+(\/\S*)$/.exec(String(value).trim());
  if (!match) return null;
  return { method: match[1].toUpperCase(), path: match[2] };
}

/**
 * Runs every documentation rule.
 *
 * @param {object} input
 * @param {object} input.docsJson parsed docs.json
 * @param {Map<string, string>} input.pages page id -> file content
 * @param {Set<string>} input.assets existing site relative asset paths, e.g. `/images/hero.png`
 * @param {object|null} [input.openApi] parsed OpenAPI document, when present
 * @param {object} [input.ignore] `{ links: string[], assets: string[], orphanPages: string[] }`
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function validateDocs({ docsJson, pages, assets, openApi = null, ignore = {} }) {
  const errors = [];
  const warnings = [];
  const ignoredLinks = new Set(ignore.links ?? []);
  const ignoredAssets = new Set(ignore.assets ?? []);
  const ignoredOrphans = new Set(ignore.orphanPages ?? []);

  const navigationPages = collectNavigationPages(docsJson);
  const seen = new Set();
  for (const page of navigationPages) {
    const id = toPageId(page);
    if (seen.has(id)) errors.push(`docs.json: page "${page}" is listed more than once in the navigation`);
    seen.add(id);
    if (!pages.has(id)) errors.push(`docs.json: navigation references "${page}" but no matching MDX file exists`);
  }

  for (const asset of collectConfigAssets(docsJson)) {
    if (!assets.has(asset)) errors.push(`docs.json: asset "${asset}" does not exist`);
  }

  for (const pageId of [...pages.keys()].sort()) {
    if (!seen.has(pageId) && !ignoredOrphans.has(pageId)) {
      warnings.push(`${pageId}.mdx: page is not referenced in the docs.json navigation`);
    }

    const content = pages.get(pageId);
    const frontmatter = parseFrontmatter(content);
    if (!frontmatter) {
      errors.push(`${pageId}.mdx: missing frontmatter block`);
      continue;
    }
    if (!frontmatter.title) errors.push(`${pageId}.mdx: frontmatter is missing a "title"`);

    if (frontmatter.openapi) {
      const reference = parseOpenApiReference(frontmatter.openapi);
      if (!reference) {
        errors.push(`${pageId}.mdx: cannot parse openapi frontmatter "${frontmatter.openapi}"`);
      } else if (openApi) {
        const operations = collectOpenApiOperations(openApi);
        const key = `${reference.method} ${reference.path}`;
        if (!operations.has(key) && !operations.has(`webhook ${reference.path}`)) {
          errors.push(`${pageId}.mdx: "${frontmatter.openapi}" is not defined in the OpenAPI specification`);
        }
      }
    }

    const { links, assets: assetRefs } = extractReferences(content);
    for (const { target, line } of links) {
      if (ignoredLinks.has(target)) continue;
      if (assets.has(target)) continue;
      if (!pages.has(toPageId(target))) {
        errors.push(`${pageId}.mdx:${line}: broken internal link "${target}"`);
      }
    }
    for (const { target, line } of assetRefs) {
      if (ignoredAssets.has(target)) continue;
      if (!assets.has(target)) errors.push(`${pageId}.mdx:${line}: missing asset "${target}"`);
    }
  }

  return { errors, warnings };
}
