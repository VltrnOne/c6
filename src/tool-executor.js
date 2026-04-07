// C6 Tool Executor — runs tools locally in the user's project

import { execSync } from 'child_process';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, realpathSync } from 'fs';
import { join, resolve, relative, dirname, basename } from 'path';
import { request as httpRequest } from 'http';

const SKIP_DIRS = new Set(['node_modules', '.git', '.next', '__pycache__', 'venv', '.venv', 'dist', 'build', '.cache', 'coverage', '.turbo']);
const SENSITIVE_PATTERNS = ['.env', '.ssh', 'id_rsa', 'id_ed25519', '.aws/credentials', '.npmrc', '.pypirc'];
const MAX_OUTPUT = 20000;

/**
 * Execute a tool by name with given arguments
 * @param {string} name - Tool name
 * @param {object} args - Tool arguments
 * @param {string} projectRoot - Project root directory
 * @returns {string} Tool result
 */
export function executeTool(name, args, projectRoot) {
  try {
    switch (name) {
      case 'run_command': return runCommand(args, projectRoot);
      case 'read_file': return readFile(args, projectRoot);
      case 'write_file': return writeFile(args, projectRoot);
      case 'edit_file': return editFile(args, projectRoot);
      case 'search_files': return searchFiles(args, projectRoot);
      case 'find_files': return findFiles(args, projectRoot);
      case 'carbon6': return carbon6Command(args);
      default: return `Unknown tool: ${name}`;
    }
  } catch (err) {
    return `Error in ${name}: ${err.message}`;
  }
}

function resolvePath(filePath, projectRoot) {
  if (!filePath) throw new Error('No path provided');
  const resolved = filePath.startsWith('/') ? filePath : join(projectRoot, filePath);
  // Resolve symlinks for security
  try {
    return realpathSync(resolved);
  } catch {
    return resolved; // File may not exist yet (write_file)
  }
}

function isSensitivePath(filePath) {
  const lower = filePath.toLowerCase();
  return SENSITIVE_PATTERNS.some(p => lower.includes(p));
}

function truncate(text, max = MAX_OUTPUT) {
  if (text.length <= max) return text;
  return text.slice(0, max) + `\n... [truncated, ${text.length - max} more chars]`;
}

// ─── run_command ──────────────────────────────────────────────

function runCommand({ command, timeout }, projectRoot) {
  if (!command) return 'Error: no command provided';

  const timeoutMs = Math.min((timeout || 30) * 1000, 120000);

  try {
    const output = execSync(command, {
      cwd: projectRoot,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024 * 5,
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: process.env.HOME,
        PATH: process.env.PATH + ':/usr/local/bin:/opt/homebrew/bin',
      },
    });
    return truncate(output) || '(command completed with no output)';
  } catch (err) {
    const stderr = err.stderr?.toString().slice(0, 2000) || '';
    const stdout = err.stdout?.toString().slice(0, 2000) || '';
    return `Exit code ${err.status ?? 'unknown'}\n${stderr || stdout || err.message}`;
  }
}

// ─── read_file ────────────────────────────────────────────────

function readFile({ path: filePath, offset, limit }, projectRoot) {
  const resolved = resolvePath(filePath, projectRoot);
  const content = readFileSync(resolved, 'utf8');
  const lines = content.split('\n');

  const start = Math.max(0, (offset || 1) - 1);
  const end = limit ? start + limit : lines.length;
  const sliced = lines.slice(start, end);

  // Format with line numbers
  const numbered = sliced.map((line, i) => {
    const num = String(start + i + 1).padStart(5);
    return `${num}│ ${line}`;
  }).join('\n');

  let result = numbered;
  if (end < lines.length) {
    result += `\n... [${lines.length - end} more lines]`;
  }

  return result || '(empty file)';
}

// ─── write_file ───────────────────────────────────────────────

function writeFile({ path: filePath, content }, projectRoot) {
  const resolved = filePath.startsWith('/') ? filePath : join(projectRoot, filePath);

  if (isSensitivePath(resolved)) {
    return `BLOCKED: ${filePath} matches a sensitive file pattern. Writing to credential files is not allowed.`;
  }

  mkdirSync(dirname(resolved), { recursive: true });
  writeFileSync(resolved, content, 'utf8');

  const lines = content.split('\n').length;
  const bytes = Buffer.byteLength(content, 'utf8');
  return `Wrote ${filePath} (${lines} lines, ${bytes} bytes)`;
}

