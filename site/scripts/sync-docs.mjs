import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const siteRoot = path.resolve(here, '..');
const repoRoot = path.resolve(siteRoot, '..');
const docsRoot = path.join(repoRoot, 'docs');
const outRoot = path.join(siteRoot, 'src/content/docs/docs');
const publicAssets = path.join(siteRoot, 'public/assets');
const sourceAssets = path.join(siteRoot, 'src/assets');
const github = 'https://github.com/xetxezarreta/opsh';
const githubBlob = `${github}/blob/HEAD`;

const pages = [
  {
    source: path.join(docsRoot, 'README.md'),
    output: 'index.md',
    title: 'Documentation',
    description: 'Everything you need to install, configure, and operate opsh.',
  },
  {
    source: path.join(docsRoot, 'GETTING-STARTED.md'),
    output: 'getting-started.md',
    title: 'Getting started',
    description: 'Install opsh, run it for the first time, and take a short tour.',
  },
  {
    source: path.join(docsRoot, 'CONFIGURATION.md'),
    output: 'configuration.md',
    title: 'Configuration',
    description: 'Configuration files, precedence, and every setting.',
  },
  {
    source: path.join(docsRoot, 'HOSTS.md'),
    output: 'hosts.md',
    title: 'Hosts and targets',
    description: 'Host inventory, SSH authentication, import, and target expressions.',
  },
  {
    source: path.join(docsRoot, 'MODELS.md'),
    output: 'models.md',
    title: 'Models',
    description: 'Providers, local inference, model selection, and troubleshooting.',
  },
  {
    source: path.join(docsRoot, 'TUI.md'),
    output: 'tui.md',
    title: 'TUI',
    description: 'Full-screen interface, scrolling, keys, slash commands, and /run.',
  },
  {
    source: path.join(repoRoot, 'SECURITY.md'),
    output: 'security.md',
    title: 'Security model',
    description: 'What opsh enforces, what is best-effort, and where the sharp edges are.',
  },
  {
    source: path.join(docsRoot, 'DESIGN.md'),
    output: 'architecture.md',
    title: 'Architecture',
    description: 'Layers, state model, agent loop, and SSH internals.',
  },
  {
    source: path.join(docsRoot, 'DEVELOPMENT.md'),
    output: 'development.md',
    title: 'Development',
    description: 'Build, test, project layout, and fixtures.',
  },
];

const targetMap = new Map([
  ['GETTING-STARTED.md', '/docs/getting-started/'],
  ['CONFIGURATION.md', '/docs/configuration/'],
  ['HOSTS.md', '/docs/hosts/'],
  ['MODELS.md', '/docs/models/'],
  ['TUI.md', '/docs/tui/'],
  ['DESIGN.md', '/docs/architecture/'],
  ['DEVELOPMENT.md', '/docs/development/'],
  ['SECURITY.md', '/docs/security/'],
  ['../SECURITY.md', '/docs/security/'],
  ['../README.md', '/'],
  ['README.md', '/docs/'],
  ['../test/integration/docker/README.md', `${githubBlob}/test/integration/docker/README.md`],
  ['test/integration/docker/README.md', `${githubBlob}/test/integration/docker/README.md`],
  ['docs/assets/', '/assets/'],
  ['../docs/assets/', '/assets/'],
]);

function rewriteTarget(raw) {
  if (!raw || /^(?:[a-z][a-z0-9+.-]*:|#|\/)/i.test(raw)) return raw;
  const hashIndex = raw.indexOf('#');
  const target = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
  const hash = hashIndex >= 0 ? raw.slice(hashIndex) : '';
  const normalized = target.replace(/^\.\//, '');
  return (targetMap.get(normalized) ?? targetMap.get(target) ?? target) + hash;
}

function rewriteLinks(markdown) {
  return markdown
    .replace(/(\]\()([^)\s]+)(\))/g, (_match, open, target, close) => `${open}${rewriteTarget(target)}${close}`)
    .replace(/(\bsrc=)(["'])([^"']+)\2/g, (_match, prefix, quote, target) => `${prefix}${quote}${rewriteTarget(target)}${quote}`)
    .replace(/(\bhref=)(["'])([^"']+)\2/g, (_match, prefix, quote, target) => `${prefix}${quote}${rewriteTarget(target)}${quote}`);
}

function withoutLeadingH1(markdown) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  while (lines.length > 0 && lines[0].trim() === '') lines.shift();
  if (lines[0]?.startsWith('# ')) {
    lines.shift();
    while (lines[0]?.trim() === '') lines.shift();
  }
  return lines.join('\n').trimStart();
}

function frontmatter(title, description) {
  return `---\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(description)}\n---\n\n`;
}

async function syncDocs() {
  await mkdir(outRoot, { recursive: true });
  await mkdir(publicAssets, { recursive: true });
  await mkdir(sourceAssets, { recursive: true });

  for (const page of pages) {
    const source = await readFile(page.source, 'utf8');
    const body = rewriteLinks(withoutLeadingH1(source));
    await writeFile(path.join(outRoot, page.output), `${frontmatter(page.title, page.description)}${body}\n`);
  }

  const assets = [
    'favicon.svg',
    'opsh-icon.svg',
    'opsh-logo.svg',
    'opsh-logo-light.svg',
    'social-preview.png',
    'terminal-mock.png',
  ];
  for (const asset of assets) {
    await copyFile(path.join(docsRoot, 'assets', asset), path.join(publicAssets, asset));
  }
  await copyFile(path.join(docsRoot, 'assets', 'opsh-icon.svg'), path.join(sourceAssets, 'opsh-icon.svg'));
  await copyFile(path.join(docsRoot, 'assets', 'opsh-logo.svg'), path.join(sourceAssets, 'opsh-logo.svg'));
  await copyFile(path.join(docsRoot, 'assets', 'favicon.svg'), path.join(siteRoot, 'public/favicon.svg'));

  process.stdout.write('opsh site: synchronized documentation and assets\n');
}

await syncDocs();
