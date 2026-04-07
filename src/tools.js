// C6 Tool Definitions — OpenAI function calling format

export const tools = [
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'Execute a shell command in the project directory. Use for running tests, builds, git commands, installing packages, or any terminal operation. Returns stdout/stderr. Commands time out after 30 seconds by default.',
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            description: 'The shell command to execute',
          },
          timeout: {
            type: 'number',
            description: 'Timeout in seconds (default 30, max 120)',
          },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file and return its contents with line numbers. Use to understand code before modifying it. Supports reading specific line ranges with offset and limit.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'File path (relative to project root or absolute)',
          },
          offset: {
            type: 'number',
            description: 'Starting line number (1-based, default 1)',
          },
          limit: {
            type: 'number',
            description: 'Maximum number of lines to read (default: entire file)',
          },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a file with the given content. Parent directories are created automatically. Use for creating new files. Prefer edit_file for modifying existing files.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'File path (relative to project root or absolute)',
          },
          content: {
            type: 'string',
            description: 'The full file content to write',
          },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Make a surgical edit to an existing file by replacing an exact string match. The old_string must be unique within the file. Always read the file first to get the exact text. Use for modifying existing code.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'File path (relative to project root or absolute)',
          },
          old_string: {
            type: 'string',
            description: 'The exact text to find (must be unique in the file)',
          },
          new_string: {
            type: 'string',
            description: 'The replacement text',
          },
        },
        required: ['path', 'old_string', 'new_string'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_files',
      description: 'Search file contents using regex patterns. Uses ripgrep (rg) if available, otherwise grep. Automatically skips node_modules, .git, and binary files. Returns matching lines with file paths and line numbers.',
      parameters: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description: 'Regex pattern to search for',
          },
          glob: {
            type: 'string',
            description: 'File glob filter (e.g., "*.js", "**/*.py")',
          },
          max_results: {
            type: 'number',
            description: 'Maximum number of results (default 50)',
          },
        },
        required: ['pattern'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_files',
      description: 'Find files matching a glob pattern in the project. Use to discover project structure, find specific file types, or locate files by name. Skips node_modules, .git, and other heavy directories.',
      parameters: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description: 'Glob pattern (e.g., "**/*.tsx", "src/**/test*", "*.json")',
          },
        },
        required: ['pattern'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'carbon6',
      description: 'Send a command to the Carbon6 platform API. Use for Carbon6-specific operations like querying the platform, managing connectors, or accessing Carbon6 services.',
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            description: 'The command to send to Carbon6 platform',
          },
          payload: {
            type: 'object',
            description: 'Optional JSON payload for the command',
          },
        },
        required: ['command'],
      },
    },
  },
];
