import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

function buildSslConfig(): PoolConfig['ssl'] {
  const mode = (process.env['CLOUD_SQL_SSL'] || '').trim().toLowerCase();
  const caCert = process.env['CLOUD_SQL_CA_CERT']?.trim();
  if (!mode || mode === 'false' || mode === 'disable') {
    return undefined;
  }
  if (caCert) {
    return {
      rejectUnauthorized: true,
      ca: caCert.replace(/\\n/g, '\n'),
    };
  }
  if (mode === 'verify-full' || mode === 'verify-ca') {
    return { rejectUnauthorized: true };
  }
  // 'require' / 'true': encrypts transport with TLS
  return { rejectUnauthorized: process.env['NODE_ENV'] === 'production' };
}

function resolveSqlHost(): string | undefined {
  const instanceConnName = process.env['CLOUD_SQL_INSTANCE_CONNECTION_NAME']?.trim();
  if (instanceConnName) {
    return `/cloudsql/${instanceConnName}`;
  }
  return process.env['SQL_HOST'];
}

export function getDatabaseTransportSummary(): {
  mode: 'unix_socket' | 'tls' | 'local_private_proxy';
  sslEnabled: boolean;
} {
  if (process.env['CLOUD_SQL_INSTANCE_CONNECTION_NAME']?.trim()) {
    return { mode: 'unix_socket', sslEnabled: true };
  }
  const ssl = buildSslConfig();
  if (ssl) {
    return { mode: 'tls', sslEnabled: true };
  }
  return { mode: 'local_private_proxy', sslEnabled: false };
}

export const createPool = () => {
  if (!global._postgresPool) {
    const ssl = buildSslConfig();
    const config: PoolConfig = {
      host: resolveSqlHost(),
      port: process.env['SQL_PORT'] ? Number(process.env['SQL_PORT']) : undefined,
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      max: 10,
      connectionTimeoutMillis: 15000,
      ...(ssl ? { ssl } : {}),
    };

    global._postgresPool = new Pool(config);

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err.message);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });
