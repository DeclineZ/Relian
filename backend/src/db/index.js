import fs from 'node:fs';
import { config } from '../config.js';
import { schemaSql } from './schema.js';

/**
 * Two interchangeable Postgres backends behind one tiny interface:
 *   - PGlite (Postgres compiled to WASM, in-process) with pgvector: zero-setup local default.
 *   - node-postgres against DATABASE_URL: Supabase, Neon, or the docker-compose pgvector image.
 * Every query in the app is plain Postgres SQL, so both run the same code.
 *
 * @typedef {{ query: (sql: string, params?: any[]) => Promise<any[]>,
 *             tx: <T>(fn: (q: { query: (sql: string, params?: any[]) => Promise<any[]> }) => Promise<T>) => Promise<T>,
 *             exec: (sql: string) => Promise<void>,
 *             close: () => Promise<void>, kind: 'pglite' | 'postgres' }} Db
 */

async function createPglite(dataDir) {
  const { PGlite } = await import('@electric-sql/pglite');
  const { vector } = await import('@electric-sql/pglite-pgvector');
  if (dataDir) fs.mkdirSync(dataDir, { recursive: true });
  const pg = await PGlite.create({ dataDir, extensions: { vector } });
  const wrap = (runner) => ({
    query: async (sql, params = []) => (await runner.query(sql, params)).rows,
  });
  return {
    kind: 'pglite',
    ...wrap(pg),
    exec: async (sql) => { await pg.exec(sql); },
    tx: (fn) => pg.transaction((t) => fn(wrap(t))),
    close: () => pg.close(),
  };
}

async function createPostgres(url, ssl) {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({
    connectionString: url,
    ssl: ssl ? { rejectUnauthorized: false } : undefined,
    max: 8,
  });
  // pgvector >= 0.8: keep scanning the HNSW graph until the notebook filter yields enough rows.
  pool.on('connect', (client) => {
    client.query('SET hnsw.iterative_scan = relaxed_order').catch(() => {});
  });
  const wrap = (runner) => ({
    query: async (sql, params = []) => (await runner.query(sql, params)).rows,
  });
  return {
    kind: 'postgres',
    ...wrap(pool),
    exec: async (sql) => { await pool.query(sql); },
    tx: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(wrap(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

/** Open a database without running migrations. `dataDir: null` gives an in-memory PGlite. */
export async function openDb({ url = config.db.url, ssl = config.db.ssl, dataDir = config.db.pgliteDir } = {}) {
  const db = url ? await createPostgres(url, ssl) : await createPglite(dataDir ?? undefined);
  if (db.kind === 'pglite') {
    await db.exec('SET hnsw.iterative_scan = relaxed_order').catch(() => {});
  }
  return db;
}

/**
 * Create tables if needed and pin the index to one embedding model. Switching models
 * changes vector dimensions and similarity space, so a mismatch is a hard error with
 * instructions instead of silently mixing incompatible vectors.
 */
export async function migrate(db, { dimensions, embeddingModel }) {
  await db.exec(schemaSql(dimensions));
  const rows = await db.query(`SELECT key, value FROM meta WHERE key IN ('embedding_model', 'embedding_dim')`);
  const meta = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  if (!meta.embedding_model) {
    await db.query(
      `INSERT INTO meta (key, value) VALUES ('embedding_model', $1), ('embedding_dim', $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [embeddingModel, String(dimensions)],
    );
    return;
  }
  if (meta.embedding_model !== embeddingModel || Number(meta.embedding_dim) !== dimensions) {
    throw new Error(
      `The vector index was built with "${meta.embedding_model}" (${meta.embedding_dim}d) but EMBEDDING_MODEL is ` +
      `"${embeddingModel}" (${dimensions}d). Run "npm run reindex" to re-embed every chunk with the new model.`,
    );
  }
}

let current = null;

/** App-wide database, opened and migrated on first use. */
export function getDb() {
  current ??= (async () => {
    const { getEmbedder } = await import('../retrieval/embeddings.js');
    const embedder = getEmbedder();
    const db = await openDb();
    await migrate(db, { dimensions: await embedder.dimensions(), embeddingModel: embedder.id });
    return db;
  })().catch((err) => {
    current = null;
    throw err;
  });
  return current;
}

/** Tests and scripts can inject their own database. */
export function setDb(db) {
  current = Promise.resolve(db);
}
