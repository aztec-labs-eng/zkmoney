/**
 * Simple migration runner — executes SQL files from the migrations directory.
 */
import { readFileSync } from "fs"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import { pool } from "./index.js"

const __dirname = dirname(fileURLToPath(import.meta.url))

async function migrate() {
  const migrationPath = resolve(__dirname, "migrations/001_create.sql")
  const sql = readFileSync(migrationPath, "utf-8")

  try {
    await pool.query(sql)
    console.log("Migration 001_create.sql applied successfully")
  } catch (error) {
    console.error("Migration failed:", error)
    process.exit(1)
  } finally {
    await pool.end()
  }
}

migrate()
