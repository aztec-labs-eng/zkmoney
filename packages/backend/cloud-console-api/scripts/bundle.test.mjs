import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, copyFile, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer } from "node:net"
import { spawn } from "node:child_process"
import { once } from "node:events"

test("standalone API artifact serves assets and rejects report access without a session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cloud-console-bundle-"))
  const listener = createServer()
  listener.listen(0, "127.0.0.1")
  await once(listener, "listening")
  const port = listener.address().port
  await new Promise((done) => listener.close(done))
  await copyFile(new URL("../dist/app.js", import.meta.url), join(directory, "app.mjs"))
  await writeFile(join(directory, "index.html"), "<!doctype html><title>Bundle fixture</title>")
  const child = spawn(process.execPath, [join(directory, "app.mjs")], {
    cwd: directory,
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      OBSIDION_SECRETS_SOURCE: "env",
      CLOUD_CONSOLE_ORIGIN: "https://console.test",
      CLOUD_CONSOLE_GOOGLE_CLIENT_ID: "fixture-client",
      CLOUD_CONSOLE_GOOGLE_CLIENT_SECRET: "fixture-secret",
      CLOUD_CONSOLE_SESSION_KEYS: JSON.stringify([
        { id: "fixture", key: Buffer.alloc(32, 1).toString("base64url") },
      ]),
      CLOUD_CONSOLE_CURSOR_KEY: Buffer.alloc(32, 2).toString("base64url"),
      CLOUD_CONSOLE_ENVIRONMENTS: "[]",
      CLOUD_CONSOLE_TRANSACTION_TABLE: "fixture-table",
      CLOUD_CONSOLE_STATIC_DIR: directory,
      AWS_REGION: "eu-west-2",
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  let output = ""
  child.stdout.on("data", (chunk) => {
    output += chunk
  })
  child.stderr.on("data", (chunk) => {
    output += chunk
  })
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Bundle startup timed out: " + output)),
        10_000,
      )
      child.on("exit", (code) => {
        clearTimeout(timer)
        reject(new Error("Bundle exited: " + code + " " + output))
      })
      child.stdout.on("data", () => {
        if (output.includes('"event":"started"')) {
          clearTimeout(timer)
          resolve()
        }
      })
    })
    const origin = `http://127.0.0.1:${port}`
    assert.equal((await fetch(origin + "/health")).status, 200)
    const response = await fetch(
      origin + "/api/v1/environments/staging/sources/error-reports/records",
    )
    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { error: "unauthenticated" })
    assert.equal(response.headers.get("cache-control"), "no-store")
    const page = await fetch(origin + "/")
    assert.equal(page.status, 200)
    assert.match(await page.text(), /Bundle fixture/)
    assert.doesNotMatch(output, /fixture-secret|CLOUD_CONSOLE_SESSION_KEYS/)
  } finally {
    child.kill("SIGTERM")
    if (child.exitCode === null) await once(child, "exit")
    await rm(directory, { recursive: true, force: true })
  }
})
