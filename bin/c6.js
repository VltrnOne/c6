#!/usr/bin/env node

import { readFileSync } from 'fs';
import { resolve, dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Parse CLI arguments
const args = process.argv.slice(2);
const flags = {};
const positional = [];

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--version' || arg === '-v') {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'));
    console.log(`c6 v${pkg.version}`);
    process.exit(0);
  } else if (arg === '--help' || arg === '-h') {
    console.log(`
  C6 — Carbon6 AI Coding Assistant

  Usage:
    c6                    Interactive REPL
    c6 "prompt"           One-shot mode
    c6 --resume           Resume last session
    c6 --model <name>     Override model
    c6 --cloud            Force Anthropic API
    c6 --version          Print version
    c6 --help             Show this help

  Environment:
    CORTEX_URL            Quantum Cortex endpoint (default: http://localhost:4100)
    ANTHROPIC_API_KEY     Anthropic API key (fallback)

  Project Config:
    .c6.md                Project instructions (like CLAUDE.md)
`);
    process.exit(0);
  } else if (arg === '--resume') {
    flags.resume = true;
  } else if (arg === '--cloud') {
    flags.cloud = true;
  } else if (arg === '--model') {
    flags.model = args[++i];
  } else if (!arg.startsWith('--')) {
    positional.push(arg);
  }
}

// Detect project root: walk up to find .git, package.json, .c6.md, etc.
function findProjectRoot(startDir) {
  let dir = startDir;
  const markers = ['.git', 'package.json', '.c6.md', 'CLAUDE.md', 'Cargo.toml', 'requirements.txt', 'go.mod', 'pyproject.toml'];
  while (true) {
    for (const marker of markers) {
      try {
        const stat = readFileSync(join(dir, marker));
        return dir;
      } catch {}
    }
    const parent = dirname(dir);
    if (parent === dir) return startDir; // reached filesystem root
    dir = parent;
  }
}

const projectRoot = findProjectRoot(process.cwd());

// Import and run
const { startC6 } = await import('../src/index.js');

startC6({
  projectRoot,
  prompt: positional.join(' ') || null,
  resume: flags.resume || false,
  model: flags.model || null,
  cloud: flags.cloud || false,
});
