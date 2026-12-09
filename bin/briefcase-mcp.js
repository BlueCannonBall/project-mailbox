#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import { Briefcase } from '../src/briefcase.js';
import { MailboxError } from '../src/errors.js';

function ok(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function fail(error) {
  const message = error instanceof MailboxError ? `${error.code}: ${error.message}` : 'INTERNAL: briefcase error';
  return { content: [{ type: 'text', text: `ERROR ${message}` }], isError: true };
}

function withBriefcase(briefcase, handler) {
  return async (args) => {
    try {
      return ok(await handler(args));
    } catch (error) {
      if (!(error instanceof MailboxError)) {
        console.error(error instanceof Error ? error.message : String(error));
      }
      return fail(error);
    }
  };
}

const { values } = parseArgs({
  options: {
    root: { type: 'string' },
    'max-file-bytes': { type: 'string' },
  },
});

if (!values.root) {
  console.error('usage: briefcase-mcp --root DIR [--max-file-bytes N]');
  process.exit(1);
}

const briefcase = new Briefcase(values.root, {
  maxFileBytes: values['max-file-bytes'] ? Number(values['max-file-bytes']) : undefined,
});

serveStdio(() => {
  const server = new McpServer({ name: 'briefcase', version: '0.1.0' });

  server.registerTool(
    'briefcase_list',
    {
      title: 'List briefcase entries',
      description:
        'List files and directories inside the curated briefcase. Paths are relative to the briefcase root. Hidden secrets and symlinks are excluded.',
      inputSchema: z.object({
        path: z.string().default('.').describe('Directory path relative to the briefcase root'),
      }),
      annotations: { readOnlyHint: true },
    },
    withBriefcase(briefcase, ({ path }) => briefcase.list(path))
  );

  server.registerTool(
    'briefcase_read',
    {
      title: 'Read a briefcase file',
      description:
        'Read a text file inside the curated briefcase. Only files under the briefcase root are reachable. Binary files and excluded secrets are rejected.',
      inputSchema: z.object({
        path: z.string().min(1).describe('File path relative to the briefcase root'),
        start_line: z.number().int().min(1).default(1).describe('First line to return'),
        max_lines: z.number().int().min(1).max(2000).default(500).describe('Maximum lines to return'),
      }),
      annotations: { readOnlyHint: true },
    },
    withBriefcase(briefcase, ({ path, start_line, max_lines }) =>
      briefcase.read(path, { startLine: start_line, maxLines: max_lines })
    )
  );

  server.registerTool(
    'briefcase_search',
    {
      title: 'Search the briefcase',
      description:
        'Search text files inside the curated briefcase for a literal string, case insensitive. Returns path, line number and a short preview.',
      inputSchema: z.object({
        query: z.string().min(1).describe('Literal text to find'),
        path: z.string().default('.').describe('Directory or file to search, relative to the briefcase root'),
        max_results: z.number().int().min(1).max(200).default(50).describe('Maximum matches'),
      }),
      annotations: { readOnlyHint: true },
    },
    withBriefcase(briefcase, ({ query, path, max_results }) =>
      briefcase.search(query, path, { maxResults: max_results })
    )
  );

  return server;
});
