import pg from "pg"

const pool = new pg.Pool({
  connectionString:
    process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5433/email_registry",
})

async function main() {
  const client = await pool.connect()
  await client.query(`
    CREATE TABLE IF NOT EXISTS jwk_ids (
      id SERIAL PRIMARY KEY,
      network_id VARCHAR(255) NOT NULL,
      jwk_id VARCHAR(66) NOT NULL,
      last_updated TIMESTAMP DEFAULT NOW() NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS jwk_network_id_idx ON jwk_ids(network_id, jwk_id);
  `)
  console.log("Tables created successfully")
  client.release()
  await pool.end()
}

main().catch(console.error)