// ─── edit_file ────────────────────────────────────────────────

function editFile({ path: filePath, old_string, new_string }, projectRoot) {
  const resolved = resolvePath(filePath, projectRoot);

  if (isSensitivePath(resolved)) {
    return `BLOCKED: ${filePath} matches a sensitive file pattern.`;
  }

  const content = readFileSync(resolved, 'utf8');

  // Verify old_string is unique
  const occurrences = content.split(old_string).length - 1;
  if (occurrences === 0) {
    return `Error: old_string not found in ${filePath}. Read the file first to get the exact text.`;
  }
  if (occurrences > 1) {
    return `Error: old_string appears ${occurrences} times in ${filePath}. Provide more context to make it unique.`;
  }

  const newContent = content.replace(old_string, new_string);
  writeFileSync(resolved, newContent, 'utf8');

  // Show context around the change
  const newLines = newContent.split('\n');
  const changeStart = content.indexOf(old_string);
  const lineNum = content.slice(0, changeStart).split('\n').length;
  const contextStart = Math.max(0, lineNum - 2);
  const contextEnd = Math.min(newLines.length, lineNum + new_string.split('\n').length + 1);
  const context = newLines.slice(contextStart, contextEnd).map((line, i) => {
    const num = String(contextStart + i + 1).padStart(5);
    return `${num}│ ${line}`;
  }).join('\n');

  return `Edited ${filePath} (replaced at line ${lineNum})\n${context}`;
}

// ─── search_files ─────────────────────────────────────────────

function searchFiles({ pattern, glob, max_results }, projectRoot) {
  const maxRes = max_results || 50;

  // Try ripgrep first, fall back to grep
  let cmd;
  try {
    execSync('which rg', { encoding: 'utf8' });
    cmd = `rg -n --no-heading --max-count ${maxRes}`;
    if (glob) cmd += ` --glob '${glob}'`;
    cmd += ` '${pattern.replace(/'/g, "'\\''")}'`;
  } catch {
    cmd = `grep -rn --include='${glob || '*'}' '${pattern.replace(/'/g, "'\\''")}'`;
    cmd += ` --exclude-dir=node_modules --exclude-dir=.git`;
    cmd += ` | head -${maxRes}`;
  }

  try {
    const output = execSync(cmd, {
      cwd: projectRoot,
      timeout: 15000,
      maxBuffer: 1024 * 1024,
      encoding: 'utf8',
    });
    return truncate(output) || '(no matches)';
  } catch (err) {
    if (err.status === 1) return '(no matches)';
    return `Search error: ${err.message}`;
  }
}

// ─── find_files ───────────────────────────────────────────────

function findFiles({ pattern }, projectRoot) {
  const results = [];
  const maxResults = 200;

  function matchGlob(filePath, pat) {
    // Simple glob matching: * matches anything in one segment, ** matches across segments
    const regex = pat
      .replace(/\./g, '\\.')
      .replace(/\*\*/g, '§§')
      .replace(/\*/g, '[^/]*')
      .replace(/§§/g, '.*')
      .replace(/\?/g, '.');
    return new RegExp(`^${regex}$`).test(filePath);
  }

  function walk(dir, relBase = '') {
    if (results.length >= maxResults) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch { return; }

    for (const entry of entries) {
      if (results.length >= maxResults) return;
      if (SKIP_DIRS.has(entry.name)) continue;

      const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        walk(join(dir, entry.name), relPath);
      } else if (matchGlob(relPath, pattern)) {
        results.push(relPath);
      }
    }
  }

  walk(projectRoot);

  if (results.length === 0) return '(no files matched)';
  let output = results.join('\n');
  if (results.length >= maxResults) output += `\n... [limited to ${maxResults} results]`;
  return output;
}

// ─── carbon6 ──────────────────────────────────────────────────

function carbon6Command({ command, payload }) {
  return new Promise((resolve) => {
    const postData = JSON.stringify({ command, ...payload });
    const url = new URL('http://localhost:3006/api/terminal');

    const req = httpRequest(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData),
      },
      timeout: 15000,
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });

    req.on('error', () => resolve('Carbon6 platform not reachable on :3006'));
    req.on('timeout', () => { req.destroy(); resolve('Carbon6 command timed out'); });
    req.write(postData);
    req.end();
  });
}
