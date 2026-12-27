export interface LogLine {
  time: string;
  service: string;
  line: unknown;
}

export interface LogSearch {
  service?: string;
  level?: string;
  contains?: string;
  start: Date;
  end: Date;
  limit: number;
}

interface Response<T> {
  status: string;
  data?: { resultType: string; result: T[] };
}

// Loki holds every container's stdout, labelled by compose service and log level.
export class Loki {
  constructor(private readonly baseUrl: string) {}

  async search(search: LogSearch): Promise<LogLine[]> {
    const result = await this.queryRange<{
      stream: Record<string, string>;
      values: [string, string][];
    }>(searchQuery(search), search, { limit: String(search.limit), direction: 'backward' });
    return result
      .flatMap((s) =>
        s.values.map(([ns, line]) => ({
          time: new Date(Number(BigInt(ns) / 1_000_000n)).toISOString(),
          service: s.stream.service ?? '?',
          line: parse(line),
        })),
      )
      .sort((a, b) => b.time.localeCompare(a.time))
      .slice(0, search.limit);
  }

  // Lines per service and level in each step: where a spike starts and who it came from.
  async counts(
    search: Omit<LogSearch, 'limit'>,
    stepSeconds: number,
  ): Promise<{ service: string; level: string; points: [string, number][] }[]> {
    const query = `sum by (service, level) (count_over_time(${searchQuery(search)} [${String(stepSeconds)}s]))`;
    const result = await this.queryRange<{
      metric: Record<string, string>;
      values: [number, string][];
    }>(query, search, { step: String(stepSeconds) });
    return result.map((r) => ({
      service: r.metric.service ?? '?',
      level: r.metric.level ?? '?',
      points: r.values.map(([t, v]) => [new Date(t * 1000).toISOString(), Number(v)]),
    }));
  }

  private async queryRange<T>(
    query: string,
    { start, end }: { start: Date; end: Date },
    extra: Record<string, string>,
  ): Promise<T[]> {
    const params = new URLSearchParams({
      query,
      start: String(start.getTime() * 1_000_000),
      end: String(end.getTime() * 1_000_000),
      ...extra,
    });
    const res = await fetch(`${this.baseUrl}/loki/api/v1/query_range?${params.toString()}`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Loki rejected the query: ${await res.text()}`);
    const body = (await res.json()) as Response<T>;
    return body.data?.result ?? [];
  }
}

export function searchQuery({ service, level, contains }: Omit<LogSearch, 'limit'>): string {
  const matchers = [
    service ? `service=${JSON.stringify(service)}` : 'service=~".+"',
    ...(level ? [`level=${JSON.stringify(level)}`] : []),
  ];
  return `{${matchers.join(', ')}}${contains ? ` |= ${JSON.stringify(contains)}` : ''}`;
}

function parse(line: string): unknown {
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return line;
  }
}
