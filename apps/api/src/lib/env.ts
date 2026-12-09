// A small typed reader for environment variables. Each field says how to parse one variable; `readSchema` parses
// them all and throws one error that lists every problem, so a bad deploy says everything at once. Secret values
// never appear in an error.

export type EnvSource = Record<string, string | undefined>;

interface Base {
  describe: string;
  example?: string;
  secret?: boolean;
}

export interface Field<T> extends Base {
  parse(raw: string | undefined, name: string): T;
}

class Invalid extends Error {}

const present = (raw: string | undefined): raw is string => raw !== undefined && raw.trim() !== '';

function field<T>(
  options: Base & { optional?: boolean; default?: T },
  convert: (raw: string, name: string) => T,
): Field<T> {
  return {
    describe: options.describe,
    ...(options.example !== undefined ? { example: options.example } : {}),
    ...(options.secret ? { secret: true } : {}),
    parse(raw, name) {
      if (!present(raw)) {
        if (options.default !== undefined) return options.default;
        if (options.optional) return null as T;
        throw new Invalid(`${name} is required`);
      }
      return convert(raw.trim(), name);
    },
  };
}

export function str(o: Base & { optional: true; min?: number }): Field<string | null>;
export function str(o: Base & { default?: string; min?: number }): Field<string>;
export function str(o: Base & { optional?: boolean; default?: string; min?: number }): Field<string | null> {
  return field<string | null>(o, (raw, name) => {
    if (o.min !== undefined && raw.length < o.min) throw new Invalid(`${name} must be at least ${o.min} characters`);
    return raw;
  });
}

export function num(o: Base & { default?: number; min?: number; max?: number }): Field<number> {
  return field<number>(o, (raw, name) => {
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new Invalid(`${name} must be a number`);
    if (o.min !== undefined && n < o.min) throw new Invalid(`${name} must be at least ${o.min}`);
    if (o.max !== undefined && n > o.max) throw new Invalid(`${name} must be at most ${o.max}`);
    return n;
  });
}

export function bool(o: Base & { default: boolean }): Field<boolean> {
  return field<boolean>(o, (raw, name) => {
    if (/^(1|true|yes|on)$/i.test(raw)) return true;
    if (/^(0|false|no|off)$/i.test(raw)) return false;
    throw new Invalid(`${name} must be true or false`);
  });
}

export function url(o: Base & { optional: true; protocols?: string[] }): Field<string | null>;
export function url(o: Base & { default?: string; protocols?: string[] }): Field<string>;
export function url(o: Base & { optional?: boolean; default?: string; protocols?: string[] }): Field<string | null> {
  return field<string | null>(o, (raw, name) => {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Invalid(`${name} must be a URL`);
    }
    const protocols = o.protocols ?? ['http', 'https'];
    if (!protocols.includes(parsed.protocol.replace(/:$/, ''))) throw new Invalid(`${name} must use ${protocols.join(' or ')}`);
    return raw;
  });
}

export function enumOf<const T extends string>(values: readonly T[], o: Base & { default: T }): Field<T> {
  return field<T>(o, (raw, name) => {
    if (!(values as readonly string[]).includes(raw)) throw new Invalid(`${name} must be one of ${values.join(', ')}`);
    return raw as T;
  });
}

export type Parsed<S extends Record<string, Field<unknown>>> = { [K in keyof S]: S[K] extends Field<infer T> ? T : never };

export function readSchema<S extends Record<string, Field<unknown>>>(schema: S, source: EnvSource): Parsed<S> {
  const out: Record<string, unknown> = {};
  const problems: string[] = [];
  for (const [name, f] of Object.entries(schema)) {
    try {
      out[name] = f.parse(source[name], name);
    } catch (error) {
      if (!(error instanceof Invalid)) throw error;
      problems.push(error.message);
    }
  }
  if (problems.length) throw new Error(`environment: ${problems.join('; ')}`);
  return out as Parsed<S>;
}

