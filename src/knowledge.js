// C6 Knowledge Scanner — builds project context for system prompt

import { readFileSync, readdirSync, statSync, existsSync } from 'fs';
import { join, basename } from 'path';
import { execSync } from 'child_process';

const MAX_CONTEXT = 8000;
const SKIP_DIRS = new Set(['node_modules', '.git', '.next', '__pycache__', 'venv', '.venv', 'dist', 'build', '.cache', 'coverage', '.turbo', 'target']);

/**
 * Scan the project and return structured context string
 * @param {string} projectRoot - Project root directory
 * @returns {string} Project context (max 8K chars)
 */
export function scanProject(projectRoot) {
  const parts = [];

  // 1. .c6.md or CLAUDE.md (highest priority)
  const instructions = readProjectInstructions(projectRoot);
  if (instructions) {
    parts.push(`### Project Instructions\n${instructions}`);
  }

  // 2. Project type detection
  const projectType = detectProjectType(projectRoot);
  if (projectType) {
    parts.push(`### Project Type\n${projectType}`);
  }

  // 3. README excerpt
  const readme = readReadme(projectRoot);
  if (readme) {
    parts.push(`### README\n${readme}`);
  }

  // 4. Directory tree (2 levels)
  const tree = buildTree(projectRoot, 2);
  if (tree) {
    parts.push(`### File Structure\n${tree}`);
  }

  // 5. Git info
  const gitInfo = getGitInfo(projectRoot);
  if (gitInfo) {
    parts.push(`### Git\n${gitInfo}`);
  }

  // Assemble and truncate
  let context = parts.join('\n\n');
  if (context.length > MAX_CONTEXT) {
    context = context.slice(0, MAX_CONTEXT - 20) + '\n... [truncated]';
  }

  return context;
}

function readProjectInstructions(root) {
  // .c6.md takes priority
  for (const name of ['.c6.md', 'CLAUDE.md']) {
    const path = join(root, name);
    try {
      const content = readFileSync(path, 'utf8');
      // Limit to 3K chars
      return content.length > 3000 ? content.slice(0, 3000) + '\n...' : content;
    } catch {}
  }
  return null;
}

function detectProjectType(root) {
  const info = [];

  // package.json
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const frameworks = [];
    if (deps['next']) frameworks.push(`Next.js ${deps['next']}`);
    if (deps['react']) frameworks.push('React');
    if (deps['vue']) frameworks.push('Vue');
    if (deps['express']) frameworks.push('Express');
    if (deps['fastify']) frameworks.push('Fastify');
    if (deps['hardhat']) frameworks.push('Hardhat');
    if (deps['typescript']) frameworks.push('TypeScript');

    info.push(`Node.js project: ${pkg.name || 'unnamed'}${frameworks.length ? ` (${frameworks.join(', ')})` : ''}`);
    if (pkg.scripts) {
      const scriptList = Object.keys(pkg.scripts).slice(0, 10).join(', ');
      info.push(`Scripts: ${scriptList}`);
    }
  } catch {}

  // requirements.txt
  try {
    const reqs = readFileSync(join(root, 'requirements.txt'), 'utf8');
    const deps = reqs.split('\n').filter(l => l.trim() && !l.startsWith('#')).slice(0, 15);
    info.push(`Python project\nDependencies: ${deps.join(', ')}`);
  } catch {}

  // pyproject.toml
  try {
    const pyproject = readFileSync(join(root, 'pyproject.toml'), 'utf8');
    if (pyproject.includes('[tool.poetry]')) info.push('Python (Poetry)');
    else info.push('Python (pyproject.toml)');
  } catch {}

  // Cargo.toml
  try {
    const cargo = readFileSync(join(root, 'Cargo.toml'), 'utf8');
    const nameMatch = cargo.match(/name\s*=\s*"([^"]+)"/);
    info.push(`Rust project${nameMatch ? `: ${nameMatch[1]}` : ''}`);
  } catch {}

  // go.mod
  try {
    const gomod = readFileSync(join(root, 'go.mod'), 'utf8');
    const modMatch = gomod.match(/module\s+(\S+)/);
    info.push(`Go project${modMatch ? `: ${modMatch[1]}` : ''}`);
  } catch {}

  return info.length > 0 ? info.join('\n') : null;
}

function readReadme(root) {
  for (const name of ['README.md', 'readme.md', 'README.rst', 'README']) {
    try {
      const content = readFileSync(join(root, name), 'utf8');
      return content.length > 2000 ? content.slice(0, 2000) + '\n...' : content;
    } catch {}
  }
  return null;
}

function buildTree(root, maxDepth) {
  const lines = [];

  function walk(dir, prefix, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch { return; }

    // Sort: directories first, then files
    entries.sort((a, b) => {
      if (a.isDirectory() && !b.isDirectory()) return -1;
      if (!a.isDirectory() && b.isDirectory()) return 1;
      return a.name.localeCompare(b.name);
    });

    // Filter
    entries = entries.filter(e => !e.name.startsWith('.') || e.name === '.c6.md');
    if (entries.length > 30) {
      entries = entries.slice(0, 30);
      lines.push(`${prefix}... and more`);
    }

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (SKIP_DIRS.has(entry.name)) continue;

      const isLast = i === entries.length - 1;
      const connector = isLast ? '└── ' : '├── ';
      const childPrefix = isLast ? '    ' : '│   ';

      if (entry.isDirectory()) {
        lines.push(`${prefix}${connector}${entry.name}/`);
        walk(join(dir, entry.name), prefix + childPrefix, depth + 1);
      } else {
        lines.push(`${prefix}${connector}${entry.name}`);
      }
    }
  }

  walk(root, '', 0);
  return lines.length > 0 ? lines.join('\n') : null;
}

function getGitInfo(root) {
  try {
    const branch = execSync('git rev-parse --abbrev-ref HEAD', { cwd: root, encoding: 'utf8', timeout: 3000 }).trim();
    let info = `Branch: ${branch}`;

    try {
      const log = execSync('git log --oneline -10', { cwd: root, encoding: 'utf8', timeout: 3000 }).trim();
      if (log) info += `\nRecent commits:\n${log}`;
    } catch {}

    return info;
  } catch {
    return null;
  }
}
