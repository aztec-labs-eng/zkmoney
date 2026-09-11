import pg from "pg"
import { describe, expect, it } from "vitest"
import { adminUrl, migrationsSql, provisionerSql, psql } from "./provisioner.js"

const superuserOnly = [
  "log_statement",
  "log_min_duration_statement",
  "log_min_error_statement",
  "log_parameter_max_length",
  "log_min_duration_sample",
  "log_statement_sample_rate",
]

describe("reader provisioner", () => {
  it("replays the actual reader SQL and refuses role reuse for another database", () => {
    const reader = {
      database: "staging",
      environment: "staging",
      role: "cloud-console-error-report-reader-provision",
      password: "fixture-password",
    }
    const sql = provisionerSql(reader)
    expect(() => psql("postgres", "staging", sql)).not.toThrow()
    expect(() => psql("postgres", "staging", sql)).not.toThrow()
    const foreign = provisionerSql({ ...reader, database: "production", environment: "production" })
    expect(() => psql("postgres", "staging", foreign)).toThrow()
  })

  it("provisions through a NOSUPERUSER CREATEROLE administrator that owns the database", async () => {
    const root = new pg.Pool({ connectionString: adminUrl + "postgres" })
    try {
      await root.query(
        "CREATE ROLE scoped_admin CREATEROLE CREATEDB LOGIN; CREATE ROLE scoped_ingest LOGIN",
      )
      psql("scoped_admin", "postgres", "CREATE DATABASE scoped")
      psql("postgres", "scoped", "GRANT ALL ON SCHEMA public TO scoped_ingest")
      psql("scoped_ingest", "scoped", migrationsSql())
      psql(
        "scoped_ingest",
        "scoped",
        "INSERT INTO error_reports (title, message, report_environment) VALUES ('scoped', 'x', 'staging')",
      )
      const sql = provisionerSql({
        database: "scoped",
        environment: "staging",
        role: "cloud-console-error-report-reader-scoped",
        password: "scoped-reader",
      })
      expect(() => psql("scoped_admin", "scoped", sql)).toThrow(
        /cannot set reader logging defaults/,
      )
      await root.query(`GRANT SET ON PARAMETER ${superuserOnly.join(", ")} TO scoped_admin`)
      expect(() => psql("scoped_admin", "scoped", sql)).not.toThrow()
      expect(() => psql("scoped_admin", "scoped", sql)).not.toThrow()
      expect(
        (
          await root.query(
            "SELECT rolsuper, rolcreaterole, rolcreatedb, rolinherit FROM pg_roles WHERE rolname = 'cloud-console-error-report-reader-scoped'",
          )
        ).rows[0],
      ).toEqual({ rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolinherit: false })
    } finally {
      await root.end()
    }
    const reader = new pg.Client({
      connectionString:
        "postgres://cloud-console-error-report-reader-scoped:scoped-reader@localhost:5438/scoped",
    })
    await reader.connect()
    try {
      expect((await reader.query("SELECT title FROM cloud_console_error_reports")).rows).toEqual([
        { title: "scoped" },
      ])
      expect(
        (
          await reader.query(
            "SELECT has_database_privilege(current_user, current_database(), 'TEMP') AS temp",
          )
        ).rows[0].temp,
      ).toBe(false)
      await reader.query("SET default_transaction_read_only = off")
      for (const sql of [
        "CREATE TEMP TABLE injected (id int)",
        "INSERT INTO error_reports (title, message) VALUES ('x', 'x')",
        "SELECT * FROM cloud_console_policy",
        "SELECT * FROM error_reports",
      ])
        await expect(reader.query(sql)).rejects.toMatchObject({ code: "42501" })
    } finally {
      await reader.end()
    }
  })
})
