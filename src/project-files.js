import {
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { MailboxError } from './errors.js';

const DENIED_DIRECTORIES = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  '.ssh',
  '.aws',
  '.gnupg',
]);

const DENIED_FILE = /(^\.env($|\.)|\.pem$|\.key$|\.p12$|\.pfx$|^id_rsa$|^id_ed25519$|^credentials$|^secrets?\.(json|ya?ml)$)/i;
const ENV_EXAMPLE = /^\.env\.example$/i;

function isOutside(root, candidate) {
  const rel = relative(root, candidate);
  return rel !== '' && (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}

export class ProjectFiles {
  constructor(root, { maxFileBytes = 1_048_576, maxFiles = 5_000 } = {}) {
    if (typeof root !== 'string' || root.trim() === '') {
      throw new MailboxError('project folder root is required', 'INVALID');
    }
    this.root = realpathSync(resolve(root));
    const stat = statSync(this.root);
    if (!stat.isDirectory()) {
      throw new MailboxError(`project folder root is not a directory: ${root}`, 'INVALID');
    }
    this.maxFileBytes = maxFileBytes;
    this.maxFiles = maxFiles;
  }

  isDenied(relativePath) {
    const clean = relativePath.split(sep).filter(Boolean);
    if (clean.some((part) => DENIED_DIRECTORIES.has(part))) return true;
    const name = clean.at(-1) ?? '';
    if (ENV_EXAMPLE.test(name)) return false;
    return DENIED_FILE.test(name);
  }

  resolvePath(requested = '.') {
    const candidate = resolve(this.root, requested);
    if (isOutside(this.root, candidate)) {
      throw new MailboxError('path escapes the project folder', 'DENIED');
    }

    let real;
    try {
      real = realpathSync(candidate);
    } catch {
      throw new MailboxError(`no such path in the project folder: ${requested}`, 'NOT_FOUND');
    }

    if (isOutside(this.root, real)) {
      throw new MailboxError('path escapes the project folder through a symlink', 'DENIED');
    }

    const rel = relative(this.root, real);
    if (this.isDenied(rel)) {
      throw new MailboxError(`path is excluded from the project folder: ${rel}`, 'DENIED');
    }

    return { absolute: real, relative: rel || '.' };
  }

  list(requested = '.') {
    const target = this.resolvePath(requested);
    const stat = statSync(target.absolute);
    if (!stat.isDirectory()) {
      throw new MailboxError(`not a directory: ${target.relative}`, 'INVALID');
    }

    const entries = readdirSync(target.absolute, { withFileTypes: true })
      .filter((entry) => !entry.isSymbolicLink())
      .filter((entry) => !this.isDenied(join(target.relative, entry.name)))
      .map((entry) => {
        const entryPath = join(target.absolute, entry.name);
        if (entry.isDirectory()) {
          return { name: entry.name, type: 'directory' };
        }
        const size = statSync(entryPath).size;
        return { name: entry.name, type: 'file', size };
      })
      .sort((a, b) => {
        if (a.type !== b.type) {
          if (a.type === 'directory') return -1;
          if (b.type === 'directory') return 1;
        }
        return a.name.localeCompare(b.name);
      })
      .slice(0, 500);

    return {
      path: target.relative,
      entries,
    };
  }

  read(requested, { startLine = 1, maxLines = 500 } = {}) {
    const target = this.resolvePath(requested);
    const stat = statSync(target.absolute);
    if (!stat.isFile()) {
      throw new MailboxError(`not a regular file: ${target.relative}`, 'INVALID');
    }
    if (stat.size > this.maxFileBytes) {
      throw new MailboxError(
        `file is larger than the ${this.maxFileBytes} byte limit`,
        'LIMIT'
      );
    }

    const buffer = readFileSync(target.absolute);
    if (buffer.subarray(0, 8_000).includes(0)) {
      throw new MailboxError(`binary files are not readable: ${target.relative}`, 'INVALID');
    }

    const allLines = buffer.toString('utf8').split('\n');
    const start = Math.max(1, Math.min(startLine, allLines.length));
    const count = Math.max(1, Math.min(maxLines, 2_000));
    const end = Math.min(allLines.length, start + count - 1);
    const lines = allLines.slice(start - 1, end);

    return {
      path: target.relative,
      start_line: start,
      end_line: end,
      total_lines: allLines.length,
      content: lines.join('\n'),
    };
  }

  search(query, requested = '.', { maxResults = 50 } = {}) {
    const needle = query.toLowerCase();
    const results = [];
    let filesSeen = 0;

    const visit = (absolute, rel) => {
      if (results.length >= maxResults || filesSeen >= this.maxFiles) return;
      const stat = statSync(absolute);
      if (stat.isDirectory()) {
        for (const entry of readdirSync(absolute, { withFileTypes: true })) {
          if (entry.isSymbolicLink()) continue;
          const childRel = join(rel, entry.name);
          if (this.isDenied(childRel)) continue;
          visit(join(absolute, entry.name), childRel);
          if (results.length >= maxResults || filesSeen >= this.maxFiles) return;
        }
        return;
      }
      if (!stat.isFile() || stat.size > this.maxFileBytes) return;

      filesSeen += 1;
      const buffer = readFileSync(absolute);
      if (buffer.subarray(0, 8_000).includes(0)) return;
      const lines = buffer.toString('utf8').split('\n');
      for (let index = 0; index < lines.length; index += 1) {
        if (lines[index].toLowerCase().includes(needle)) {
          results.push({
            path: rel,
            line: index + 1,
            text: lines[index].trim().slice(0, 300),
          });
          if (results.length >= maxResults) return;
        }
      }
    };

    const target = this.resolvePath(requested);
    visit(target.absolute, target.relative);
    return {
      query,
      path: target.relative,
      results,
      truncated: results.length >= maxResults || filesSeen >= this.maxFiles,
    };
  }
}
