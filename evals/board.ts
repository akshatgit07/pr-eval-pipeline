import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { run } from './util.ts';
import { TRACES_DIR } from './config.ts';

/**
 * Thin wrapper over the Vercel Board CLI (Vercel CLI >= 69).
 * Lifecycle per scenario:  tasks create --claim → complete | fail | block (needs a human).
 * If Board is unavailable (old CLI, no auth, --no-board) everything is appended to a local JSONL log instead.
 */
export class Board {
  private enabled: boolean;
  constructor(
    private channel: string,
    enabled: boolean,
  ) {
    this.enabled = enabled;
  }

  get active() {
    return this.enabled;
  }

  private async local(event: string, data: Record<string, unknown>) {
    await mkdir(TRACES_DIR, { recursive: true });
    await appendFile(path.join(TRACES_DIR, 'board-local.jsonl'), JSON.stringify({ at: new Date().toISOString(), event, ...data }) + '\n');
  }

  private async cli(args: string[]) {
    const { stdout } = await run('vercel', ['board', ...args, '--json'], { timeoutMs: 60_000 });
    return stdout;
  }

  /** Probe auth + ensure the channel exists. Disables Board (local fallback) on any failure. */
  async init() {
    if (!this.enabled) return;
    try {
      await run('vercel', ['board', 'whoami'], { timeoutMs: 30_000 });
      const listing = JSON.parse(await this.cli(['channels'])) as { channels?: { path: string }[] };
      if (!listing.channels?.some((c) => c.path === this.channel)) {
        await this.cli(['channels', 'create', this.channel]);
      }
    } catch (err) {
      console.warn(`[board] unavailable, logging tasks locally: ${(err as Error).message.split('\n')[0]}`);
      this.enabled = false;
    }
  }

  private static idFrom(stdout: string): string {
    try {
      const j = JSON.parse(stdout) as Record<string, any>;
      const id = j.id ?? j.message?.id ?? j.task?.id ?? j.thread?.id;
      if (typeof id === 'string') return id;
    } catch {
      /* fall through */
    }
    const m = stdout.match(/\b(?:msg|thr|tsk|task)_[A-Za-z0-9_-]+/);
    if (!m) throw new Error(`could not parse Board id from: ${stdout.slice(0, 200)}`);
    return m[0];
  }

  async createTask(text: string, labels: Record<string, string>, idempotencyKey: string): Promise<string | null> {
    if (!this.enabled) {
      await this.local('create', { text, labels });
      return null;
    }
    const args = ['tasks', 'create', this.channel, text, '--claim', '--idempotency-key', idempotencyKey];
    for (const [k, v] of Object.entries(labels)) args.push('--label', `${k}=${v}`);
    try {
      return Board.idFrom(await this.cli(args));
    } catch (err) {
      console.warn(`[board] create failed: ${(err as Error).message.split('\n')[0]}`);
      await this.local('create', { text, labels });
      return null;
    }
  }

  private async transition(verb: 'complete' | 'fail' | 'block', id: string | null, text: string, labels: Record<string, string> = {}) {
    if (!this.enabled || !id) return this.local(verb, { id, text, labels });
    try {
      await this.cli(['tasks', verb, id, text]);
      if (Object.keys(labels).length) {
        await this.cli(['label', id, ...Object.entries(labels).map(([k, v]) => `${k}=${v}`)]);
      }
    } catch (err) {
      console.warn(`[board] ${verb} ${id} failed: ${(err as Error).message.split('\n')[0]}`);
    }
  }

  complete(id: string | null, text: string, labels?: Record<string, string>) {
    return this.transition('complete', id, text, labels);
  }
  fail(id: string | null, text: string, labels?: Record<string, string>) {
    return this.transition('fail', id, text, labels);
  }
  /** Hold the task for a person — used for every FAIL / low-confidence verdict (HITL gate). */
  blockForHuman(id: string | null, text: string, labels?: Record<string, string>) {
    return this.transition('block', id, text, labels);
  }

  async post(text: string) {
    if (!this.enabled) return this.local('post', { text });
    try {
      await this.cli(['post', this.channel, text]);
    } catch (err) {
      console.warn(`[board] post failed: ${(err as Error).message.split('\n')[0]}`);
    }
  }
}
