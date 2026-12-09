// One vendored oxide build at a time in a checkout. Every run writes each package's sibling build config and its dest/,
// and the harness run gives oxide-client another config than the rest, so a run beside it compiles under the wrong one.

import { spawn } from "node:child_process"
import { mkdirSync } from "node:fs"
import { dirname } from "node:path"

// Takes a kernel lock on the file, says when it holds it, and holds it until its stdin closes.
const HOLDER = `
  $| = 1;
  open(my $lock, ">>", $ARGV[0]) or die "$ARGV[0]: $!\\n";
  unless (flock($lock, LOCK_EX | LOCK_NB)) { print "busy\\n"; flock($lock, LOCK_EX) or die "$!\\n" }
  print "locked\\n";
  <STDIN>;
`

/**
 * Resolves once this process holds the lock on `path`, after every run that held it before has exited. A perl child
 * holds it and reads a pipe only this process has open, so the lock goes when this process exits, however it exits, and
 * nothing this process starts inherits it.
 */
export async function holdBuildLock(path) {
  mkdirSync(dirname(path), { recursive: true })
  const holder = spawn("perl", ["-MFcntl=:flock", "-e", HOLDER, path], {
    stdio: ["pipe", "pipe", "inherit"],
  })
  const failure = await new Promise((done) => {
    let out = ""
    let waiting = false
    holder.stdout.on("data", (chunk) => {
      out += chunk
      if (!waiting && out.includes("busy\n")) {
        waiting = true
        console.error("waiting for the vendored oxide build already running")
      }
      if (out.includes("locked\n")) done(undefined)
    })
    holder.on("error", (err) => done(err.message))
    holder.on("close", (code) => done(`perl exited with ${code}`))
  })
  if (failure !== undefined) throw new Error(`could not lock ${path}: ${failure}`)
  // The build is synchronous and ends with the script, so the holder must not keep the event loop alive.
  holder.stdout.destroy()
  holder.stdin.unref()
  holder.unref()
}
