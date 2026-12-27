import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export interface DbClient {
  dialect: 'sqlite' | 'postgres';
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  execute(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  execRaw(sql: string): Promise<void>;
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function toPgPlaceholders(sql: string): string {
  let idx = 0;
  let inSingle = false;
  let out = '';
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" && sql[i - 1] !== '\\') {
      inSingle = !inSingle;
      out += ch;
    } else if (ch === '?' && !inSingle) {
      idx += 1;
      out += `$${idx}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function normalizeSqlParam(v: unknown): unknown {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === undefined) return null;
  return v;
}

interface SqliteLikeStatement {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): { changes?: number | bigint };
}

interface SqliteLikeDb {
  exec(sql: string): void;
  prepare(sql: string): SqliteLikeStatement;
  close(): void;
}

function openSqlite(sqlitePath: string): SqliteLikeDb {
  if (sqlitePath !== ':memory:') {
    const dir = path.dirname(sqlitePath);
    fs.mkdirSync(dir, { recursive: true });
  }
  try {
    const BetterSqlite3 = require('better-sqlite3');
    const db = new BetterSqlite3(sqlitePath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    return db;
  } catch {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(sqlitePath);
    db.exec('PRAGMA foreign_keys = ON;');
    return db;
  }
}

export function createSqliteClient(sqlitePath: string): DbClient {
  const raw = openSqlite(sqlitePath);

  const client: DbClient = {
    dialect: 'sqlite',
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
      const stmt = raw.prepare(sql);
      return stmt.all(...params.map(normalizeSqlParam)) as T[];
    },
    async queryOne<T = Record<string, unknown>>(
      sql: string,
      params: unknown[] = []
    ): Promise<T | null> {
      const stmt = raw.prepare(sql);
      const row = stmt.get(...params.map(normalizeSqlParam)) as T | undefined;
      return row ?? null;
    },
    async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
      const stmt = raw.prepare(sql);
      const info = stmt.run(...params.map(normalizeSqlParam));
      return { changes: Number(info.changes ?? 0) };
    },
    async execRaw(sql: string): Promise<void> {
      raw.exec(sql);
    },
    async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
      raw.exec('BEGIN IMMEDIATE;');
      try {
        const result = await fn(client);
        raw.exec('COMMIT;');
        return result;
      } catch (err) {
        try {
          raw.exec('ROLLBACK;');
        } catch {
          // ignore rollback error
        }
        throw err;
      }
    },
    async close(): Promise<void> {
      raw.close();
    },
  };

  return client;
}

export async function createPostgresClient(databaseUrl: string): Promise<DbClient> {
  const { Pool } = await import('pg');
  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: databaseUrl.includes('localhost') || databaseUrl.includes('127.0.0.1')
      ? undefined
      : { rejectUnauthorized: false },
  });

  function wrapQueryable(q: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }> }): DbClient {
    return {
      dialect: 'postgres',
      async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
        const res = await q.query(toPgPlaceholders(sql), params);
        return res.rows as T[];
      },
      async queryOne<T = Record<string, unknown>>(
        sql: string,
        params: unknown[] = []
      ): Promise<T | null> {
        const res = await q.query(toPgPlaceholders(sql), params);
        return (res.rows[0] as T | undefined) ?? null;
      },
      async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
        const res = await q.query(toPgPlaceholders(sql), params);
        return { changes: res.rowCount ?? 0 };
      },
      async execRaw(sql: string): Promise<void> {
        await q.query(sql);
      },
      async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
        const conn = await pool.connect();
        try {
          await conn.query('BEGIN');
          const txClient = wrapQueryable(conn);
          const result = await fn(txClient);
          await conn.query('COMMIT');
          return result;
        } catch (err) {
          await conn.query('ROLLBACK');
          throw err;
        } finally {
          conn.release();
        }
      },
      async close(): Promise<void> {
        await pool.end();
      },
    };
  }

  return wrapQueryable(pool);
}

export async function createDbClient(options?: {
  databaseUrl?: string;
  sqlitePath?: string;
}): Promise<DbClient> {
  const databaseUrl = options?.databaseUrl ?? process.env.DATABASE_URL;
  if (databaseUrl && /^postgres(ql)?:\/\//i.test(databaseUrl)) {
    return createPostgresClient(databaseUrl);
  }
  const sqlitePath =
    options?.sqlitePath ??
    process.env.SQLITE_PATH ??
    path.resolve(process.cwd(), 'data', 'twiggy.db');
  return createSqliteClient(sqlitePath);
}
