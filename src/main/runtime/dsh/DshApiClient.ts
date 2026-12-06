import { randomUUID } from 'node:crypto';
import { redactExternalText } from '../../security/externalTextRedaction';

interface RpcSuccess<T> {
  ok: true;
  value: T;
}

interface RpcFailure {
  ok: false;
  error: { message?: string; code?: string };
}

interface DshRpcResponse<T> {
  type?: string;
  result?: RpcSuccess<T> | RpcFailure;
}

export type DshApiFailureKind =
  | 'API_NOT_READY'
  | 'CONNECTION_REFUSED'
  | 'TIMEOUT'
  | 'METHOD_UNAVAILABLE'
  | 'TRANSPORT_ERROR'
  | 'OTHER';

export class DshApiError extends Error {
  readonly code: string | null;
  readonly kind: DshApiFailureKind;

  constructor(message: string, code: string | null = null, kind: DshApiFailureKind = 'OTHER') {
    super(redactExternalText(message));
    this.name = 'DshApiError';
    this.code = code;
    this.kind = kind;
  }
}

export function describeDshApiError(error: unknown): string {
  if (error instanceof DshApiError) return `[${error.kind}] ${error.message}`;
  return redactExternalText(error instanceof Error ? error.message : String(error));
}

/** Minimal client for the confirmed DSH localhost RPC surface. */
export class DshApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs = 8_000,
  ) {}

  async call<T>(method: string, payload: Record<string, unknown>): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const url = new URL(this.baseUrl);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new DshApiError('DeepSeek Harness URL must use HTTP or HTTPS.');
      }
      const response = await fetch(`${url.toString().replace(/\/$/, '')}/api/${method}`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'client-request',
          rpcId: randomUUID(),
          method,
          payload,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const kind: DshApiFailureKind = response.status === 404 || response.status === 405
          ? 'METHOD_UNAVAILABLE'
          : response.status === 502 || response.status === 503 || response.status === 504
            ? 'API_NOT_READY'
            : 'OTHER';
        throw new DshApiError(`DeepSeek Harness API returned HTTP ${response.status}.`, String(response.status), kind);
      }
      const body = await response.json() as DshRpcResponse<T>;
      const result = body.result;
      if (!result) throw new DshApiError(`DeepSeek Harness API returned an invalid ${method} response.`);
      if (!result.ok) {
        const code = result.error.code ?? null;
        const kind: DshApiFailureKind = code && /not[_-]?found|method|unsupported/i.test(code)
          ? 'METHOD_UNAVAILABLE'
          : 'OTHER';
        throw new DshApiError(result.error.message ?? `DeepSeek Harness rejected ${method}.`, code, kind);
      }
      return result.value;
    } catch (error) {
      if (error instanceof DshApiError) throw error;
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new DshApiError(`DeepSeek Harness API request timed out: ${method}.`, null, 'TIMEOUT');
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new DshApiError(`DeepSeek Harness API request timed out: ${method}.`, null, 'TIMEOUT');
      }
      const cause = error instanceof Error && 'cause' in error ? (error as Error & { cause?: { code?: string } }).cause : undefined;
      const code = cause?.code;
      const kind: DshApiFailureKind = code === 'ECONNREFUSED'
        ? 'CONNECTION_REFUSED'
        : code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT'
          ? 'TRANSPORT_ERROR'
          : 'OTHER';
      throw new DshApiError(error instanceof Error ? error.message : String(error), code ?? null, kind);
    } finally {
      clearTimeout(timer);
    }
  }
}
