import pino from 'pino';

export type LogFields = Record<string, unknown>;

/** One JSON line per event. Never pass secrets, cookies or tokens in `fields`. */
export function createLogger({ service, level }: { service: string; level: string }) {
  const logger = pino({ level, base: { service }, timestamp: pino.stdTimeFunctions.isoTime });
  return {
    logger,
    logInfo: (event: string, fields: LogFields = {}) => logger.info({ event, ...fields }, event),
    logWarn: (event: string, fields: LogFields = {}) => logger.warn({ event, ...fields }, event),
    logError: (event: string, error: unknown, fields: LogFields = {}) =>
      logger.error({ event, err: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined, ...fields }, event),
  };
}
