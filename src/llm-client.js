// C6 LLM Client — Quantum Cortex primary, Anthropic fallback

import { request } from 'https';
import { request as httpRequest } from 'http';

const CORTEX_URL = process.env.CORTEX_URL || 'http://localhost:4100';
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';

let cortexHealthy = null; // null = unchecked, true/false = cached result

/**
 * Check if Quantum Cortex is reachable
 */
async function checkCortexHealth() {
  if (cortexHealthy !== null) return cortexHealthy;
  try {
    const url = new URL('/health', CORTEX_URL);
    const resp = await fetchHTTP(url, { method: 'GET', timeout: 3000 });
    cortexHealthy = resp.status >= 200 && resp.status < 400;
  } catch {
    cortexHealthy = false;
  }
  return cortexHealthy;
}

/**
 * Simple HTTP fetch using Node built-ins (no node-fetch dependency)
 */
function fetchHTTP(url, options = {}) {
  return new Promise((resolve, reject) => {
    const urlObj = typeof url === 'string' ? new URL(url) : url;
    const isHTTPS = urlObj.protocol === 'https:';
    const requester = isHTTPS ? request : httpRequest;

    const req = requester(urlObj, {
      method: options.method || 'POST',
      headers: options.headers || {},
      timeout: options.timeout || 120000,
    }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, body, headers: res.headers });
      });
    });

    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timeout')); });

    if (options.body) req.write(options.body);
    req.end();
  });
}

/**
 * Send chat to Quantum Cortex (OpenAI-compatible)
 */
async function chatCortex(messages, tools, options = {}) {
  // Save tools reference for content-based extraction
  _lastTools = tools;

  const url = new URL('/v1/chat/completions', CORTEX_URL);

  // Convert messages for Cortex — some models don't support role:"tool",
  // so we convert tool results into user messages
  const cortexMessages = convertMessagesForCortex(messages);

  // Build tool description block for the system prompt if model lacks native tool support
  const toolDescBlock = buildToolDescriptionBlock(tools);

  // Inject tool descriptions into the system message
  if (toolDescBlock && cortexMessages.length > 0 && cortexMessages[0].role === 'system') {
    cortexMessages[0] = {
      ...cortexMessages[0],
      content: cortexMessages[0].content + '\n\n' + toolDescBlock,
    };
  }

  const body = JSON.stringify({
    messages: cortexMessages,
    // Still pass tools in case the model supports native calling
    tools: tools.length > 0 ? tools : undefined,
    max_tokens: options.maxTokens || 4096,
    temperature: options.temperature ?? 0.3,
    stream: options.stream || false,
  });

  const resp = await fetchHTTP(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    timeout: 120000,
  });

  if (resp.status !== 200) {
    throw new Error(`Cortex returned ${resp.status}: ${resp.body.substring(0, 200)}`);
  }

  const data = JSON.parse(resp.body);
  const choice = data.choices?.[0];
  if (!choice) throw new Error('No choices in Cortex response');

  return normalize(choice, data.usage, data.model);
}

/**
 * Convert messages for Cortex compatibility — models that don't support
 * role:"tool" need tool results sent as user messages instead.
 */
function convertMessagesForCortex(messages) {
  const converted = [];
  for (const msg of messages) {
    if (msg.role === 'tool') {
      // Convert tool result to a user message
      converted.push({
        role: 'user',
        content: `[Tool Result for "${msg.tool_call_id}"]\n${msg.content}`,
      });
    } else if (msg.role === 'assistant' && msg.tool_calls) {
      // Keep the text content of assistant tool-call messages, drop the tool_calls metadata
      converted.push({
        role: 'assistant',
        content: msg.content || '(used tools)',
      });
    } else {
      converted.push({ role: msg.role, content: msg.content });
    }
  }
  return converted;
}

/**
 * Build a text block describing available tools for models without native function calling.
 * This goes into the system prompt so the model knows how to format tool calls.
 */
function buildToolDescriptionBlock(tools) {
  if (!tools || tools.length === 0) return '';

  const toolLines = tools.map(t => {
    const fn = t.function;
    const params = fn.parameters?.properties || {};
    const required = fn.parameters?.required || [];
    const paramList = Object.entries(params).map(([k, v]) => {
      const req = required.includes(k) ? ' (required)' : '';
      return `    - ${k}: ${v.type}${req} — ${v.description || ''}`;
    }).join('\n');
    return `- **${fn.name}**: ${fn.description}\n  Parameters:\n${paramList}`;
  }).join('\n\n');

  return `## Available Tools

You can call tools by responding with a JSON block in this exact format:

\`\`\`json
{
  "name": "tool_name",
  "arguments": {
    "param1": "value1"
  }
}
\`\`\`

When you want to use a tool, respond ONLY with the JSON block above — no other text before or after it. After receiving the tool result, continue your response.

Tools:

${toolLines}`;
}

