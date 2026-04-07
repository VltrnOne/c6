// C6 Session Manager — persist conversations to ~/.c6/sessions/

import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { homedir } from 'os';

const SESSION_DIR = join(homedir(), '.c6', 'sessions');

function ensureDir() {
  mkdirSync(SESSION_DIR, { recursive: true });
}

/**
 * Create a new session
 */
export function createSession(projectRoot, model) {
  ensureDir();
  const session = {
    id: randomUUID().slice(0, 8),
    created: new Date().toISOString(),
    updated: new Date().toISOString(),
    project: projectRoot,
    model,
    messages: [],
    tokenUsage: { prompt: 0, completion: 0 },
    toolLog: [],
  };
  saveSession(session);
  return session;
}

/**
 * Save session to disk
 */
export function saveSession(session) {
  ensureDir();
  session.updated = new Date().toISOString();
  const filePath = join(SESSION_DIR, `${session.id}.json`);
  writeFileSync(filePath, JSON.stringify(session, null, 2), 'utf8');
}

/**
 * Load a session by ID
 */
export function loadSession(id) {
  const filePath = join(SESSION_DIR, `${id}.json`);
  const data = readFileSync(filePath, 'utf8');
  return JSON.parse(data);
}

/**
 * List all sessions, sorted by most recent
 */
export function listSessions() {
  ensureDir();
  const files = readdirSync(SESSION_DIR).filter(f => f.endsWith('.json'));
  const sessions = files.map(f => {
    try {
      const data = JSON.parse(readFileSync(join(SESSION_DIR, f), 'utf8'));
      return {
        id: data.id,
        project: data.project,
        updated: data.updated,
        messages: data.messages?.length || 0,
        model: data.model,
      };
    } catch { return null; }
  }).filter(Boolean);

  sessions.sort((a, b) => new Date(b.updated) - new Date(a.updated));
  return sessions;
}

/**
 * Get the most recent session for a given project
 */
export function getLastSession(projectRoot) {
  const sessions = listSessions();
  return sessions.find(s => s.project === projectRoot) || null;
}

/**
 * Compact a session — summarize old messages to free context
 */
export function compactSession(session) {
  if (session.messages.length < 10) return session;

  // Keep system message + last 6 messages, summarize the rest
  const system = session.messages.find(m => m.role === 'system');
  const toKeep = session.messages.filter(m => m.role !== 'system').slice(-6);
  const toSummarize = session.messages.filter(m => m.role !== 'system').slice(0, -6);

  // Build summary of compacted messages
  const summary = toSummarize
    .filter(m => m.role === 'user' || (m.role === 'assistant' && m.content))
    .map(m => `[${m.role}]: ${(m.content || '').substring(0, 100)}`)
    .join('\n');

  const compactedMsg = {
    role: 'user',
    content: `[Previous conversation summary — ${toSummarize.length} messages compacted]\n${summary}`,
  };

  session.messages = system
    ? [system, compactedMsg, ...toKeep]
    : [compactedMsg, ...toKeep];

  saveSession(session);
  return session;
}

/**
 * Add usage stats to session
 */
export function addUsage(session, usage) {
  session.tokenUsage.prompt += usage.prompt_tokens || 0;
  session.tokenUsage.completion += usage.completion_tokens || 0;
}

/**
 * Log a tool execution
 */
export function logTool(session, toolName, args, resultPreview) {
  session.toolLog.push({
    time: new Date().toISOString(),
    tool: toolName,
    args: typeof args === 'string' ? args : JSON.stringify(args).substring(0, 200),
    result: (resultPreview || '').substring(0, 300),
  });
}
