import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { redactExternalError, redactExternalText } from '../../security/externalTextRedaction';

const execFileAsync = promisify(execFile);

export interface CodexInstallation {
  executablePath: string;
  version: string;
}

export interface JsonRpcResponse {
  jsonrpc?: string;
  id?: string | number | null;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

export interface JsonRpcNotification {
  jsonrpc?: string;
  method: string;
  params?: unknown;
}

export interface JsonRpcServerRequest extends JsonRpcNotification {
  id: string | number;
}

export type CodexServerMessage = JsonRpcResponse | JsonRpcNotification;

export class CodexTransportError extends Error {
  readonly uncertain: boolean;

  constructor(message: string, uncertain = false) {
    super(message);
    this.name = 'CodexTransportError';
    this.uncertain = uncertain;
  }
}

async function canReadFile(candidate: string): Promise<boolean> {
  try {
    await access(candidate);
    return true;
  } catch {
    return false;
  }
}

async function readVersion(candidate: string): Promise<string | null> {
  try {
    const result = await execFileAsync(candidate, ['--version'], { windowsHide: true, timeout: 15_000 });
    const output = `${result.stdout}\n${result.stderr}`.trim();
    const match = output.match(/codex-cli\s+([^\s]+)/i) ?? output.match(/([^\s]+\.[^\s]+)/);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Resolves the runnable Codex CLI, preferring the user-installed binary over a WindowsApps shim. */
export async function resolveCodexInstallation(): Promise<CodexInstallation | null> {
  const candidates: string[] = [];
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) candidates.push(path.join(localAppData, 'OpenAI', 'Codex', 'bin', 'codex.exe'));
    candidates.push('codex.exe');
  } else {
    candidates.push('codex');
  }

  if (process.platform === 'win32') {
    try {
      const result = await execFileAsync('where.exe', ['codex.exe'], { windowsHide: true, timeout: 5_000 });
      candidates.push(...String(result.stdout).split(/\r?\n/).map((item) => item.trim()).filter(Boolean));
    } catch {
      // PATH lookup is best effort; the known user install remains the primary candidate.
    }
  }

  const seen = new Set<string>();
  for (const candidate of candidates) {
    const normalized = candidate.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    if (path.isAbsolute(candidate) && !(await canReadFile(candidate))) continue;
    const version = await readVersion(candidate);
    if (version) return { executablePath: candidate, version };
  }
  return null;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: NodeJS.Timeout;
  uncertainOnTimeout: boolean;
}

export interface CodexAppServerClientOptions {
  cwd: string;
  onMessage?: (message: CodexServerMessage) => void;
  onServerRequest?: (request: JsonRpcServerRequest) => void;
  onDiagnostic?: (message: string) => void;
  onExit?: (error: string | null) => void;
}

/** Minimal JSON-RPC stdio transport for the installed Codex app-server. */
export class CodexAppServerClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private nextRequestId = 1;
  private readonly pending = new Map<string | number, PendingRequest>();
  private started = false;

  constructor(private readonly options: CodexAppServerClientOptions) {}

  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  isRunning(): boolean {
    return this.started && this.child !== null && !this.child.killed;
  }

  async start(): Promise<void> {
    if (this.isRunning()) return;
    const installation = await resolveCodexInstallation();
    if (!installation) throw new Error('Codex CLI installation was not found.');

    const child = spawn(installation.executablePath, ['app-server', '--listen', 'stdio://'], {
      cwd: this.options.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    this.started = true;
    this.buffer = '';

    child.stdout.on('data', (chunk: Buffer | string) => this.consumeStdout(String(chunk)));
    child.stderr.on('data', (chunk: Buffer | string) => {
      const text = redactExternalText(String(chunk)).trim();
      if (text) this.options.onDiagnostic?.(text.slice(0, 2_000));
    });
    child.on('error', (error) => this.handleExit(redactExternalError(error)));
    child.on('exit', (code, signal) => {
      if (this.started) this.handleExit(`Codex app-server exited (${code ?? 'null'}${signal ? `, ${signal}` : ''}).`);
    });

    try {
      await this.request('initialize', {
        clientInfo: { name: 'rookiedsh', version: '0.7.2' },
        capabilities: { experimentalApi: true },
      }, 30_000, false);
      this.send({ jsonrpc: '2.0', method: 'initialized', params: {} });
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.started = false;
    this.child = null;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new CodexTransportError(`Codex app-server request ${String(id)} was cancelled.`, pending.uncertainOnTimeout));
    }
    this.pending.clear();
    if (!child) return;
    try { child.stdin.end(); } catch { /* already closed */ }
    if (!child.killed) child.kill();
  }

  async request<T = unknown>(method: string, params: unknown, timeoutMs = 45_000, uncertainOnTimeout = false): Promise<T> {
    if (!this.isRunning()) throw new CodexTransportError('Codex app-server is not running.');
    const id = this.nextRequestId++;
    const response = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CodexTransportError(`Codex request timed out: ${method}`, uncertainOnTimeout));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, uncertainOnTimeout });
    });
    this.send({ jsonrpc: '2.0', id, method, params });
    return response as Promise<T>;
  }

  respondToServerRequest(id: string | number, result?: unknown, error?: { code: number; message: string }): void {
    this.send({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) });
  }

  private send(message: Record<string, unknown>): void {
    if (!this.child || !this.started) throw new CodexTransportError('Codex app-server is not running.');
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private consumeStdout(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.consumeMessage(line);
      newline = this.buffer.indexOf('\n');
    }
  }

  private consumeMessage(line: string): void {
    let message: CodexServerMessage;
    try {
      message = JSON.parse(line) as CodexServerMessage;
    } catch {
      this.options.onDiagnostic?.(`Codex app-server emitted non-JSON output: ${line.slice(0, 500)}`);
      return;
    }

    if ('id' in message && (message.id === null || message.id === undefined)) {
      this.options.onMessage?.(message);
      return;
    }
    if ('id' in message && message.id !== null && message.id !== undefined && ('result' in message || 'error' in message)) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        pending.reject(new CodexTransportError(message.error.message ?? 'Codex app-server request failed.'));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if ('method' in message) {
      if ('id' in message && message.id !== undefined && message.id !== null) {
        this.options.onServerRequest?.(message as JsonRpcServerRequest);
      } else {
        this.options.onMessage?.(message);
      }
    }
  }

  private handleExit(error: string | null): void {
    if (!this.started) return;
    this.started = false;
    this.child = null;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new CodexTransportError(error ?? `Codex app-server request ${String(id)} failed.`, pending.uncertainOnTimeout));
    }
    this.pending.clear();
    this.options.onExit?.(error);
  }
}
