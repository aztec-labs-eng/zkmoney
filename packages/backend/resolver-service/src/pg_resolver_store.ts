import { createLogger } from '@aztec-labs/foundation/log';

import { MAX_NONCE } from '@obsidion/core/constants';

import { readFile } from 'node:fs/promises';
import pg from 'pg';
import type { Hex } from 'viem';

import { EXPIRATION_TIME_DAYS, type ResolverStore } from './resolver_store.js';

export type PgResolverStoreOptions = {
  poolMax: number;
  schema?: string;
  createSchema?: boolean;
  caPath?: string;
};

export class PgResolverStore implements ResolverStore {
  private constructor(
    private readonly pool: pg.Pool,
    private readonly schema?: string,
  ) {}

  #table(name: string): string {
    return this.schema ? `"${this.schema}"."${name}"` : name;
  }

  static async open(url: string, options: PgResolverStoreOptions): Promise<PgResolverStore> {
    if (options.schema && !/^[a-z][a-z0-9_]{0,62}$/.test(options.schema)) {
      throw new Error('The resolver database schema must be a lowercase SQL identifier.');
    }
    const ssl = options.caPath ? { ca: await readFile(options.caPath, 'utf8') } : undefined;
    const pool = new pg.Pool({
      connectionString: url,
      max: options.poolMax,
      ssl,
      connectionTimeoutMillis: 5_000,
      // eslint-disable-next-line camelcase
      query_timeout: 10_000,
      keepAlive: true,
    });
    const log = createLogger('oxide:resolver:store');
    pool.on('error', err => log.warn(`idle store connection dropped: ${err.message}`));
    const store = new PgResolverStore(pool, options.schema);
    try {
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        await connection.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          `oxide-resolver:${options.schema ?? 'default'}`,
        ]);
        if (options.schema && options.createSchema) {
          await connection.query(`CREATE SCHEMA IF NOT EXISTS "${options.schema}"`);
        } else if (options.schema) {
          const existing = await connection.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [options.schema]);
          if (existing.rowCount === 0) {
            throw new Error(`resolver schema ${options.schema} must be created before the gateway starts`);
          }
        }
        await store.#migrate(connection);
        await connection.query('COMMIT');
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    } catch (err) {
      await pool.end();
      throw err;
    }
    return store;
  }

  async #migrate(connection: pg.PoolClient): Promise<void> {
    await connection.query(`
      CREATE TABLE IF NOT EXISTS ${this.#table('nonces')} (
        user_address TEXT NOT NULL,
        day INTEGER NOT NULL,
        n INTEGER NOT NULL,
        PRIMARY KEY (user_address, day)
      );
    `);
  }

  async nextNonce(userIdentifier: Hex, day: number): Promise<number> {
    const res = await this.pool.query<{ nonce: number }>({
      text: `
        INSERT INTO ${this.#table('nonces')} (user_address, day, n) VALUES ($1, $2, 1)
        ON CONFLICT (user_address, day) DO UPDATE SET n = nonces.n + 1 WHERE nonces.n < $3
        RETURNING n - 1 AS nonce
      `,
      values: [userIdentifier, day, MAX_NONCE],
    });
    if (res.rowCount === 0) {
      throw new Error(`nonce space exhausted for ${userIdentifier}:${day}`);
    }
    return res.rows[0].nonce;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async pruneNonces(currentDay: number): Promise<number> {
    const res = await this.pool.query({
      text: `DELETE FROM ${this.#table('nonces')} WHERE day < $1`,
      values: [currentDay - EXPIRATION_TIME_DAYS],
    });
    return res.rowCount ?? 0;
  }
}
