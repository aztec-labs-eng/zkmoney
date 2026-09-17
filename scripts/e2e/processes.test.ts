import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { test } from "node:test"
import { stopGroup, waitForExit } from "./processes.js"

async function stubbornProcess() {
  const child = spawn(
    process.execPath,
    [
      "-e",
      `
    process.on('SIGTERM', () => {});
    setInterval(() => {}, 1000);
    console.log('ready');
  `,
    ],
    { detached: true, stdio: ["ignore", "pipe", "ignore"] },
  )
  const done = new Promise<number>((resolve, reject) => {
    child.once("exit", (code) => resolve(code ?? 1))
    child.once("error", reject)
  })
  await once(child.stdout!, "data")
  return { child, done }
}

test("cancellation reaps a process that ignores TERM within the shutdown budget", async () => {
  const managed = await stubbornProcess()
  const abort = new AbortController()
  try {
    const result = waitForExit(managed, 60_000, abort.signal, 50)
    abort.abort(new Error("cancelled"))
    await assert.rejects(result, /cancelled/)
    await managed.done
    assert.equal(managed.child.signalCode, "SIGKILL")
    stopGroup(managed.child)
    stopGroup(managed.child, "SIGKILL")
  } finally {
    stopGroup(managed.child, "SIGKILL")
  }
})

test("a hung consumer has a bounded timeout even without cancellation", async () => {
  const managed = await stubbornProcess()
  try {
    await assert.rejects(waitForExit(managed, 50, new AbortController().signal, 50), /timeout/)
    await managed.done
    assert.equal(managed.child.signalCode, "SIGKILL")
  } finally {
    stopGroup(managed.child, "SIGKILL")
  }
})

test("a failed consumer reports its exit status", async () => {
  const child = spawn(process.execPath, ["-e", "process.exit(7)"], { detached: true })
  const done = new Promise<number>((resolve) => child.once("exit", (code) => resolve(code!)))
  await assert.rejects(waitForExit({ child, done }, 5000, new AbortController().signal), /exited 7/)
})
