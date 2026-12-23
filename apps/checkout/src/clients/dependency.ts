import { ProblemException } from '@blinkut/service-kit';

// A dependency that timed out, refused or answered 5xx. Retrying later is the right move, so it
// surfaces as 503 with Retry-After rather than a bare 500.
export class DependencyUnavailableError extends ProblemException {
  constructor(dependency: string, cause: unknown) {
    super(503, 'OVERLOADED', `${dependency} is unavailable, try again shortly`, 1);
    this.cause = cause;
  }
}

export async function fetchJson(
  dependency: string,
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; timeoutMs: number },
): Promise<{ status: number; body: unknown }> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method,
      body: init.body,
      headers: { 'content-type': 'application/json', ...init.headers },
      signal: AbortSignal.timeout(init.timeoutMs),
    });
  } catch (error) {
    throw new DependencyUnavailableError(dependency, error);
  }
  if (res.status >= 500) {
    throw new DependencyUnavailableError(dependency, new Error(`HTTP ${String(res.status)}`));
  }
  return { status: res.status, body: await res.json().catch(() => null) };
}
