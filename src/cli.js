import { parseArgs } from 'node:util';

export function numberOption(value, fallback) {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`expected a positive number, got ${value}`);
  }
  return parsed;
}

export function parseOptions(options) {
  return parseArgs({
    allowPositionals: true,
    options: { ...options, help: { type: 'boolean' } },
  });
}

export function runMain(main) {
  main().catch((error) => {
    console.error(`error: ${error.message}`);
    process.exit(1);
  });
}
