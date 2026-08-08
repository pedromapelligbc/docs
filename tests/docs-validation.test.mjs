import assert from 'node:assert/strict';
import test from 'node:test';

import {
  collectConfigAssets,
  collectNavigationPages,
  collectOpenApiOperations,
  extractReferences,
  parseFrontmatter,
  parseOpenApiReference,
  stripCode,
  toPageId,
  validateDocs,
} from '../scripts/lib/docs-validation.mjs';

const page = (title, body = '') => `---\ntitle: '${title}'\n---\n\n${body}\n`;

test('stripCode blanks fenced blocks and inline code without shifting line numbers', () => {
  const content = ['keep me', '```html', '<img src="/fake.png" />', '```', 'also `inline /nope` kept'].join('\n');
  const stripped = stripCode(content);
  assert.ok(!stripped.includes('/fake.png'));
  assert.ok(stripped.includes('keep me'));
  assert.ok(!stripped.includes('/nope'));
  assert.equal(stripped.split('\n').length, content.split('\n').length);
  assert.equal(stripped.split('\n')[4], 'also  kept');
});

test('stripCode only closes a fence with a matching marker', () => {
  const content = ['~~~', '```', 'still code', '~~~', 'outside'].join('\n');
  assert.equal(stripCode(content).trim(), 'outside');
});

test('parseFrontmatter reads quoted and unquoted values', () => {
  const data = parseFrontmatter("---\ntitle: 'Get Plants'\nopenapi: GET /plants\n---\nbody");
  assert.deepEqual(data, { title: 'Get Plants', openapi: 'GET /plants' });
});

test('parseFrontmatter returns null when there is no frontmatter', () => {
  assert.equal(parseFrontmatter('# Just a heading'), null);
});

test('collectNavigationPages walks tabs, groups and nested groups', () => {
  const pages = collectNavigationPages({
    navigation: {
      tabs: [
        { tab: 'Guides', groups: [{ group: 'Start', pages: ['index', { group: 'Nested', pages: ['deep/page'] }] }] },
      ],
      global: { anchors: [{ anchor: 'Blog', href: 'https://example.com' }] },
    },
  });
  assert.deepEqual(pages, ['index', 'deep/page']);
});

test('collectNavigationPages ignores strings outside of pages arrays', () => {
  const pages = collectNavigationPages({
    navigation: { tabs: [{ tab: 'Guides', groups: [{ group: 'Start', icon: 'rocket', pages: ['index'] }] }] },
  });
  assert.deepEqual(pages, ['index']);
});

test('collectConfigAssets picks up local favicon and logo variants only', () => {
  const assets = collectConfigAssets({
    favicon: '/favicon.svg',
    logo: { light: '/logo/light.svg', dark: 'https://cdn.example.com/dark.svg' },
  });
  assert.deepEqual(assets, ['/favicon.svg', '/logo/light.svg']);
});

test('extractReferences separates links from assets and ignores external targets', () => {
  const content = [
    '[guide](/quickstart)',
    '![hero](/images/hero.png)',
    '<Card href="/essentials/code">x</Card>',
    '<img src="/images/checks.png" />',
    '[external](https://example.com/page)',
    '<a href="#anchor">anchor</a>',
  ].join('\n');
  const { links, assets } = extractReferences(content);
  assert.deepEqual(
    links.map((entry) => entry.target),
    ['/quickstart', '/essentials/code'],
  );
  assert.deepEqual(
    assets.map((entry) => entry.target),
    ['/images/hero.png', '/images/checks.png'],
  );
  assert.equal(links[0].line, 1);
});

test('extractReferences strips query strings and hashes', () => {
  const { links } = extractReferences('[q](/quickstart?tab=1#step-2)');
  assert.equal(links[0].target, '/quickstart');
});

test('toPageId normalizes leading slashes and extensions', () => {
  assert.equal(toPageId('/essentials/code.mdx'), 'essentials/code');
  assert.equal(toPageId('index'), 'index');
});

test('collectOpenApiOperations lists paths and webhooks', () => {
  const operations = collectOpenApiOperations({
    paths: { '/plants': { get: {}, post: {}, parameters: [] } },
    webhooks: { '/plant/webhook': {} },
  });
  assert.deepEqual([...operations].sort(), ['GET /plants', 'POST /plants', 'webhook /plant/webhook']);
});

test('parseOpenApiReference handles method/path pairs', () => {
  assert.deepEqual(parseOpenApiReference("get /plants/{id}"), { method: 'GET', path: '/plants/{id}' });
  assert.equal(parseOpenApiReference('not-a-reference'), null);
});