/**
 * Send chat to Anthropic Messages API (fallback)
 */
async function chatAnthropic(messages, tools, options = {}) {
  if (!ANTHROPIC_API_KEY) {
    throw new Error('No ANTHROPIC_API_KEY set and Cortex is unavailable');
  }

  // Convert OpenAI format messages to Anthropic format
  const systemMsg = messages.find(m => m.role === 'system');
  const nonSystemMsgs = messages.filter(m => m.role !== 'system');

  const anthropicMessages = [];
  for (const msg of nonSystemMsgs) {
    if (msg.role === 'tool') {
      // Convert OpenAI tool result to Anthropic tool_result
      anthropicMessages.push({
        role: 'user',
        content: [{
          type: 'tool_result',
          tool_use_id: msg.tool_call_id,
          content: msg.content,
        }],
      });
    } else if (msg.role === 'assistant' && msg.tool_calls) {
      // Convert OpenAI tool_calls to Anthropic tool_use blocks
      const content = [];
      if (msg.content) content.push({ type: 'text', text: msg.content });
      for (const tc of msg.tool_calls) {
        content.push({
          type: 'tool_use',
          id: tc.id,
          name: tc.function.name,
          input: JSON.parse(tc.function.arguments || '{}'),
        });
      }
      anthropicMessages.push({ role: 'assistant', content });
    } else {
      anthropicMessages.push({
        role: msg.role,
        content: msg.content,
      });
    }
  }

  // Convert OpenAI tool defs to Anthropic format
  const anthropicTools = tools.map(t => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: t.function.parameters,
  }));

  const body = JSON.stringify({
    model: options.model || 'claude-sonnet-4-20250514',
    max_tokens: options.maxTokens || 4096,
    system: systemMsg?.content || '',
    messages: anthropicMessages,
    tools: anthropicTools.length > 0 ? anthropicTools : undefined,
  });

  const resp = await fetchHTTP(new URL('https://api.anthropic.com/v1/messages'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body,
    timeout: 120000,
  });

  if (resp.status !== 200) {
    throw new Error(`Anthropic returned ${resp.status}: ${resp.body.substring(0, 300)}`);
  }

  const data = JSON.parse(resp.body);

  // Normalize Anthropic response to our format
  const content = data.content || [];
  const textBlocks = content.filter(b => b.type === 'text').map(b => b.text).join('\n');
  const toolUseBlocks = content.filter(b => b.type === 'tool_use');

  const toolCalls = toolUseBlocks.map(b => ({
    id: b.id,
    type: 'function',
    function: {
      name: b.name,
      arguments: JSON.stringify(b.input),
    },
  }));

  const finishReason = data.stop_reason === 'tool_use' ? 'tool_calls' : 'stop';

  return {
    content: textBlocks || null,
    tool_calls: toolCalls.length > 0 ? toolCalls : null,
    finish_reason: finishReason,
    usage: {
      prompt_tokens: data.usage?.input_tokens || 0,
      completion_tokens: data.usage?.output_tokens || 0,
    },
    model: data.model || 'anthropic',
  };
}

/**
 * Parse tool calls embedded in message content (for models without native function calling).
 * Looks for JSON blocks like: {"name": "tool_name", "arguments": {...}}
 * Also handles ```json wrapped blocks and multiple tool calls.
 */
function extractToolCallsFromContent(content, availableTools) {
  if (!content || !availableTools?.length) return null;

  const toolNames = new Set(availableTools.map(t => t.function?.name || t.name));
  const toolCalls = [];

  // Strategy 1: Find ```json blocks containing tool calls
  // Strategy 2: Find bare JSON objects with "name" and "arguments" keys
  // Strategy 3: Find JSON objects with tool name as a key

  const jsonPatterns = [
    /```(?:json)?\s*\n?([\s\S]*?)\n?```/g,     // fenced code blocks
    /(\{[\s\S]*?"name"\s*:\s*"[^"]+?"[\s\S]*?"arguments"\s*:\s*\{[\s\S]*?\}\s*\})/g, // inline JSON
  ];

  const candidates = new Set();

  for (const pattern of jsonPatterns) {
    let match;
    while ((match = pattern.exec(content)) !== null) {
      candidates.add(match[1] || match[0]);
    }
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate.trim());

      // Format: {"name": "tool_name", "arguments": {...}}
      if (parsed.name && toolNames.has(parsed.name)) {
        toolCalls.push({
          id: `call_${Date.now()}_${toolCalls.length}`,
          type: 'function',
          function: {
            name: parsed.name,
            arguments: JSON.stringify(parsed.arguments || {}),
          },
        });
        continue;
      }

      // Format: array of tool calls
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item.name && toolNames.has(item.name)) {
            toolCalls.push({
              id: `call_${Date.now()}_${toolCalls.length}`,
              type: 'function',
              function: {
                name: item.name,
                arguments: JSON.stringify(item.arguments || {}),
              },
            });
          }
        }
      }
    } catch {
      // Not valid JSON, skip
    }
  }

  return toolCalls.length > 0 ? toolCalls : null;
}

