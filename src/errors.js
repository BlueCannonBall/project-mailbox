export class MailboxError extends Error {
  constructor(message, code = 'BAD_REQUEST') {
    super(message);
    this.name = 'MailboxError';
    this.code = code;
  }
}

export function requireString(value, label) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new MailboxError(`${label} is required`, 'INVALID');
  }
  return value.trim();
}

export function assertBody(value, label, max = 20_000) {
  const text = requireString(value, label);
  if (text.length > max) {
    throw new MailboxError(`${label} is longer than ${max} characters`, 'INVALID');
  }
  return text;
}
