#!/usr/bin/env node
// Tasklane MCP server (stdio). Lets Claude Code / Claude Desktop read and change Tasklane issues.
// Env: TASKLANE_URL (default http://localhost:8080), TASKLANE_TOKEN (personal API token, tl_...).
// The same tools are served remotely (OAuth, for claude.ai / Claude in Slack) by server/routes/mcp.ts.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { httpApi, registerTasklaneTools } from './tools.ts';

const BASE = (process.env.TASKLANE_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const TOKEN = process.env.TASKLANE_TOKEN ?? '';

const server = new McpServer({ name: 'tasklane', version: '0.2.0' });
registerTasklaneTools(server, httpApi(BASE, TOKEN), BASE);
await server.connect(new StdioServerTransport());
