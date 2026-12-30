/**
 * @meetup/db
 * Drizzle ORM + Cloud SQL PostgreSQL client and schema entrypoint.
 * Uses discrete SQL_HOST, SQL_USER, SQL_PASSWORD, and SQL_DB_NAME parameters.
 */

export { db, createPool } from '../../../src/db/index.ts';
export * from './schema.ts';
