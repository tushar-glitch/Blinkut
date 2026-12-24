export interface Sample {
  labels: Record<string, string>;
  value: number;
}

export class Prometheus {
  constructor(private readonly baseUrl: string) {}

  async query(promql: string): Promise<Sample[]> {
    const url = `${this.baseUrl}/api/v1/query?query=${encodeURIComponent(promql)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    const body = (await res.json()) as {
      status: string;
      error?: string;
      data?: {
        resultType: string;
        result: { metric: Record<string, string>; value: [number, string] }[];
      };
    };
    if (body.status !== 'success' || !body.data) {
      throw new Error(`Prometheus rejected the query: ${body.error ?? res.statusText}`);
    }
    if (body.data.resultType !== 'vector') {
      throw new Error(`Expected an instant vector, got ${body.data.resultType}`);
    }
    return body.data.result.map((r) => ({ labels: r.metric, value: Number(r.value[1]) }));
  }
}
