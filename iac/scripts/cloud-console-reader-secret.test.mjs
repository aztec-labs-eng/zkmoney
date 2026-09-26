// cloud-console-reader-secret.sh under node's test runner, with stub aws and provisioner commands
// that keep SSM and the reader password in a temporary directory. Run from the repo root:
//   node --test 'iac/scripts/*.test.mjs'
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const SCRIPT = fileURLToPath(new URL("./cloud-console-reader-secret.sh", import.meta.url))
const ACCOUNT = "482881544723"
const REGION = "eu-west-2"
const HOST = "zkmoney-staging.c1abc2def3gh.eu-west-2.rds.amazonaws.com"
const DATABASE = "zkmoney_api"
const ROLE = "cloud-console-error-report-reader-staging"
const READER = "/cloud-console/staging/reader"
const LOCK = `/cloud-console-reader-rotation-lock/${ROLE}`
const INSTANCE_ARN = `arn:aws:rds:${REGION}:${ACCOUNT}:db:zkmoney-staging`
const CA = "-----BEGIN CERTIFICATE-----\nMIIBstub\n-----END CERTIFICATE-----\n"

// Rules shared by the stubs. A rule matches an operation, optionally for one run and one call
// number, and can signal or wait on marker files around the operation, or fail before or after it.
const STUB = String.raw`import json, os, sys, time

STATE = os.environ["STUB_STATE"]
RUN = os.environ["STUB_RUN"]

def path(*parts):
    return os.path.join(STATE, *parts)

def log(entry):
    entry["run"] = RUN
    with open(path("calls.jsonl"), "a") as f:
        f.write(json.dumps(entry) + "\n")

def wait(name, timeout):
    deadline = time.time() + timeout
    while not os.path.exists(path("markers", name)):
        if time.time() > deadline:
            sys.stderr.write("stub timed out waiting for " + name + "\n")
            sys.exit(97)
        time.sleep(0.02)

def rule_for(op):
    counter = path("counters", RUN + "-" + op)
    n = int(open(counter).read()) + 1 if os.path.exists(counter) else 1
    open(counter, "w").write(str(n))
    for rule in json.load(open(path("rules.json"))):
        if rule["op"] == op and rule.get("run", RUN) == RUN and rule.get("nth", n) == n:
            return rule
    return {}

def before(rule):
    if "signalBefore" in rule:
        open(path("markers", rule["signalBefore"]), "w").close()
    if "waitFor" in rule:
        wait(rule["waitFor"], rule.get("timeout", 20))

def after(rule):
    if "signal" in rule:
        open(path("markers", rule["signal"]), "w").close()
    if "waitAfter" in rule:
        wait(rule["waitAfter"], rule.get("timeout", 20))
`

