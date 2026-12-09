// /health/live and /health/ready. A check answers true/false or a state word; a check that throws or outlasts
// `timeoutMs` is `fail`. Only `required` checks turn readiness red; the rest report.

export type CheckState = 'ok' | 'fail' | 'skip';
export type HealthCheck = () => Promise<boolean | CheckState> | boolean | CheckState;

export interface HealthOptions {
  version: string;
  checks: Record<string, HealthCheck>;
  required: string[];
  timeoutMs?: number;
}

// A fresh Response every time: a body is single-use.
const json = (body: unknown, status: number): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export function createHealth({ version, checks, required, timeoutMs = 3000 }: HealthOptions) {
  for (const name of required) {
    if (!Object.hasOwn(checks, name)) throw new Error(`health: required check '${name}' is not one of the checks`);
  }
  const isRequired = new Set(required);

  async function run(check: HealthCheck): Promise<CheckState> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        Promise.resolve(check()),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
        }),
      ]);
      return result === true ? 'ok' : result === false ? 'fail' : result;
    } catch {
      return 'fail';
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    live: () => json({ status: 'ok', version, checks: {} }, 200),
    ready: async () => {
      const names = Object.keys(checks);
      // Concurrently: serial probes add up past a monitor's timeout.
      const states = await Promise.all(names.map((name) => run(checks[name]!)));
      const result: Record<string, CheckState> = {};
      let ok = true;
      names.forEach((name, i) => {
        result[name] = states[i]!;
        if (states[i] === 'fail' && isRequired.has(name)) ok = false;
      });
      return json({ status: ok ? 'ok' : 'fail', version, checks: result }, ok ? 200 : 503);
    },
  };
}
