import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const lib = fileURLToPath(new URL("../../scripts/dev-env/lib.sh", import.meta.url))

const { SANDBOX_L1_FORK_URL: _url, SANDBOX_L1_FORK_BLOCK: _block, ...ambient } = process.env

const run = (script, env = {}, ...args) => {
  const result = spawnSync("bash", ["-c", `. "$1"; shift; ${script}`, "test", lib, ...args], {
    env: { ...ambient, ...env },
    encoding: "utf8",
  })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

/** The arguments the bring-up hands anvil, one per line. */
const forkArgs = (env) => {
  const result = run(
    'fork_anvil_args || exit 1; printf "%s\\n" ${FORK_ANVIL_ARGS[@]+"${FORK_ANVIL_ARGS[@]}"}',
    env,
  )
  return { ...result, args: result.stdout.split("\n").filter(Boolean) }
}

test("no fork variable adds no anvil argument", () => {
  const result = forkArgs({})
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.args, [])
})

test("the fork URL and block reach anvil as whole arguments", () => {
  // `?` and `*` are glob characters, and a key may hold `&`.
  const url = "https://rpc.example/v2/key?a=*&b=1"
  const result = forkArgs({ SANDBOX_L1_FORK_URL: url, SANDBOX_L1_FORK_BLOCK: "26335681" })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.args, ["--fork-url", url, "--fork-block-number", "26335681"])
})

test("a fork without a block follows the RPC's head", () => {
  const result = forkArgs({ SANDBOX_L1_FORK_URL: "wss://rpc.example" })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.args, ["--fork-url", "wss://rpc.example"])
})

test("a malformed fork variable is refused without echoing the URL", () => {
  for (const env of [
    { SANDBOX_L1_FORK_BLOCK: "26335681" },
    { SANDBOX_L1_FORK_URL: "rpc.example/v2/secret-key" },
    { SANDBOX_L1_FORK_URL: "https://rpc.example/v2/secret-key", SANDBOX_L1_FORK_BLOCK: "latest" },
    { SANDBOX_L1_FORK_URL: "https://rpc.example/v2/secret-key", SANDBOX_L1_FORK_BLOCK: "-5" },
  ]) {
    const result = forkArgs(env)
    assert.equal(result.status, 1, JSON.stringify(env))
    assert.deepEqual(result.args, [])
    assert.doesNotMatch(result.stderr, /secret-key/)
  }
})

test("an RPC URL is logged as its scheme and host only", () => {
  for (const [url, origin] of [
    ["https://eth-mainnet.rpc.example/v2/secret-key", "https://eth-mainnet.rpc.example"],
    ["https://user:secret-key@rpc.example:8443/path?key=secret-key", "https://rpc.example:8443"],
    ["wss://rpc.example?key=secret-key", "wss://rpc.example"],
    ["http://127.0.0.1:8545", "http://127.0.0.1:8545"],
  ]) {
    const result = run('rpc_origin "$1"', {}, url)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, `${origin}\n`)
  }
})
