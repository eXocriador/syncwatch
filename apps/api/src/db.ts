import pg from 'pg';

// The product tables came from Prisma: `timestamp(3)` WITHOUT time zone, holding UTC. pg would read those as
// local time and write a Date with the process's offset, which the column silently drops (TZ is Europe/Kyiv).
pg.types.setTypeParser(pg.types.builtins.TIMESTAMP, (value) => new Date(`${value.replace(' ', 'T')}Z`));
pg.defaults.parseInputDatesAsUTC = true;

export type Db = pg.Pool;

export function createPool(connectionString: string): Db {
  return new pg.Pool({ connectionString, max: 8, options: '-c TimeZone=UTC' });
}