const baseInput = () => ({
  docsJson: {
    favicon: '/favicon.svg',
    logo: { light: '/logo/light.svg' },
    navigation: { tabs: [{ tab: 'Guides', groups: [{ group: 'Start', pages: ['index', 'quickstart'] }] }] },
  },
  pages: new Map([
    ['index', page('Introduction', '[next](/quickstart)\n<img src="/images/hero.png" />')],
    ['quickstart', page('Quickstart')],
  ]),
  assets: new Set(['/favicon.svg', '/logo/light.svg', '/images/hero.png']),
});

test('validateDocs accepts a consistent site', () => {
  const result = validateDocs(baseInput());
  assert.deepEqual(result, { errors: [], warnings: [] });
});

test('validateDocs flags navigation entries without a page file', () => {
  const input = baseInput();
  input.pages.delete('quickstart');
  const { errors } = validateDocs(input);
  assert.ok(errors.some((error) => error.includes('navigation references "quickstart"')));
});

test('validateDocs flags duplicate navigation entries', () => {
  const input = baseInput();
  input.docsJson.navigation.tabs[0].groups[0].pages.push('quickstart');
  const { errors } = validateDocs(input);
  assert.ok(errors.some((error) => error.includes('listed more than once')));
});

test('validateDocs flags missing docs.json assets', () => {
  const input = baseInput();
  input.assets.delete('/logo/light.svg');
  const { errors } = validateDocs(input);
  assert.ok(errors.some((error) => error.includes('asset "/logo/light.svg" does not exist')));
});

test('validateDocs reports broken links and missing assets with line numbers', () => {
  const input = baseInput();
  input.pages.set('index', page('Introduction', '[gone](/missing)\n<img src="/images/gone.png" />'));
  const { errors } = validateDocs(input);
  assert.ok(errors.includes('index.mdx:5: broken internal link "/missing"'));
  assert.ok(errors.includes('index.mdx:6: missing asset "/images/gone.png"'));
});

test('validateDocs reports the real line number after a fenced code block', () => {
  const input = baseInput();
  input.pages.set('index', page('Introduction', ['```md', '[example](/path/example)', '```', '', '[gone](/missing)'].join('\n')));
  const { errors } = validateDocs(input);
  assert.deepEqual(errors, ['index.mdx:9: broken internal link "/missing"']);
});

test('validateDocs honours the ignore lists', () => {
  const input = baseInput();
  input.pages.set('index', page('Introduction', '[gone](/missing)\n<img src="/images/gone.png" />'));
  input.ignore = { links: ['/missing'], assets: ['/images/gone.png'] };
  assert.deepEqual(validateDocs(input).errors, []);
});

test('validateDocs requires frontmatter with a title', () => {
  const input = baseInput();
  input.pages.set('quickstart', '# No frontmatter');
  input.pages.set('index', '---\ndescription: no title\n---\n');
  const { errors } = validateDocs(input);
  assert.ok(errors.includes('quickstart.mdx: missing frontmatter block'));
  assert.ok(errors.includes('index.mdx: frontmatter is missing a "title"'));
});

test('validateDocs warns about pages missing from the navigation', () => {
  const input = baseInput();
  input.pages.set('orphan', page('Orphan'));
  const { warnings } = validateDocs(input);
  assert.deepEqual(warnings, ['orphan.mdx: page is not referenced in the docs.json navigation']);
  input.ignore = { orphanPages: ['orphan'] };
  assert.deepEqual(validateDocs(input).warnings, []);
});

test('validateDocs checks openapi frontmatter against the specification', () => {
  const input = baseInput();
  input.docsJson.navigation.tabs[0].groups[0].pages.push('api/get', 'api/hook');
  input.pages.set('api/get', "---\ntitle: 'Get'\nopenapi: 'GET /plants'\n---\n");
  input.pages.set('api/hook', "---\ntitle: 'Hook'\nopenapi: 'webhook /plant/webhook'\n---\n");
  input.openApi = { paths: { '/plants': { get: {} } }, webhooks: { '/plant/webhook': {} } };
  assert.deepEqual(validateDocs(input).errors, []);

  input.pages.set('api/get', "---\ntitle: 'Get'\nopenapi: 'GET /unknown'\n---\n");
  const { errors } = validateDocs(input);
  assert.ok(errors.some((error) => error.includes('"GET /unknown" is not defined in the OpenAPI specification')));
});

test('validateDocs skips openapi checks when no specification is provided', () => {
  const input = baseInput();
  input.docsJson.navigation.tabs[0].groups[0].pages.push('api/get');
  input.pages.set('api/get', "---\ntitle: 'Get'\nopenapi: 'GET /unknown'\n---\n");
  assert.deepEqual(validateDocs(input).errors, []);
});
