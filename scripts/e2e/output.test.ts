import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { captureLiveOutput, failureAnnotation } from "./output.js"

test("concurrent suites retain full logs and label split UTF-8 and trailing output", async () => {
  const dir = mkdtempSync(join(tmpdir(), "e2e-output-"))
  const lines: string[] = []
  try {
    await Promise.all(
      ["first", "second"].map(async (label) => {
        const fd = openSync(join(dir, label), "w")
        const child = spawn(
          process.execPath,
          [
            "-e",
            `
        const fs = require('node:fs');
        const text = Buffer.from('✓ passed\\nlast line');
        fs.writeSync(1, text.subarray(0, 1));
        setTimeout(() => {
          fs.writeSync(1, text.subarray(1));
          fs.writeSync(2, 'failure detail\\n');
          process.exitCode = 7;
        }, 10);
      `,
          ],
          { stdio: ["ignore", "pipe", "pipe"] },
        )
        captureLiveOutput(child.stdout!, fd, (line) => lines.push(line), `[${label}] `)
        captureLiveOutput(child.stderr!, fd, (line) => lines.push(line), `[${label}] `)
        const status = await new Promise((resolve, reject) => {
          child.once("close", resolve)
          child.once("error", reject)
        })
        closeSync(fd)
        assert.equal(status, 7)
        const log = readFileSync(join(dir, label), "utf8")
        assert.ok(log.includes("✓ passed\nlast line"))
        assert.ok(log.includes("failure detail\n"))
        for (const text of ["✓ passed", "last line", "failure detail"])
          assert.ok(lines.includes(`[${label}] ${text}`))
      }),
    )
    assert.equal(lines.length, 6)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("failure details cannot inject a second GitHub workflow command", () => {
  const annotation = failureAnnotation("suite, one", "100% failed\n::notice::unexpected", "a:b.ts")
  assert.ok(!annotation.includes("\n"))
  assert.ok(annotation.includes("100%25 failed%0A::notice::unexpected"))
  assert.ok(annotation.startsWith("::error file=a%3Ab.ts,title=suite%2C one::"))
})
