// C6 Main — REPL loop, tool-use loop, display

import { createInterface } from 'readline';
import chalk from 'chalk';
import ora from 'ora';
import { basename } from 'path';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

import { chat, getBackendInfo, resetHealthCache } from './llm-client.js';
import { tools } from './tools.js';
import { executeTool } from './tool-executor.js';
import { scanProject } from './knowledge.js';
import { buildSystemPrompt } from './prompts/system.js';
import {
  createSession, saveSession, loadSession, listSessions,
  getLastSession, compactSession, addUsage, logTool,
} from './session.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const MAX_TOOL_ROUNDS = 12;

/**
 * Main entry point
 */
export async function startC6({ projectRoot, prompt, resume, model, cloud }) {
  // Get backend info
  const backend = await getBackendInfo();
  const modelName = model || (backend.backend === 'quantum-cortex' ? 'quantum-cortex' : 'claude-sonnet');

  // Scan project
  const projectContext = scanProject(projectRoot);
  const systemPrompt = buildSystemPrompt(projectContext, modelName);

  // Load or create session
  let session;
  if (resume) {
    const last = getLastSession(projectRoot);
    if (last) {
      session = loadSession(last.id);
      console.log(chalk.gray(`  Resumed session ${session.id} (${session.messages.length} messages)`));
    } else {
      session = createSession(projectRoot, modelName);
    }
  } else {
    session = createSession(projectRoot, modelName);
  }

  // Ensure system message
  if (!session.messages.find(m => m.role === 'system')) {
    session.messages.unshift({ role: 'system', content: systemPrompt });
  }

  // Print banner
  printBanner(projectRoot, backend, modelName, session.id);

  // One-shot mode
  if (prompt) {
    await handleUserInput(prompt, session, { cloud, projectRoot });
    saveSession(session);
    return;
  }

  // Interactive REPL
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: chalk.cyan('c6 > '),
    historySize: 100,
  });

  rl.prompt();

  rl.on('line', async (line) => {
    const input = line.trim();
    if (!input) { rl.prompt(); return; }

    // Slash commands
    if (input.startsWith('/')) {
      const handled = await handleSlashCommand(input, session, { projectRoot, modelName, backend, cloud });
      if (handled === 'exit') { rl.close(); return; }
      rl.prompt();
      return;
    }

    await handleUserInput(input, session, { cloud, projectRoot });
    saveSession(session);
    rl.prompt();
  });

  rl.on('close', () => {
    saveSession(session);
    console.log(chalk.gray('\n  Session saved. Goodbye.\n'));
    process.exit(0);
  });
}

/**
 * Handle a user message through the tool-use loop
 */
async function handleUserInput(input, session, options) {
  session.messages.push({ role: 'user', content: input });

  const spinner = ora({ text: 'Thinking...', color: 'cyan' }).start();
  let rounds = 0;

  try {
    while (rounds < MAX_TOOL_ROUNDS) {
      rounds++;

      const response = await chat(session.messages, tools, {
        cloud: options.cloud,
        maxTokens: 4096,
      });

      // Track usage
      if (response.usage) addUsage(session, response.usage);

      // Check for tool calls
      if (response.finish_reason === 'tool_calls' && response.tool_calls?.length) {
        // Add assistant message with tool calls
        session.messages.push({
          role: 'assistant',
          content: response.content || null,
          tool_calls: response.tool_calls,
        });

        // Print any text content before tools
        if (response.content) {
          spinner.stop();
          console.log(chalk.cyan(`  ${response.content}`));
          spinner.start('Running tools...');
        }

        // Execute each tool
        for (const tc of response.tool_calls) {
          const fnName = tc.function?.name;
          let fnArgs = {};
          try { fnArgs = JSON.parse(tc.function?.arguments || '{}'); } catch {}

          // Display tool call
          spinner.text = `${fnName}: ${summarizeArgs(fnArgs)}`;
          printToolCall(fnName, fnArgs, spinner);

          // Execute
          let result;
          if (fnName === 'carbon6') {
            result = await executeTool(fnName, fnArgs, options.projectRoot);
          } else {
            result = executeTool(fnName, fnArgs, options.projectRoot);
          }

          // Log to session
          logTool(session, fnName, fnArgs, result);

          // Show result preview
          printToolResult(result, spinner);

          // Push result message
          session.messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: typeof result === 'string' ? result : JSON.stringify(result),
          });
        }

        spinner.start(`Round ${rounds + 1}...`);
        continue; // Loop back for next LLM round
      }

      // Final response — no more tool calls
      spinner.stop();
      if (response.content) {
        console.log('');
        console.log(chalk.cyan(formatResponse(response.content)));
        console.log('');
      }

      session.messages.push({
        role: 'assistant',
        content: response.content || '',
      });

      return;
    }

    // Max rounds reached
    spinner.stop();
    console.log(chalk.yellow(`  Reached max tool rounds (${MAX_TOOL_ROUNDS}). Stopping.`));

  } catch (err) {
    spinner.stop();
    console.log(chalk.red(`  Error: ${err.message}`));
  }
}

