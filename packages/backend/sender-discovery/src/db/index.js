import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.js";
const { Pool } = pg;
const connectionString = process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5434/sender_discovery";
const pool = new Pool({
    connectionString,
    max: 10,
});
export const db = drizzle(pool, { schema });
export { pool };
export async function closeDatabase() {
    await pool.end();
}
//# sourceMappingURL=index.js.map