const AWS = String.raw`#!/usr/bin/env python3
import json, os, stat, sys, time, urllib.parse, uuid
from stub import path, log, rule_for, before, after

args = sys.argv[1:]
command = args[1]
OPERATIONS = {"get-caller-identity": "GetCallerIdentity", "describe-db-instances": "DescribeDBInstances",
              "describe-key": "DescribeKey", "get-parameter": "GetParameter", "put-parameter": "PutParameter",
              "delete-parameter": "DeleteParameter"}

def option(name):
    return args[args.index(name) + 1] if name in args else None

def error(code):
    if code == "timeout":
        sys.stderr.write('\nRead timeout on endpoint URL: "https://ssm.eu-west-2.amazonaws.com/"\n')
        sys.exit(255)
    sys.stderr.write("\nAn error occurred (%s) when calling the %s operation: stub\n" % (code, OPERATIONS[command]))
    sys.exit(254)

def read(file):
    return json.load(open(path(file)))

entry = {"argv": args, "maxAttempts": os.environ.get("AWS_MAX_ATTEMPTS")}
name = option("--name")
request = None
if command == "put-parameter":
    source = option("--cli-input-json")[len("file://"):]
    request = json.load(open(source))
    name = request["Name"]
    entry.update(fileMode=oct(stat.S_IMODE(os.stat(source).st_mode)),
                 dirMode=oct(stat.S_IMODE(os.stat(os.path.dirname(source)).st_mode)),
                 overwrite=request["Overwrite"], type=request["Type"], keyId=request.get("KeyId"))
if name is None:
    op = args[0]
else:
    op = command.split("-")[0] + ("-lock" if name.startswith("/cloud-console-reader-rotation-lock") else "-reader")
    entry["name"] = name
if op == "put-lock":
    entry["value"] = request["Value"]
entry["op"] = op
log(entry)
param = path("params", urllib.parse.quote(name, safe="")) if name else None

def write(directory, value, version):
    for file, content in (("value", value), ("version", str(version))):
        staged = os.path.join(directory, file + "." + uuid.uuid4().hex)
        open(staged, "w").write(content)
        os.replace(staged, os.path.join(directory, file))

def apply():
    if op == "sts":
        return read("caller.json")
    if op == "rds":
        return {"DBInstances": read("instances.json")}
    if op == "kms":
        return {"KeyMetadata": read("key.json")}
    if command == "get-parameter":
        if not os.path.isdir(param):
            error("ParameterNotFound")
        return {"Parameter": {"Name": name, "Value": open(os.path.join(param, "value")).read(),
                              "Version": int(open(os.path.join(param, "version")).read())}}
    if command == "put-parameter":
        if request["Overwrite"] and os.path.isdir(param):
            version = int(open(os.path.join(param, "version")).read()) + 1
            write(param, request["Value"], version)
            return {"Version": version, "Tier": "Standard"}
        staged = path("tmp", uuid.uuid4().hex)
        os.mkdir(staged)
        write(staged, request["Value"], 1)
        try:
            os.rename(staged, param)
        except OSError:
            error("ParameterAlreadyExists")
        return {"Version": 1, "Tier": "Standard"}
    if command == "delete-parameter":
        try:
            os.rename(param, path("deleted", uuid.uuid4().hex))
        except FileNotFoundError:
            error("ParameterNotFound")
        return None

rule = rule_for(op)
before(rule)
if "fail" in rule:
    error(rule["fail"])
response = apply()
after(rule)
if "failAfterApply" in rule:
    error(rule["failAfterApply"])
if response is not None:
    query = option("--query")
    if query:
        for part in query.split("."):
            response = response[part]
    print(response if option("--output") == "text" else json.dumps(response))
`

const PROVISIONER = String.raw`#!/usr/bin/env python3
import os, sys, uuid
from stub import path, log, rule_for, before, after

log({"op": "provisioner", "argv": sys.argv[1:], "hasPassword": "CLOUD_CONSOLE_READER_PASSWORD" in os.environ})
rule = rule_for("provisioner")
before(rule)
if "exit" in rule:
    sys.exit(rule["exit"])
password = os.environ["CLOUD_CONSOLE_READER_PASSWORD"]
with open(path("db-history"), "a") as f:
    f.write(password + "\n")
staged = path("tmp", uuid.uuid4().hex)
open(staged, "w").write(password)
os.replace(staged, path("db-password"))
after(rule)
sys.exit(rule.get("exitAfterWrite", 0))
`