/**
 * Handle slash commands
 */
async function handleSlashCommand(input, session, options) {
  const [cmd, ...args] = input.split(' ');

  switch (cmd) {
    case '/exit':
    case '/quit':
      return 'exit';

    case '/clear':
      const sys = session.messages.find(m => m.role === 'system');
      session.messages = sys ? [sys] : [];
      console.log(chalk.gray('  Conversation cleared.'));
      break;

    case '/compact':
      compactSession(session);
      console.log(chalk.gray(`  Compacted to ${session.messages.length} messages.`));
      break;

    case '/model':
      if (args[0]) {
        session.model = args[0];
        console.log(chalk.gray(`  Model set to: ${args[0]}`));
      } else {
        console.log(chalk.gray(`  Current model: ${session.model}`));
      }
      break;

    case '/session': {
      const sub = args[0];
      if (sub === 'list') {
        const sessions = listSessions();
        if (sessions.length === 0) {
          console.log(chalk.gray('  No sessions found.'));
        } else {
          console.log(chalk.gray('  Sessions:'));
          for (const s of sessions.slice(0, 10)) {
            const proj = basename(s.project || '');
            console.log(chalk.gray(`    ${s.id}  ${proj}  ${s.messages} msgs  ${s.updated}`));
          }
        }
      } else {
        console.log(chalk.gray(`  Session: ${session.id} | ${session.messages.length} messages | ${session.tokenUsage.prompt + session.tokenUsage.completion} tokens`));
      }
      break;
    }

    case '/cost': {
      const total = session.tokenUsage.prompt + session.tokenUsage.completion;
      console.log(chalk.gray(`  Tokens: ${total} (${session.tokenUsage.prompt} in / ${session.tokenUsage.completion} out)`));
      console.log(chalk.gray(`  Tool calls: ${session.toolLog.length}`));
      break;
    }

    case '/health':
      resetHealthCache();
      const bi = await getBackendInfo();
      console.log(chalk.gray(`  Backend: ${bi.backend} (${bi.url})`));
      break;

    case '/help':
      console.log(chalk.gray(`
  Commands:
    /exit      Quit C6
    /clear     Clear conversation
    /compact   Compress history to save context
    /model     Show or set model
    /session   Session info (list | current)
    /cost      Token usage stats
    /health    Check backend connection
    /help      Show this help
`));
      break;

    default:
      console.log(chalk.gray(`  Unknown command: ${cmd}. Type /help for options.`));
  }

  return null;
}

/**
 * Print welcome banner
 */
function printBanner(projectRoot, backend, model, sessionId) {
  const projectName = basename(projectRoot);
  const backendLabel = backend.local
    ? chalk.green('Quantum Cortex (local)')
    : backend.backend === 'anthropic'
      ? chalk.yellow('Anthropic API (cloud)')
      : chalk.red('No backend');

  console.log('');
  console.log(chalk.cyan.bold('  ╔══════════════════════════════════╗'));
  console.log(chalk.cyan.bold('  ║         C6 — Carbon6 CLI        ║'));
  console.log(chalk.cyan.bold('  ╚══════════════════════════════════╝'));
  console.log('');
  console.log(chalk.gray(`  Project:  ${projectName}`));
  console.log(chalk.gray(`  Backend:  ${backendLabel}`));
  console.log(chalk.gray(`  Model:    ${model}`));
  console.log(chalk.gray(`  Session:  ${sessionId}`));
  console.log(chalk.gray(`  Type /help for commands, /exit to quit`));
  console.log('');
}

/**
 * Print a tool call with yellow indicator
 */
function printToolCall(name, args, spinner) {
  spinner.stop();
  const summary = summarizeArgs(args);
  console.log(chalk.yellow(`  ⚙ ${name}`) + chalk.gray(` ${summary}`));
  spinner.start();
}

/**
 * Print tool result (first 3 lines)
 */
function printToolResult(result, spinner) {
  spinner.stop();
  const str = typeof result === 'string' ? result : JSON.stringify(result);
  const lines = str.split('\n');
  const preview = lines.slice(0, 3).map(l => chalk.gray(`    ${l.substring(0, 120)}`)).join('\n');
  console.log(preview);
  if (lines.length > 3) {
    console.log(chalk.gray(`    ... ${lines.length - 3} more lines`));
  }
  spinner.start();
}

/**
 * Summarize tool args for display
 */
function summarizeArgs(args) {
  if (args.command) return args.command.substring(0, 80);
  if (args.path) return args.path;
  if (args.pattern) return args.pattern;
  return JSON.stringify(args).substring(0, 60);
}

/**
 * Format assistant response for terminal display
 */
function formatResponse(text) {
  // Indent all lines for clean terminal display
  return text.split('\n').map(line => `  ${line}`).join('\n');
}
