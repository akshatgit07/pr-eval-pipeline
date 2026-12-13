import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const pexec = promisify(execFile);

export async function run(cmd: string, args: string[], opts: { input?: string; cwd?: string; timeoutMs?: number } = {}) {
  const p = pexec(cmd, args, { cwd: opts.cwd, timeout: opts.timeoutMs ?? 120_000, maxBuffer: 32 * 1024 * 1024 });
  if (opts.input !== undefined) {
    p.child.stdin?.end(opts.input);
  }
  const { stdout, stderr } = await p;
  return { stdout: stdout.toString(), stderr: stderr.toString() };
}

export async function hasBinary(name: string): Promise<boolean> {
  try {
    await run('which', [name], { timeoutMs: 5_000 });
    return true;
  } catch {
    return false;
  }
}

const SECRET_PATTERNS = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g,
  /\bvck_[A-Za-z0-9]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, // JWT
  /(x-vercel-protection-bypass["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi,
];

/** Redact token-shaped strings before anything is written to disk or a public dashboard. */
export function redact<T>(value: T): T {
  let s = JSON.stringify(value);
  for (const re of SECRET_PATTERNS) s = s.replace(re, (_m, prefix) => (typeof prefix === 'string' ? `${prefix}[REDACTED]` : '[REDACTED]'));
  return JSON.parse(s) as T;
}

export async function writeJson(file: string, data: unknown) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(redact(data), null, 2));
}

/** Extract the first JSON object from free-form model/CLI output. */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const startArr = body.indexOf('[');
  const s = startArr !== -1 && (start === -1 || startArr < start) ? startArr : start;
  if (s === -1) throw new Error('no JSON found in output');
  const open = body[s];
  const close = open === '{' ? '}' : ']';
  const e = body.lastIndexOf(close);
  return JSON.parse(body.slice(s, e + 1));
}

export function parseArgs(argv: string[]) {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else {
      out[key] = next;
      i++;
    }
  }
  return out;
}
