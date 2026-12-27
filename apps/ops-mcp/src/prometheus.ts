export interface Sample {
  labels: Record<string, string>;
  value: number;
}

export interface Series {
  labels: Record<string, string>;
  points: [time: string, value: number][];
}

interface Response {
  status: string;
  error?: string;
  data?: { resultType: string; result: unknown[] };
}

export class Prometheus {
  constructor(private readonly baseUrl: string) {}

  // At `time` (default now), so "what was it at 20:03" is one call.
  async query(promql: string, time?: Date): Promise<Sample[]> {
    const params = new URLSearchParams({ query: promql });
    if (time) params.set('time', String(time.getTime() / 1000));
    const data = await this.get('query', params);
    if (data.resultType !== 'vector') {
      throw new Error(`Expected an instant vector, got ${data.resultType}`);
    }
    const result = data.result as { metric: Record<string, string>; value: [number, string] }[];
    return result.map((r) => ({ labels: r.metric, value: Number(r.value[1]) }));
  }

  async range(promql: string, start: Date, end: Date, stepSeconds: number): Promise<Series[]> {
    const params = new URLSearchParams({
      query: promql,
      start: String(start.getTime() / 1000),
      end: String(end.getTime() / 1000),
      step: String(stepSeconds),
    });
    const data = await this.get('query_range', params);
    const result = data.result as { metric: Record<string, string>; values: [number, string][] }[];
    return result.map((r) => ({
      labels: r.metric,
      points: r.values.map(([t, v]) => [new Date(t * 1000).toISOString(), Number(v)]),
    }));
  }

  private async get(endpoint: string, params: URLSearchParams) {
    const res = await fetch(`${this.baseUrl}/api/v1/${endpoint}?${params.toString()}`, {
      signal: AbortSignal.timeout(5000),
    });
    const body = (await res.json()) as Response;
    if (body.status !== 'success' || !body.data) {
      throw new Error(`Prometheus rejected the query: ${body.error ?? res.statusText}`);
    }
    return body.data;
  }
}