function setup(t, { rules = [], seed = false, instances, key } = {}) {
  const root = mkdtempSync(join(tmpdir(), "reader-secret-test-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bin = join(root, "bin")
  const state = join(root, "state")
  const work = join(root, "tmp")
  for (const dir of [
    bin,
    work,
    ...["params", "markers", "counters", "deleted", "tmp"].map((d) => join(state, d)),
  ]) {
    mkdirSync(dir, { recursive: true })
  }
  const executables = {
    "aws": AWS,
    "provisioner.py": PROVISIONER,
    "provisioner.sh": 'exec python3 "$(dirname "$0")/provisioner.py"\n',
    "psql": '#!/bin/sh\necho "psql must not run" >&2\nexit 99\n',
  }
  writeFileSync(join(bin, "stub.py"), STUB)
  for (const [name, source] of Object.entries(executables)) {
    writeFileSync(join(bin, name), source)
    chmodSync(join(bin, name), 0o755)
  }
  const json = (file, value) => writeFileSync(join(state, file), JSON.stringify(value))
  json("rules.json", rules)
  json("caller.json", {
    Account: ACCOUNT,
    Arn: `arn:aws:sts::${ACCOUNT}:assumed-role/Admin/operator`,
    UserId: "AROASTUB:operator",
  })
  json(
    "instances.json",
    instances ?? [
      { DBInstanceArn: INSTANCE_ARN, Endpoint: { Address: HOST, Port: 5432 } },
      {
        DBInstanceArn: `arn:aws:rds:${REGION}:${ACCOUNT}:db:other`,
        Endpoint: { Address: `other.c1abc2def3gh.${REGION}.rds.amazonaws.com`, Port: 5432 },
      },
    ],
  )
  json("key.json", {
    KeyId: "1234abcd-12ab-34cd-56ef-1234567890ab",
    Arn: `arn:aws:kms:${REGION}:${ACCOUNT}:key/1234abcd-12ab-34cd-56ef-1234567890ab`,
    KeyState: "Enabled",
    ...key,
  })
  writeFileSync(join(root, "ca.pem"), CA)

  const paramDir = (name) => join(state, "params", encodeURIComponent(name))
  const setParam = (name, value) => {
    mkdirSync(paramDir(name), { recursive: true })
    writeFileSync(join(paramDir(name), "value"), value)
    writeFileSync(join(paramDir(name), "version"), "1")
  }
  if (seed) {
    const connectionString = `postgresql://${ROLE}:seed@${HOST}:5432/${DATABASE}`
    setParam(READER, JSON.stringify({ connectionString, ca: CA }))
    writeFileSync(join(state, "db-password"), "seed")
  }

  const ctx = {
    root,
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      TMPDIR: work,
      STUB_STATE: state,
      TIER: "staging",
      AWS_REGION: REGION,
      READER_PARAMETER: READER,
      READER_KMS_KEY_ID: "alias/obsidion-staging-cloud-console-reader",
      VERIFIED_REPORT_ENVIRONMENT: "staging",
      PGHOST: HOST,
      PGDATABASE: DATABASE,
      PGUSER: "administrator",
      PGSSLROOTCERT: join(root, "ca.pem"),
      CLOUD_CONSOLE_READER_ROLE: ROLE,
      CLOUD_CONSOLE_READER_PROVISIONER: join(bin, "provisioner.sh"),
    },
    outputs: [],
    run(args = [], { run = "A", env = {} } = {}) {
      const child = spawn("bash", [SCRIPT, ...args], {
        env: { ...ctx.env, STUB_RUN: run, ...env },
        stdio: ["ignore", "pipe", "pipe"],
      })
      const result = { stdout: "", stderr: "" }
      ctx.outputs.push(result)
      child.stdout.on("data", (data) => (result.stdout += data))
      child.stderr.on("data", (data) => (result.stderr += data))
      // A killed script leaves its stub children holding the pipes; `exited` does not wait for them.
      const exited = new Promise((resolve) =>
        child.on("exit", (code, signal) => resolve({ code, signal })),
      )
      const closed = new Promise((resolve) =>
        child.on("close", (code) => resolve(Object.assign(result, { code }))),
      )
      return { child, exited, closed }
    },
    param(name) {
      if (!existsSync(paramDir(name))) return null
      const read = (file) => readFileSync(join(paramDir(name), file), "utf8")
      return { value: read("value"), version: Number(read("version")) }
    },
    lock: () => (ctx.param(LOCK) ? JSON.parse(ctx.param(LOCK).value) : null),
    setLock: (value) => {
      rmSync(paramDir(LOCK), { recursive: true, force: true })
      setParam(LOCK, JSON.stringify(value))
    },
    // The delete step of the stale-lock recovery.
    dropLock: () => rmSync(paramDir(LOCK), { recursive: true }),
    dbPassword: () => readFileSync(join(state, "db-password"), "utf8"),
    storedPassword: () =>
      decodeURIComponent(new URL(JSON.parse(ctx.param(READER).value).connectionString).password),
    calls: (filter = {}) =>
      readFileSync(join(state, "calls.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((call) => Object.entries(filter).every(([k, v]) => call[k] === v)),
    signal: (name) => writeFileSync(join(state, "markers", name), ""),
    async waitFor(name) {
      for (let i = 0; i < 1000 && !existsSync(join(state, "markers", name)); i++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      assert.ok(existsSync(join(state, "markers", name)), `marker ${name}`)
    },
    assertConsistent() {
      assert.equal(ctx.storedPassword(), ctx.dbPassword())
    },
    // No generated password reaches an argument, the lock or the script's output, and every run that
    // exited on its own removed its work directory.
    assertNoLeak() {
      const history = join(state, "db-history")
      const passwords = existsSync(history) ? readFileSync(history, "utf8").trim().split("\n") : []
      const visible = [
        readFileSync(join(state, "calls.jsonl"), "utf8"),
        ...ctx.outputs.flatMap((o) => [o.stdout, o.stderr]),
      ]
      for (const password of passwords) {
        assert.equal(password.length, 64)
        for (const text of visible) assert.ok(!text.includes(password), "password is visible")
      }
    },
    assertWorkRemoved() {
      assert.deepEqual(readdirSync(work), [])
    },
  }
  return ctx
}

test("first provisioning writes a matching credential and releases the lock", async (t) => {
  const ctx = setup(t)
  const result = await ctx.run().closed
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), {
    tier: "staging",
    parameter: READER,
    version: "1",
    readerRole: ROLE,
    host: HOST,
    database: DATABASE,
    rotated: false,
  })
  ctx.assertConsistent()
  assert.equal(ctx.lock(), null)

  const [acquire] = ctx.calls({ op: "put-lock" })
  assert.equal(acquire.overwrite, false)
  assert.equal(acquire.type, "String")
  const lock = JSON.parse(acquire.value)
  assert.match(lock.token, /^[0-9a-f]{32}$/)
  assert.equal(lock.readerRole, ROLE)
  assert.equal(lock.parameter, READER)
  assert.equal(lock.dbInstance, INSTANCE_ARN)
  assert.equal(lock.operator, `arn:aws:sts::${ACCOUNT}:assumed-role/Admin/operator`)

  const [write] = ctx.calls({ op: "put-reader" })
  const source = write.argv[write.argv.indexOf("--cli-input-json") + 1].slice("file://".length)
  assert.equal(lock.workDir, dirname(source))
  assert.match(basename(lock.workDir), /^cloud-console-reader-secret\.[A-Za-z0-9]{6}$/)
  assert.equal(write.overwrite, false)
  assert.equal(write.type, "SecureString")
  assert.equal(write.keyId, "alias/obsidion-staging-cloud-console-reader")
  assert.equal(write.fileMode, "0o600")
  assert.equal(write.dirMode, "0o700")
  const deletes = ctx.calls({ op: "delete-lock" })
  assert.equal(deletes.length, 1)
  assert.equal(deletes[0].maxAttempts, "1")
  assert.equal(ctx.calls({ op: "provisioner" })[0].hasPassword, true)
  assert.deepEqual(ctx.calls({ op: "provisioner" })[0].argv, [])
  ctx.assertNoLeak()
  ctx.assertWorkRemoved()
})

test("consecutive rotations each leave the credential consistent", async (t) => {
  const ctx = setup(t, { seed: true })
  for (const version of ["2", "3"]) {
    const result = await ctx.run(["--rotate"]).closed
    assert.equal(result.code, 0, result.stderr)
    assert.equal(JSON.parse(result.stdout).version, version)
    ctx.assertConsistent()
    assert.equal(ctx.lock(), null)
  }
  ctx.assertNoLeak()
})

test("a second rotation cannot reach the database while the first holds the lock", async (t) => {
  // The order that desynchronizes an unserialized pair: DB=A, DB=B, SSM=B, SSM=A.
  const ctx = setup(t, {
    seed: true,
    rules: [
      { op: "provisioner", run: "A", signal: "a-db" },
      { op: "put-reader", run: "A", waitFor: "b-done" },
    ],
  })
  const a = ctx.run(["--rotate"], { run: "A" })
  await ctx.waitFor("a-db")
  const b = await ctx.run(["--rotate"], { run: "B" }).closed
  ctx.signal("b-done")
  const resultA = await a.closed

  assert.equal(b.code, 1)
  assert.match(b.stderr, /The rotation lock \/cloud-console-reader-rotation-lock\/\S+ is held/)
  assert.deepEqual(ctx.calls({ run: "B", op: "provisioner" }), [])
  assert.deepEqual(ctx.calls({ run: "B", op: "put-reader" }), [])
  assert.equal(resultA.code, 0, resultA.stderr)
  ctx.assertConsistent()
  assert.equal(ctx.lock(), null)
  ctx.assertNoLeak()
})

test("the lock has no expiry: a slow SSM write still excludes another run", async (t) => {
  const ctx = setup(t, {
    seed: true,
    rules: [{ op: "put-reader", run: "A", signalBefore: "a-put", waitFor: "go" }],
  })
  const a = ctx.run(["--rotate"], { run: "A" })
  await ctx.waitFor("a-put")
  const b = await ctx.run(["--rotate"], { run: "B" }).closed
  ctx.signal("go")
  assert.equal(b.code, 1)
  assert.match(b.stderr, /is held/)
  assert.equal((await a.closed).code, 0)
  ctx.assertConsistent()
  ctx.assertNoLeak()
})

for (const [phase, op] of [
  ["the password change", "provisioner"],
  ["the SSM write", "put-reader"],
]) {
  test(`a run killed during ${phase} keeps the lock until the stale-lock recovery`, async (t) => {
    const ctx = setup(t, {
      seed: true,
      rules: [{ op, run: "A", signalBefore: "a-started", waitFor: "go", signal: "a-applied" }],
    })
    const a = ctx.run(["--rotate"], { run: "A" })
    await ctx.waitFor("a-started")
    const token = ctx.lock().token
    a.child.kill("SIGKILL")
    await a.exited
    // The orphaned request still applies after the script died.
    ctx.signal("go")
    await ctx.waitFor("a-applied")

    const refused = await ctx.run(["--rotate"], { run: "B" }).closed
    assert.equal(refused.code, 1)
    assert.match(refused.stderr, new RegExp(`is held: .*"token":"${token}"`))
    assert.deepEqual(ctx.calls({ run: "B", op: "provisioner" }), [])

    // The killed run's directory, named in the lock, still holds its credential.
    const { workDir } = ctx.lock()
    assert.ok(existsSync(join(workDir, "put-parameter.json")))
    rmSync(workDir, { recursive: true })
    ctx.dropLock()
    const recovered = await ctx.run(["--rotate"], { run: "C" }).closed
    assert.equal(recovered.code, 0, recovered.stderr)
    ctx.assertConsistent()
    assert.equal(ctx.lock(), null)
    ctx.assertNoLeak()
  })
}

for (const [outcome, rule] of [
  ["applies but reports an error", { failAfterApply: "timeout" }],
  ["is refused", { fail: "AccessDeniedException" }],
]) {
  test(`an SSM write that ${outcome} keeps the lock`, async (t) => {
    const ctx = setup(t, { seed: true, rules: [{ op: "put-reader", ...rule }] })
    const result = await ctx.run(["--rotate"]).closed
    assert.equal(result.code, 1)
    assert.match(result.stderr, /the SSM write failed or its result is unknown/)
    const token = ctx.lock().token
    assert.match(result.stderr, new RegExp(`stays held \\(token ${token}\\)`))
    assert.deepEqual(ctx.calls({ op: "delete-lock" }), [])
    const refused = await ctx.run(["--rotate"], { run: "B" }).closed
    assert.equal(refused.code, 1)
    assert.match(refused.stderr, /is held/)
    ctx.assertNoLeak()
    ctx.assertWorkRemoved()
  })
}

test("a lock create that applies but reports an error is recognized by its token", async (t) => {
  const ctx = setup(t, { seed: true, rules: [{ op: "put-lock", failAfterApply: "timeout" }] })
  const result = await ctx.run(["--rotate"]).closed
  assert.equal(result.code, 0, result.stderr)
  ctx.assertConsistent()
  assert.equal(ctx.lock(), null)
})

test("a refused lock create changes nothing", async (t) => {
  const ctx = setup(t, { seed: true, rules: [{ op: "put-lock", fail: "AccessDeniedException" }] })
  const result = await ctx.run(["--rotate"]).closed
  assert.equal(result.code, 1)
  assert.match(result.stderr, /Could not create \S+; nothing changed/)
  assert.deepEqual(ctx.calls({ op: "provisioner" }), [])
  assert.equal(ctx.lock(), null)
  assert.equal(ctx.dbPassword(), "seed")
})

for (const [status, rule, released, message] of [
  [3, { exit: 3 }, true, /refused the change before connecting; the database is unchanged/],
  [4, { exit: 4 }, false, /exited with status 4; the reader password may have changed/],
  [4, { exitAfterWrite: 4 }, false, /exited with status 4; the reader password may have changed/],
  [1, { exit: 1 }, false, /exited with status 1; the reader password may have changed/],
]) {
  const when = "exit" in rule ? "before" : "after"
  test(`provisioner exit ${status} ${when} the password change ${
    released ? "releases" : "keeps"
  } the lock`, async (t) => {
    const ctx = setup(t, { seed: true, rules: [{ op: "provisioner", ...rule }] })
    const result = await ctx.run(["--rotate"]).closed
    assert.equal(result.code, 1)
    assert.match(result.stderr, message)
    assert.deepEqual(ctx.calls({ op: "put-reader" }), [])
    assert.equal(ctx.param(READER).version, 1)
    if (released) {
      assert.equal(ctx.lock(), null)
    } else {
      assert.match(result.stderr, /stays held/)
      assert.notEqual(ctx.lock(), null)
    }
    ctx.assertNoLeak()
    ctx.assertWorkRemoved()
  })
}

for (const [name, options, args, message] of [
  [
    "an existing parameter without --rotate",
    { seed: true },
    [],
    /already exists \(version 1\); use --rotate/,
  ],
  ["--rotate for a missing parameter", {}, ["--rotate"], /does not exist; run without --rotate/],
  [
    "a disabled reader key",
    { seed: true, key: { KeyState: "Disabled" } },
    ["--rotate"],
    /is Disabled, not Enabled/,
  ],
  [
    "a reader key in another account",
    { seed: true, key: { Arn: `arn:aws:kms:${REGION}:478111025638:key/1234` } },
    ["--rotate"],
    /is not in account 482881544723/,
  ],
  ["a value over 8192 bytes", { seed: true, oversize: true }, ["--rotate"], /SSM allows 8192/],
]) {
  test(`a check under the lock releases it and changes nothing: ${name}`, async (t) => {
    const ctx = setup(t, options)
    const env = {}
    if (options.oversize) {
      writeFileSync(join(ctx.root, "big.pem"), CA.repeat(200))
      env.READER_CA_FILE = join(ctx.root, "big.pem")
    }
    const result = await ctx.run(args, { env }).closed
    assert.equal(result.code, 1)
    assert.match(result.stderr, message)
    assert.equal(ctx.calls({ op: "put-lock" }).length, 1)
    assert.deepEqual(ctx.calls({ op: "provisioner" }), [])
    assert.deepEqual(ctx.calls({ op: "put-reader" }), [])
    assert.equal(ctx.lock(), null)
    ctx.assertWorkRemoved()
  })
}

const instance = (arn, port = 5432, address = HOST) => ({
  DBInstanceArn: arn,
  Endpoint: { Address: address, Port: port },
})
for (const [name, instances, env, message] of [
  [
    "no instance has the PGHOST endpoint",
    [instance(INSTANCE_ARN, 5432, "other.example")],
    {},
    /is not the endpoint of exactly one RDS instance/,
  ],
  [
    "two instances have the PGHOST endpoint",
    [instance(INSTANCE_ARN), instance(INSTANCE_ARN)],
    {},
    /exactly one RDS instance/,
  ],
  [
    "the port differs",
    [instance(INSTANCE_ARN, 6543)],
    {},
    /READER_DATABASE_PORT 5432 is not the port/,
  ],
  [
    "the instance is in another account",
    [instance(`arn:aws:rds:${REGION}:478111025638:db:zkmoney`)],
    {},
    /is not in account/,
  ],
  [
    "the instance is in another region",
    [instance(INSTANCE_ARN)],
    { AWS_REGION: "eu-west-1" },
    /is not in account 482881544723, region eu-west-1/,
  ],
]) {
  test(`the database identity is checked before the lock: ${name}`, async (t) => {
    const ctx = setup(t, { seed: true, instances })
    const result = await ctx.run(["--rotate"], { env }).closed
    assert.equal(result.code, 1)
    assert.match(result.stderr, message)
    assert.deepEqual(ctx.calls({ op: "put-lock" }), [])
    assert.equal(ctx.lock(), null)
  })
}

for (const parameter of ["/cloud-console-reader-rotation-lock", LOCK]) {
  test(`READER_PARAMETER cannot name the rotation lock: ${parameter}`, async (t) => {
    const ctx = setup(t)
    const result = await ctx.run([], { env: { READER_PARAMETER: parameter } }).closed
    assert.equal(result.code, 1)
    assert.match(result.stderr, /must be outside \/cloud-console-reader-rotation-lock/)
    assert.equal(existsSync(join(ctx.env.STUB_STATE, "calls.jsonl")), false)
  })
}

test("a lock replaced during the run stops the SSM write and stays", async (t) => {
  const ctx = setup(t, {
    seed: true,
    rules: [{ op: "provisioner", signal: "a-db", waitAfter: "replaced" }],
  })
  const a = ctx.run(["--rotate"])
  await ctx.waitFor("a-db")
  ctx.setLock({ token: "f".repeat(32) })
  ctx.signal("replaced")
  const result = await a.closed
  assert.equal(result.code, 1)
  assert.match(result.stderr, /was removed or replaced during this run/)
  assert.deepEqual(ctx.calls({ op: "put-reader" }), [])
  assert.deepEqual(ctx.calls({ op: "delete-lock" }), [])
  assert.equal(ctx.lock().token, "f".repeat(32))
})

test("release does not delete a lock that another run holds", async (t) => {
  const ctx = setup(t, {
    seed: true,
    rules: [{ op: "put-reader", signal: "a-put", waitAfter: "replaced" }],
  })
  const a = ctx.run(["--rotate"])
  await ctx.waitFor("a-put")
  ctx.setLock({ token: "f".repeat(32) })
  ctx.signal("replaced")
  const result = await a.closed
  assert.equal(result.code, 1)
  assert.match(result.stderr, /Wrote \S+ version 2, but could not release/)
  assert.deepEqual(ctx.calls({ op: "delete-lock" }), [])
  assert.equal(ctx.lock().token, "f".repeat(32))
  ctx.assertConsistent()
})

for (const [outcome, rule, remains] of [
  ["is refused", { fail: "ThrottlingException" }, true],
  ["applies but reports an error", { failAfterApply: "timeout" }, false],
]) {
  test(`a lock delete that ${outcome} is not retried`, async (t) => {
    const ctx = setup(t, { seed: true, rules: [{ op: "delete-lock", ...rule }] })
    const result = await ctx.run(["--rotate"]).closed
    assert.equal(result.code, 1)
    assert.match(
      result.stderr,
      /Wrote \S+ version 2, but could not release \S+ \(token [0-9a-f]{32}\); it may still be held/,
    )
    const deletes = ctx.calls({ op: "delete-lock" })
    assert.equal(deletes.length, 1)
    assert.equal(deletes[0].maxAttempts, "1")
    assert.equal(ctx.lock() !== null, remains)
    ctx.assertConsistent()
  })
}

for (const [phase, op, released] of [
  ["the checks", "kms", true],
  ["the password change", "provisioner", false],
  ["the SSM write", "put-reader", false],
]) {
  test(`SIGTERM during ${phase} ${released ? "releases" : "keeps"} the lock`, async (t) => {
    const ctx = setup(t, { seed: true, rules: [{ op, signalBefore: "started", waitFor: "go" }] })
    const a = ctx.run(["--rotate"])
    await ctx.waitFor("started")
    a.child.kill("SIGTERM")
    ctx.signal("go")
    const result = await a.closed
    assert.equal(result.code, 143)
    assert.equal(ctx.lock() === null, released)
    if (!released) assert.match(result.stderr, /stays held/)
    if (op === "kms") assert.deepEqual(ctx.calls({ op: "provisioner" }), [])
    ctx.assertNoLeak()
    ctx.assertWorkRemoved()
  })
}

test("SIGTERM during the lock create releases this run's lock", async (t) => {
  const ctx = setup(t, {
    seed: true,
    rules: [{ op: "put-lock", signalBefore: "started", waitFor: "go" }],
  })
  const a = ctx.run(["--rotate"])
  await ctx.waitFor("started")
  a.child.kill("SIGTERM")
  ctx.signal("go")
  const result = await a.closed
  assert.equal(result.code, 143)
  assert.equal(ctx.lock(), null)
  assert.equal(ctx.calls({ op: "delete-lock" }).length, 1)
  assert.deepEqual(ctx.calls({ op: "provisioner" }), [])
  ctx.assertWorkRemoved()
})

for (const [outcome, readRule, remains] of [
  ["a later read finds it", { nth: 1 }, false],
  ["no read succeeds", {}, true],
]) {
  test(`a lock create whose result cannot be read, then ${outcome}`, async (t) => {
    const ctx = setup(t, {
      seed: true,
      rules: [
        { op: "put-lock", failAfterApply: "timeout" },
        { op: "get-lock", fail: "ThrottlingException", ...readRule },
      ],
    })
    const result = await ctx.run(["--rotate"]).closed
    assert.equal(result.code, 1)
    assert.match(result.stderr, /Could not create or read \S+; nothing changed/)
    assert.deepEqual(ctx.calls({ op: "provisioner" }), [])
    assert.equal(ctx.lock() !== null, remains)
    if (remains) assert.match(result.stderr, /it may still be held\. This run changed nothing/)
    else assert.doesNotMatch(result.stderr, /may still be held/)
    ctx.assertWorkRemoved()
  })
}

test("a failed release after a failed check reports the lock", async (t) => {
  const ctx = setup(t, { seed: true, rules: [{ op: "delete-lock", fail: "ThrottlingException" }] })
  const result = await ctx.run([]).closed
  assert.equal(result.code, 1)
  assert.match(result.stderr, /already exists/)
  assert.match(result.stderr, /it may still be held\. This run changed nothing/)
  assert.equal(ctx.calls({ op: "delete-lock" }).length, 1)
  assert.notEqual(ctx.lock(), null)
  ctx.assertWorkRemoved()
})

test("a signal while the exit releases the lock does not interrupt the release", async (t) => {
  const ctx = setup(t, {
    seed: true,
    rules: [{ op: "delete-lock", signalBefore: "started", waitFor: "go" }],
  })
  const a = ctx.run([])
  await ctx.waitFor("started")
  a.child.kill("SIGTERM")
  ctx.signal("go")
  const result = await a.closed
  assert.equal(result.code, 1)
  assert.match(result.stderr, /already exists/)
  assert.equal(ctx.lock(), null)
  ctx.assertWorkRemoved()
})

test("a signal during the final release reports a matching credential", async (t) => {
  const ctx = setup(t, {
    seed: true,
    rules: [{ op: "delete-lock", signalBefore: "started", waitFor: "go" }],
  })
  const a = ctx.run(["--rotate"])
  await ctx.waitFor("started")
  a.child.kill("SIGTERM")
  ctx.signal("go")
  const result = await a.closed
  assert.equal(result.code, 143)
  assert.match(
    result.stderr,
    /matches the database password, but \S+ \(token [0-9a-f]{32}\) may still be held/,
  )
  assert.doesNotMatch(result.stderr, /may not match/)
  ctx.assertConsistent()
  assert.equal(ctx.lock(), null)
  ctx.assertNoLeak()
  ctx.assertWorkRemoved()
})

test("inherited tracing is turned off before the password exists", async (t) => {
  const ctx = setup(t, { seed: true })
  const result = await ctx.run(["--rotate"], { env: { SHELLOPTS: "xtrace" } }).closed
  assert.equal(result.code, 0, result.stderr)
  assert.doesNotMatch(result.stderr, /openssl rand/)
  ctx.assertNoLeak()
})