/**
 * Strip the tool call JSON from content so we only show the prose part
 */
function stripToolCallJson(content) {
  if (!content) return content;
  // Remove ```json...``` blocks that contain tool calls
  let cleaned = content.replace(/```(?:json)?\s*\n?\s*\{[\s\S]*?"name"\s*:[\s\S]*?\}\s*\n?```/g, '').trim();
  // Remove bare JSON tool call objects
  cleaned = cleaned.replace(/\{[\s\S]*?"name"\s*:\s*"[^"]+?"[\s\S]*?"arguments"\s*:\s*\{[\s\S]*?\}\s*\}/g, '').trim();
  return cleaned || null;
}

// Keep a reference to the tools for content-based extraction
let _lastTools = [];

/**
 * Normalize Cortex/OpenAI response to our standard format.
 * Handles both native tool_calls AND tool calls embedded in content.
 */
function normalize(choice, usage, model) {
  let toolCalls = choice.message?.tool_calls || null;
  let finishReason = choice.finish_reason;
  let content = choice.message?.content || null;

  // If no native tool_calls, check if the model embedded them in content
  if (!toolCalls && content && finishReason === 'stop') {
    const extracted = extractToolCallsFromContent(content, _lastTools);
    if (extracted) {
      toolCalls = extracted;
      finishReason = 'tool_calls';
      // Strip the JSON from content so we only show prose
      content = stripToolCallJson(content);
    }
  }

  return {
    content,
    tool_calls: toolCalls,
    finish_reason: finishReason === 'tool_calls' ? 'tool_calls' : 'stop',
    usage: {
      prompt_tokens: usage?.prompt_tokens || 0,
      completion_tokens: usage?.completion_tokens || 0,
    },
    model: model || 'cortex',
  };
}

/**
 * Streaming chat via Cortex SSE
 * Yields chunks: { type: 'text', text } | { type: 'tool_calls', tool_calls } | { type: 'done', usage }
 */
export async function* streamChat(messages, tools, options = {}) {
  const url = new URL('/v1/chat/completions', CORTEX_URL);

  const body = JSON.stringify({
    messages,
    tools: tools.length > 0 ? tools : undefined,
    max_tokens: options.maxTokens || 4096,
    temperature: options.temperature ?? 0.3,
    stream: true,
  });

  const resp = await new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const req = httpRequest(urlObj, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      timeout: 120000,
    }, resolve);
    req.on('error', reject);
    req.write(body);
    req.end();
  });

  let buffer = '';
  let fullContent = '';
  let toolCalls = null;

  for await (const chunk of resp) {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice(6).trim();
      if (data === '[DONE]') {
        yield { type: 'done', content: fullContent, tool_calls: toolCalls };
        return;
      }
      try {
        const parsed = JSON.parse(data);
        const delta = parsed.choices?.[0]?.delta;
        if (delta?.content) {
          fullContent += delta.content;
          yield { type: 'text', text: delta.content };
        }
        if (delta?.tool_calls) {
          toolCalls = toolCalls || [];
          // Accumulate tool call deltas
          for (const tc of delta.tool_calls) {
            if (!toolCalls[tc.index]) {
              toolCalls[tc.index] = { id: tc.id, type: 'function', function: { name: '', arguments: '' } };
            }
            if (tc.function?.name) toolCalls[tc.index].function.name += tc.function.name;
            if (tc.function?.arguments) toolCalls[tc.index].function.arguments += tc.function.arguments;
          }
        }
      } catch {}
    }
  }

  // If stream ended without [DONE]
  yield { type: 'done', content: fullContent, tool_calls: toolCalls };
}

/**
 * Main chat function — tries Cortex first, falls back to Anthropic
 */
export async function chat(messages, tools, options = {}) {
  const forceCloud = options.cloud || false;

  if (!forceCloud) {
    const healthy = await checkCortexHealth();
    if (healthy) {
      try {
        return await chatCortex(messages, tools, options);
      } catch (err) {
        // Cortex failed mid-request, fall through to Anthropic
        cortexHealthy = false;
        if (!ANTHROPIC_API_KEY) throw err;
      }
    }
  }

  // Fallback to Anthropic
  return chatAnthropic(messages, tools, options);
}

/**
 * Get info about which backend is active
 */
export async function getBackendInfo() {
  const healthy = await checkCortexHealth();
  if (healthy) {
    return { backend: 'quantum-cortex', url: CORTEX_URL, local: true };
  }
  if (ANTHROPIC_API_KEY) {
    return { backend: 'anthropic', url: 'api.anthropic.com', local: false };
  }
  return { backend: 'none', url: null, local: false };
}

/**
 * Reset health cache (e.g., after user starts Cortex)
 */
export function resetHealthCache() {
  cortexHealthy = null;
}
