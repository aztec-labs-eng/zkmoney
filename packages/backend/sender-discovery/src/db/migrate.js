/**
 * Simple migration runner — executes SQL files from the migrations directory in order.
 * Idempotent: skips migrations that have already been applied.
 */
import { readFileSync, readdirSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { pool } from "./index.js";
const __dirname = dirname(fileURLToPath(import.meta.url));
async function migrate() {
    const migrationsDir = resolve(__dirname, "migrations");
    const files = readdirSync(migrationsDir)
        .filter((f) => f.endsWith(".sql"))
        .sort();
    try {
        for (const file of files) {
            const sql = readFileSync(resolve(migrationsDir, file), "utf-8");
            try {
                await pool.query(sql);
                console.log(`Migration ${file} applied successfully`);
            }
            catch (err) {
                if (err.message?.includes("already exists") || err.message?.includes("does not exist")) {
                    console.log(`Migration ${file} already applied, skipping`);
                }
                else {
                    throw err;
                }
            }
        }
        console.log("All migrations complete");
    }
    catch (error) {
        console.error("Migration failed:", error);
        process.exit(1);
    }
    finally {
        await pool.end();
    }
}
migrate();
//# sourceMappingURL=migrate.js.map