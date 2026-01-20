import { drizzle } from "drizzle-orm/node-postgres"
import pg from "pg"
import * as schema from "./schema.js"

const { Pool } = pg

// Database connection configuration
const connectionString = process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5433/email_registry"

// Create a PostgreSQL connection pool
const pool = new Pool({
  connectionString,
  max: 10, // Maximum number of connections in the pool
})

// Create Drizzle ORM instance with schema
export const db = drizzle(pool, { schema })

// Export pool for direct access if needed (e.g., for health checks)
export { pool }

// Helper to close connections gracefully
export async function closeDatabase() {
  await pool.end()
}

