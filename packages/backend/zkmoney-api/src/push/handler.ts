/** Lambda adapter: runs one push round per scheduled invocation. */
import { loadSecretsIntoEnv, type SecretsEnvironment } from "@obsidion/service-runtime/secrets"
import { createPool } from "../db/pool.js"
import { createApnsClient } from "./apns.js"
import { runRound } from "./round.js"

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required (see .env.example)`)
  return value
}

/** The environment's host and key, or nothing when the tier sets no key for it. */
function environment(name: "SANDBOX" | "PRODUCTION", host: string) {
  // The .p8 PEM, base64-encoded so it fits one line of secret seeding.
  const key = process.env[`APNS_${name}_KEY`]
  return key
    ? { host, key: Buffer.from(key, "base64").toString(), keyId: required(`APNS_${name}_KEY_ID`) }
    : undefined
}

export async function handler(): Promise<void> {
  if (process.env.OBSIDION_TIER) {
    await loadSecretsIntoEnv({
      environment: process.env.OBSIDION_TIER as SecretsEnvironment,
      service: "push-sender",
      // A warm Lambda must pick up a rotated key or password.
      override: true,
    })
  }
  const everyMinutes = Number(required("PUSH_EVERY_MINUTES"))
  if (!Number.isInteger(everyMinutes) || everyMinutes <= 0) {
    throw new Error("PUSH_EVERY_MINUTES must be a positive integer")
  }
  const apns = createApnsClient({
    teamId: required("APNS_TEAM_ID"),
    topic: required("APNS_TOPIC"),
    environments: {
      sandbox: environment("SANDBOX", "https://api.sandbox.push.apple.com"),
      production: environment("PRODUCTION", "https://api.push.apple.com"),
    },
  })
  const pool = createPool()
  try {
    await runRound(pool, apns, everyMinutes)
  } finally {
    await pool.end()
  }
}
