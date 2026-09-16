import assert from "node:assert/strict"
import { generateKeyPairSync } from "node:crypto"
import { test } from "node:test"
import {
  artifactName,
  assertIdentity,
  identity,
  privateIPv4,
  publicKey,
  userName,
  validateDescriptor,
} from "./protocol.mjs"
import { authorizedKey, sshArgs, sshdConfig } from "./ssh.mjs"

const id = identity({
  GITHUB_REPOSITORY: "owner/repo",
  GITHUB_RUN_ID: "123",
  GITHUB_RUN_ATTEMPT: "2",
  GITHUB_SHA: "a".repeat(40),
})
const keyBytes = generateKeyPairSync("ed25519")
  .publicKey.export({ type: "spki", format: "der" })
  .subarray(-32)
const key = `ssh-ed25519 ${Buffer.concat([
  Buffer.from("0000000b7373682d6564323535313900000020", "hex"),
  keyBytes,
]).toString("base64")}`
const now = Date.now()
const descriptor = {
  ...id,
  version: 1,
  address: "10.0.1.2",
  sshPort: 2222,
  user: userName(id),
  ports: [18080],
  expires: now + 60_000,
  hostKey: key,
  oxide: "b".repeat(40),
  aztec: "5.2.0",
}

test("descriptors are bound to the repository, run, attempt, commit and deadline", () => {
  assert.equal(validateDescriptor(descriptor, id, now), descriptor)
  for (const field of ["repository", "run", "attempt", "commit"]) {
    assert.throws(
      () => validateDescriptor({ ...descriptor, [field]: "different" }, id, now),
      /rerun the entire E2E group/,
    )
  }
  for (const change of [
    { expires: now },
    { expires: now + 16 * 60_000 },
    { address: "8.8.8.8" },
    { ports: [18080, 8545] },
    { sshPort: 22 },
    { user: "root" },
    { oxide: "" },
    { aztec: "4" },
  ]) {
    assert.throws(() => validateDescriptor({ ...descriptor, ...change }, id, now))
  }
  assert.throws(() => assertIdentity({ ...id, attempt: "1" }, id))
  assert.equal(artifactName("key", id), "e2e-probe-123-2-key")
})

test("only RFC1918 IPv4 addresses are advertised", () => {
  for (const address of ["10.0.0.1", "172.16.0.1", "172.31.255.254", "192.168.1.2"])
    assert.equal(privateIPv4(address), true)
  for (const address of [
    "127.0.0.1",
    "0.0.0.0",
    "169.254.169.254",
    "172.32.0.1",
    "192.169.0.1",
    "10.0.0.256",
    "10.0.0.-1",
    "10.0.0.1\nListenAddress 0.0.0.0",
    "::1",
    undefined,
  ])
    assert.equal(privateIPv4(address), false)
})

test("artifact keys cannot inject SSH authorization options or multiple keys", () => {
  assert.equal(publicKey(`${key} comment`), key)
  for (const bad of [`command="sh" ${key}`, `${key}\n${key}`, "ssh-ed25519 AAAA", "ssh-rsa AAAA"])
    assert.throws(() => publicKey(bad))
  assert.equal(
    authorizedKey(key, [18080]),
    `restrict,port-forwarding,command="/bin/false",permitopen="127.0.0.1:18080" ${key}\n`,
  )
})

test("SSH config disables sessions, remote and agent forwarding while pinning the host key", () => {
  const config = sshdConfig({
    state: "/tmp/probe",
    address: descriptor.address,
    user: descriptor.user,
    keyReader: "runner",
    ports: descriptor.ports,
  })
  for (const line of [
    "AllowTcpForwarding local",
    "PermitOpen 127.0.0.1:18080",
    "PermitListen none",
    "AllowAgentForwarding no",
    "AllowStreamLocalForwarding no",
    "MaxSessions 0",
    "ForceCommand /bin/false",
    "PermitRootLogin no",
    "AuthorizedKeysFile none",
  ])
    assert.ok(config.split("\n").includes(line))
  const args = sshArgs(descriptor, "/tmp/probe")
  assert.ok(args.includes("StrictHostKeyChecking=yes"))
  assert.ok(args.includes("IdentityAgent=none"))
  assert.ok(args.includes("UserKnownHostsFile=/tmp/probe/known_hosts"))
})
