#!/usr/bin/env node
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { keccak256 } from "@aztec-labs/foundation/crypto/keccak"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"

import {
  cborArray,
  cborBytes,
  cborText,
  cborUint,
} from "@oxide/oxide-lib/attestation/nitro_attestation/parsers.js"
import {
  computeAttestationUserData,
  ethAddressFromSecpPublicKey,
} from "@oxide/oxide-lib/attestation/user_data.js"

import { execFileSync } from "node:child_process"
import { createHash, createSign } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import { argv, exit } from "node:process"
import { fileURLToPath } from "node:url"

const ROOT_CNF = `
[req]
distinguished_name = dn
prompt = no

[dn]
CN = oxide-test-root

[v3_ca]
basicConstraints = critical, CA:TRUE
keyUsage = critical, digitalSignature, cRLSign, keyCertSign
`

const LEAF_CNF = `
[req]
distinguished_name = dn
prompt = no

[dn]
CN = oxide-test-leaf

[v3_leaf]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
`

function cabundleCnf(commonName: string): string {
  return `
[req]
distinguished_name = dn
prompt = no

[dn]
CN = ${commonName}

[v3_ca]
basicConstraints = critical, CA:TRUE
keyUsage = critical, digitalSignature, cRLSign, keyCertSign
`
}

export interface TestAttestationOptions {
  cabundleCount?: number
  pubKeyX?: Buffer32
  pubKeyY?: Buffer32
  encPubKeyX?: Buffer32
  encPubKeyY?: Buffer32
  pcr0?: Buffer
  timestampMillis?: number
  chain?: TestCertChain
}

export interface RootArgs {
  certHash: Buffer32
  notAfter: number
  maxPathLen: number
  subjectHash: Buffer32
  pubKey: Buffer
}

export interface Summary {
  timestampMillis: number
  moduleId: string
  pcr0: Buffer
  teePubKeyX: Buffer32
  teePubKeyY: Buffer32
  teeEthAddress: EthAddress
  encPubKeyX: Buffer32
  encPubKeyY: Buffer32
  userData: Buffer32
  rootCertNotAfter: number
  rootCertHash: Buffer32
  cabundleCount: number
}

export interface TestAttestationFixture {
  attestationCose: Buffer
  rootDer: Buffer
  leafDer: Buffer
  cabundleDers: Buffer[]
  rootArgs: RootArgs
  summary: Summary
  chain: TestCertChain
}

export const LOCAL_DEV_PCR0 = sha384(Buffer.from("oxide-test-pcr0"))

export interface TestCertChain {
  rootPem: Buffer
  rootKey: Buffer
  rootDer: Buffer
  leafPem: Buffer
  leafKey: Buffer
  leafDer: Buffer
  cabundlePems: Buffer[]
  cabundleKeys: Buffer[]
  cabundleDers: Buffer[]
  rootArgs: RootArgs
}

export interface GenerateTestCertChainOptions {
  cabundleCount?: number
}

export function generateTestCertChain(opts: GenerateTestCertChainOptions = {}): TestCertChain {
  const cabundleCount = opts.cabundleCount ?? 0
  if (!Number.isInteger(cabundleCount) || cabundleCount < 0) {
    throw new Error(`cabundleCount must be a non-negative integer (got ${cabundleCount})`)
  }

  const work = mkdtempSync(join(tmpdir(), "oxide-attestation-"))
  try {
    writeFileSync(`${work}/root.cnf`, ROOT_CNF)
    runOpenssl(["ecparam", "-name", "secp384r1", "-genkey", "-noout", "-out", `${work}/root.key`])
    // prettier-ignore
    runOpenssl([
      'req', '-x509', '-new',
      '-key', `${work}/root.key`,
      '-config', `${work}/root.cnf`,
      '-extensions', 'v3_ca',
      '-days', '3650',
      '-sha384',
      '-out', `${work}/root.pem`,
    ]);

    const cabundlePems: Buffer[] = []
    const cabundleKeys: Buffer[] = []
    const cabundleDers: Buffer[] = []
    let parentPem = `${work}/root.pem`
    let parentKey = `${work}/root.key`
    for (let i = 0; i < cabundleCount; i++) {
      const cnfPath = `${work}/int_${i}.cnf`
      writeFileSync(cnfPath, cabundleCnf(`oxide-test-int-${i}`))
      runOpenssl([
        "ecparam",
        "-name",
        "secp384r1",
        "-genkey",
        "-noout",
        "-out",
        `${work}/int_${i}.key`,
      ])
      // prettier-ignore
      runOpenssl([
        'req', '-new',
        '-key', `${work}/int_${i}.key`,
        '-config', cnfPath,
        '-sha384',
        '-out', `${work}/int_${i}.csr`,
      ]);
      // prettier-ignore
      runOpensslSignCertWithCanonicalRS([
        'x509', '-req',
        '-in', `${work}/int_${i}.csr`,
        '-CA', parentPem,
        '-CAkey', parentKey,
        '-CAcreateserial',
        '-extfile', cnfPath,
        '-extensions', 'v3_ca',
        '-days', '3650',
        '-sha384',
        '-out', `${work}/int_${i}.pem`,
      ], `${work}/int_${i}.pem`);
      cabundlePems.push(readFileSync(`${work}/int_${i}.pem`))
      cabundleKeys.push(readFileSync(`${work}/int_${i}.key`))
      cabundleDers.push(pemToDer(`${work}/int_${i}.pem`))
      parentPem = `${work}/int_${i}.pem`
      parentKey = `${work}/int_${i}.key`
    }

    writeFileSync(`${work}/leaf.cnf`, LEAF_CNF)
    runOpenssl(["ecparam", "-name", "secp384r1", "-genkey", "-noout", "-out", `${work}/leaf.key`])
    // prettier-ignore
    runOpenssl([
      'req', '-new',
      '-key', `${work}/leaf.key`,
      '-config', `${work}/leaf.cnf`,
      '-sha384',
      '-out', `${work}/leaf.csr`,
    ]);
    // prettier-ignore
    runOpensslSignCertWithCanonicalRS([
      'x509', '-req',
      '-in', `${work}/leaf.csr`,
      '-CA', parentPem,
      '-CAkey', parentKey,
      '-CAcreateserial',
      '-extfile', `${work}/leaf.cnf`,
      '-extensions', 'v3_leaf',
      '-days', '3650',
      '-sha384',
      '-out', `${work}/leaf.pem`,
    ], `${work}/leaf.pem`);

    const rootPem = readFileSync(`${work}/root.pem`)
    const rootKey = readFileSync(`${work}/root.key`)
    const rootDer = pemToDer(`${work}/root.pem`)
    const leafPem = readFileSync(`${work}/leaf.pem`)
    const leafKey = readFileSync(`${work}/leaf.key`)
    const leafDer = pemToDer(`${work}/leaf.pem`)

    const rootMeta = parseTestRoot(rootDer)
    const rootArgs: RootArgs = {
      certHash: Buffer32.fromBuffer(keccak256(rootDer)),
      notAfter: rootMeta.notAfter,
      maxPathLen: -1,
      subjectHash: Buffer32.fromBuffer(keccak256(rootMeta.subjectContent)),
      pubKey: rootMeta.pubKey,
    }

    return {
      rootPem,
      rootKey,
      rootDer,
      leafPem,
      leafKey,
      leafDer,
      cabundlePems,
      cabundleKeys,
      cabundleDers,
      rootArgs,
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

export interface SignCoseAttestationOptions {
  pcr0: Buffer
  userData: Buffer
  timestampMillis?: number
  moduleId?: string
  extraPcrs?: Record<number, Buffer>
}

export function signCoseAttestation(
  chain: TestCertChain,
  opts: SignCoseAttestationOptions,
): Buffer {
  if (opts.pcr0.length !== 48) {
    throw new Error(`pcr0 must be 48 bytes (got ${opts.pcr0.length})`)
  }
  if (opts.userData.length !== 32) {
    throw new Error(`userData must be 32 bytes (got ${opts.userData.length})`)
  }

  const pcrs: Record<number, Buffer> = { 0: opts.pcr0, ...(opts.extraPcrs ?? {}) }
  for (let i = 1; i < 16; i++) {
    pcrs[i] ??= Buffer.alloc(48)
  }

  const timestampMillis = opts.timestampMillis ?? Date.now()
  const moduleId = opts.moduleId ?? `i-test-${Date.now().toString(36)}`

  const payload = encodePayload({
    moduleId,
    timestampMillis,
    pcrs,
    certificate: chain.leafDer,
    cabundle: [chain.rootDer, ...chain.cabundleDers],
    userData: opts.userData,
  })

  const protectedHdr = cborMap([[cborUint(0, 1), cborInt(-35)]])

  const sigStructure = cborArray([
    cborText("Signature1"),
    cborBytes(protectedHdr),
    cborBytes(Buffer.alloc(0)),
    cborBytes(payload),
  ])

  const signature = signES384(chain.leafKey, sigStructure)

  return cborArray([cborBytes(protectedHdr), cborMap([]), cborBytes(payload), cborBytes(signature)])
}

export function writeCertChainToDir(dir: string, chain: TestCertChain): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "root.pem"), chain.rootPem)
  writeFileSync(join(dir, "root.key"), chain.rootKey, { mode: 0o600 })
  writeFileSync(join(dir, "root.der"), chain.rootDer)
  writeFileSync(join(dir, "leaf.pem"), chain.leafPem)
  writeFileSync(join(dir, "leaf.key"), chain.leafKey, { mode: 0o600 })
  writeFileSync(join(dir, "leaf.der"), chain.leafDer)
  if (chain.cabundlePems.length > 0) {
    const cabundleDir = join(dir, "cabundle")
    mkdirSync(cabundleDir, { recursive: true })
    for (let i = 0; i < chain.cabundlePems.length; i++) {
      const idx = String(i).padStart(2, "0")
      writeFileSync(join(cabundleDir, `${idx}.pem`), chain.cabundlePems[i]!)
      writeFileSync(join(cabundleDir, `${idx}.key`), chain.cabundleKeys[i]!, { mode: 0o600 })
      writeFileSync(join(cabundleDir, `${idx}.der`), chain.cabundleDers[i]!)
    }
  }
  writeFileSync(
    join(dir, "root_args.json"),
    JSON.stringify(rootArgsToJson(chain.rootArgs), null, 2) + "\n",
  )
}

export function loadCertChainFromDir(dir: string): TestCertChain {
  if (!existsSync(dir)) {
    throw new Error(
      `local TEE cert chain not found at ${dir} — write one with writeCertChainToDir, ` +
        `or point OXIDE_TEE_LOCAL_CERTS_DIR at an existing chain.`,
    )
  }
  const rootPem = readFileSync(join(dir, "root.pem"))
  const rootKey = readFileSync(join(dir, "root.key"))
  const rootDer = readFileSync(join(dir, "root.der"))
  const leafPem = readFileSync(join(dir, "leaf.pem"))
  const leafKey = readFileSync(join(dir, "leaf.key"))
  const leafDer = readFileSync(join(dir, "leaf.der"))

  const cabundlePems: Buffer[] = []
  const cabundleKeys: Buffer[] = []
  const cabundleDers: Buffer[] = []
  const cabundleDir = join(dir, "cabundle")
  if (existsSync(cabundleDir)) {
    const pemEntries = readdirSync(cabundleDir)
      .filter((name) => name.endsWith(".pem"))
      .sort()
    for (const pemName of pemEntries) {
      const idx = pemName.replace(/\.pem$/, "")
      cabundlePems.push(readFileSync(join(cabundleDir, `${idx}.pem`)))
      cabundleKeys.push(readFileSync(join(cabundleDir, `${idx}.key`)))
      cabundleDers.push(readFileSync(join(cabundleDir, `${idx}.der`)))
    }
  }

  const rootArgsJson = JSON.parse(readFileSync(join(dir, "root_args.json"), "utf8")) as {
    certHash: string
    notAfter: number
    maxPathLen: number
    subjectHash: string
    pubKey: string
  }
  const rootArgs: RootArgs = {
    certHash: Buffer32.fromString(rootArgsJson.certHash),
    notAfter: rootArgsJson.notAfter,
    maxPathLen: rootArgsJson.maxPathLen,
    subjectHash: Buffer32.fromString(rootArgsJson.subjectHash),
    pubKey: Buffer.from(rootArgsJson.pubKey.replace(/^0x/, ""), "hex"),
  }

  return {
    rootPem,
    rootKey,
    rootDer,
    leafPem,
    leafKey,
    leafDer,
    cabundlePems,
    cabundleKeys,
    cabundleDers,
    rootArgs,
  }
}

export function generateTestAttestation(opts: TestAttestationOptions = {}): TestAttestationFixture {
  if (Boolean(opts.pubKeyX) !== Boolean(opts.pubKeyY)) {
    throw new Error("pubKeyX and pubKeyY must be supplied together")
  }

  let publicKeyX: Buffer32
  let publicKeyY: Buffer32
  if (opts.pubKeyX && opts.pubKeyY) {
    publicKeyX = opts.pubKeyX
    publicKeyY = opts.pubKeyY
  } else {
    const fresh = freshSecpPubKey()
    publicKeyX = fresh.x
    publicKeyY = fresh.y
  }
  const encPubKeyX = opts.encPubKeyX ?? Buffer32.random()
  const encPubKeyY = opts.encPubKeyY ?? Buffer32.random()
  const ethAddress = ethAddressFromSecpPublicKey({ x: publicKeyX, y: publicKeyY })
  const pcr0 = opts.pcr0 ?? LOCAL_DEV_PCR0
  const timestampMillis = opts.timestampMillis ?? Date.now() + 2_000

  const chain = opts.chain ?? generateTestCertChain({ cabundleCount: opts.cabundleCount })

  const userData = computeAttestationUserData({
    publicKeyX,
    publicKeyY,
    encPubKeyX,
    encPubKeyY,
  })

  const attestationCose = signCoseAttestation(chain, {
    pcr0,
    userData,
    timestampMillis,
    moduleId: "see attestation.cose",
  })

  const summary: Summary = {
    timestampMillis,
    moduleId: "see attestation.cose",
    pcr0,
    teePubKeyX: publicKeyX,
    teePubKeyY: publicKeyY,
    teeEthAddress: ethAddress,
    encPubKeyX,
    encPubKeyY,
    userData: Buffer32.fromBuffer(userData),
    rootCertNotAfter: chain.rootArgs.notAfter,
    rootCertHash: chain.rootArgs.certHash,
    cabundleCount: chain.cabundleDers.length,
  }

  return {
    attestationCose,
    rootDer: chain.rootDer,
    leafDer: chain.leafDer,
    cabundleDers: chain.cabundleDers,
    rootArgs: chain.rootArgs,
    summary,
    chain,
  }
}

export interface WriteTestAttestationOptions {
  extraFlags?: { name: string; value: string }[]
  cwd?: string
  outArg?: string
}

export function writeTestAttestation(
  out: string,
  fixture: TestAttestationFixture,
  opts: WriteTestAttestationOptions = {},
): void {
  mkdirSync(out, { recursive: true })
  mkdirSync(join(out, "cabundle"), { recursive: true })
  writeFileSync(join(out, "attestation.cose"), fixture.attestationCose)
  writeFileSync(join(out, "root.der"), fixture.rootDer)
  writeFileSync(join(out, "leaf.der"), fixture.leafDer)
  for (let i = 0; i < fixture.cabundleDers.length; i++) {
    writeFileSync(
      join(out, "cabundle", `${String(i).padStart(2, "0")}.der`),
      fixture.cabundleDers[i]!,
    )
  }
  writeFileSync(
    join(out, "root_args.json"),
    JSON.stringify(rootArgsToJson(fixture.rootArgs), null, 2) + "\n",
  )
  writeFileSync(
    join(out, "summary.json"),
    JSON.stringify(summaryToJson(fixture.summary), null, 2) + "\n",
  )
  writeFileSync(
    join(out, "README.md"),
    buildReadme(fixture, {
      extraFlags: opts.extraFlags ?? [],
      cwd: opts.cwd ?? process.cwd(),
      outArg: opts.outArg ?? out,
    }),
  )
}

function buildReadme(
  fixture: TestAttestationFixture,
  ctx: { extraFlags: { name: string; value: string }[]; cwd: string; outArg: string },
): string {
  const cabundleCount = fixture.summary.cabundleCount
  const cabundleRows = Array.from({ length: cabundleCount }, (_, i) => {
    const idx = String(i).padStart(2, "0")
    const desc =
      i === 0
        ? "Intermediate CA, signed by root"
        : `Intermediate CA, signed by \`cabundle/${String(i - 1).padStart(2, "0")}.der\``
    const col1 = `\`cabundle/${idx}.der\``.padEnd(18, " ")
    const col2 = desc.padEnd(74, " ")
    return `| ${col1}  | ${col2}|`
  }).join("\n")
  const cabundleTable = cabundleCount > 0 ? cabundleRows + "\n" : ""

  const scriptPath = fileURLToPath(import.meta.url)
  const repoRoot = resolve(scriptPath, "..", "..", "..", "..", "..")
  const cwdAbs = resolve(ctx.cwd)
  const cwdRel = relative(repoRoot, cwdAbs)
  const cwdLabel = cwdRel === "" ? "." : cwdRel.startsWith("..") ? cwdAbs : cwdRel
  const relScript = relative(cwdAbs, scriptPath)

  const flagLines = [
    `  --cabundleCount ${cabundleCount} \\`,
    ...ctx.extraFlags.map(({ name, value }) => `  --${name} ${value} \\`),
    `  --out ${ctx.outArg}`,
  ].join("\n")

  return `# Auto-generated test attestation fixture

**Everything in this directory is generated by
\`yarn-project/tee-attestation/dest/fixtures/gen_test_attestation.js\`.** Do not edit any of the files
by hand — re-run the script if you need a fresh fixture.

## How to regenerate

After \`yarn-project/bootstrap.sh build\` (so the script is compiled to
\`dest/fixtures/gen_test_attestation.js\`), from \`${cwdLabel}\`:

\`\`\`sh
rm -rf ${ctx.outArg}
node ${relScript} \\
${flagLines}
\`\`\`

\`--cabundleCount ${cabundleCount}\` mints ${cabundleCount} intermediate CA${
    cabundleCount === 1 ? "" : "s"
  } between the test root and the leaf so the test
exercises the \`verifyTeeCACert\` staging path. Keep in sync with whatever the test loops over
(\`cabundleCount\` is recorded in \`summary.json\` and read back by the test).

The signing pubkey (\`teePubKeyX/Y\`), P-256 encryption key (\`encPubKeyX/Y\`), and PCR0 default to
fresh values on each run; pass \`--pubKeyX\`/\`--pubKeyY\`/\`--encPubKeyX\`/\`--encPubKeyY\`/\`--pcr0\` to
pin them. The L1 eth address (\`teeEthAddress\`) is always derived from the signing pubkey via
keccak.

The generated \`user_data\` only commits to \`(domain, pubKeyX, pubKeyY, encPubKeyX, encPubKeyY)\` —
portal-context fields (portal, chainId, l2Portal, rollupVersion) are intentionally NOT bound, because the
enclave bakes them into its image and PCR0 already commits to them. As a result the test deploys
the portal with arbitrary portal wiring; only the PCR0 hash + signing keys need to match the
fixture.

Requires \`openssl\` on \`PATH\`.

## Files

| File                | What it is                                                                |
| ------------------- | ------------------------------------------------------------------------- |
| \`attestation.cose\`  | Self-issued COSE_Sign1 document, CBOR-encoded — the input to \`registerTee\`|
| \`root.der\`          | Test root CA cert (P-384, self-signed). Pre-saved by \`TestCertManager\`    |
${cabundleTable}| \`leaf.der\`          | Leaf cert that signed the COSE_Sign1, signed by the last intermediate     |
| \`root_args.json\`    | \`TestCertManager\` constructor args (root cert hash / notAfter / pubkey)   |
| \`summary.json\`      | Signing keys, PCR0, timestamp, user_data, root cert hash, cabundle count  |
`
}

function rootArgsToJson(args: RootArgs): Record<string, unknown> {
  return {
    certHash: args.certHash.toString(),
    notAfter: args.notAfter,
    maxPathLen: args.maxPathLen,
    subjectHash: args.subjectHash.toString(),
    pubKey: "0x" + args.pubKey.toString("hex"),
  }
}

function summaryToJson(s: Summary): Record<string, unknown> {
  return {
    timestampMillis: s.timestampMillis.toString(),
    moduleId: s.moduleId,
    pcr0: "0x" + s.pcr0.toString("hex"),
    teePubKeyX: s.teePubKeyX.toString(),
    teePubKeyY: s.teePubKeyY.toString(),
    teeEthAddress: s.teeEthAddress.toString(),
    encPubKeyX: s.encPubKeyX.toString(),
    encPubKeyY: s.encPubKeyY.toString(),
    userData: s.userData.toString(),
    rootCertNotAfter: s.rootCertNotAfter,
    rootCertHash: s.rootCertHash.toString(),
    cabundleCount: s.cabundleCount,
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main()
}

function main(): void {
  const args = parseArgs(argv.slice(2))
  const opts: TestAttestationOptions = {
    cabundleCount: args.cabundleCount ? parseInt(args.cabundleCount, 10) : undefined,
    pubKeyX: args.pubKeyX
      ? Buffer32.fromBuffer(parseHex(args.pubKeyX, 32, "--pubKeyX"))
      : undefined,
    pubKeyY: args.pubKeyY
      ? Buffer32.fromBuffer(parseHex(args.pubKeyY, 32, "--pubKeyY"))
      : undefined,
    encPubKeyX: args.encPubKeyX
      ? new Buffer32(parseHex(args.encPubKeyX, 32, "--encPubKeyX"))
      : undefined,
    encPubKeyY: args.encPubKeyY
      ? new Buffer32(parseHex(args.encPubKeyY, 32, "--encPubKeyY"))
      : undefined,
    pcr0: args.pcr0 ? parseHex(args.pcr0, 48, "--pcr0") : undefined,
  }

  const fixture = generateTestAttestation(opts)

  if (args.out) {
    const extraFlags = Object.entries(args)
      .filter(([k]) => k !== "out" && k !== "cabundleCount")
      .map(([name, value]) => ({ name, value }))
    writeTestAttestation(args.out, fixture, { extraFlags, cwd: process.cwd(), outArg: args.out })
    console.log(`Wrote ${args.out}/attestation.cose (${fixture.attestationCose.length} bytes)`)
    console.log(`user_data:        ${fixture.summary.userData.toString()}`)
    console.log(`tee eth addr:     ${fixture.summary.teeEthAddress.toString()}`)
    console.log(`root cert hash:   ${fixture.summary.rootCertHash.toString()}`)
    console.log(
      `root notAfter:    ${fixture.summary.rootCertNotAfter}` +
        ` (${new Date(fixture.summary.rootCertNotAfter * 1000).toISOString()})`,
    )
  } else {
    console.log(JSON.stringify(summaryToJson(fixture.summary), null, 2))
  }
}

function parseArgs(arr: string[]): Record<string, string> {
  const o: Record<string, string> = {}
  for (let i = 0; i < arr.length; i++) {
    const a = arr[i]!
    if (!a.startsWith("--")) {
      bail(`unexpected positional arg: ${a}`)
    }
    const key = a.slice(2)
    const val = arr[i + 1]
    if (val === undefined || val.startsWith("--")) {
      bail(`missing value for ${a}`)
    }
    o[key] = val
    i++
  }
  return o
}

function bail(msg: string): never {
  console.error("error:", msg)
  exit(1)
}

function parseHex(s: string, lenBytes: number, label: string): Buffer {
  const stripped = s.startsWith("0x") ? s.slice(2) : s
  if (stripped.length !== lenBytes * 2) {
    bail(`${label} must be ${lenBytes} bytes (got ${stripped.length / 2})`)
  }
  return Buffer.from(stripped, "hex")
}

function runOpenssl(args: string[]): Buffer {
  return execFileSync("openssl", args, { stdio: ["ignore", "pipe", "pipe"] })
}

function pemToDer(pemPath: string): Buffer {
  return runOpenssl(["x509", "-in", pemPath, "-outform", "DER"])
}

function isCertSigCanonical(certDer: Buffer): boolean {
  const cert = parseTLV(certDer, 0)
  if (cert.tag !== 0x30) {
    return false
  }
  const tbs = parseTLV(certDer, cert.contentOff)
  const sigAlgo = parseTLV(certDer, cert.contentOff + tbs.totalLen)
  const sigBitString = parseTLV(certDer, cert.contentOff + tbs.totalLen + sigAlgo.totalLen)
  if (sigBitString.tag !== 0x03) {
    return false
  }
  const sigSeq = parseTLV(certDer, sigBitString.contentOff + 1)
  if (sigSeq.tag !== 0x30) {
    return false
  }
  const r = parseTLV(certDer, sigSeq.contentOff)
  const s = parseTLV(certDer, sigSeq.contentOff + r.totalLen)
  if (r.tag !== 0x02 || s.tag !== 0x02) {
    return false
  }
  const rEffectiveLen = certDer[r.contentOff] === 0x00 ? r.len - 1 : r.len
  const sEffectiveLen = certDer[s.contentOff] === 0x00 ? s.len - 1 : s.len
  return rEffectiveLen === 48 && sEffectiveLen === 48
}

function runOpensslSignCertWithCanonicalRS(args: string[], outPath: string): void {
  const MAX_ATTEMPTS = 32
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    runOpenssl(args)
    const der = pemToDer(outPath)
    if (isCertSigCanonical(der)) {
      return
    }
  }
  throw new Error(
    `openssl x509 -req emitted a non-48-byte R/S on every one of ${MAX_ATTEMPTS} attempts — extraordinarily unlikely; rerun the test.`,
  )
}

function sha384(buf: Buffer): Buffer {
  return createHash("sha384").update(buf).digest()
}

function freshSecpPubKey(): { x: Buffer32; y: Buffer32 } {
  const work = mkdtempSync(join(tmpdir(), "oxide-tee-"))
  try {
    runOpenssl(["ecparam", "-name", "secp256k1", "-genkey", "-noout", "-out", `${work}/tee.pem`])
    const ethPub = pemPubXYFromPriv(`${work}/tee.pem`)
    return { x: Buffer32.fromBuffer(ethPub.x), y: Buffer32.fromBuffer(ethPub.y) }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

function cborInt(n: number): Buffer {
  return n >= 0 ? cborUint(0, n) : cborNeg(n)
}

function cborNeg(n: number): Buffer {
  return cborUint(1, -1 - n)
}

function cborMap(entries: Buffer[][]): Buffer {
  return Buffer.concat([cborUint(5, entries.length), ...entries.flat()])
}

function cborNull(): Buffer {
  return Buffer.from([0xf6])
}

function encodePayload({
  moduleId,
  timestampMillis,
  pcrs,
  certificate,
  cabundle,
  userData,
}: {
  moduleId: string
  timestampMillis: number
  pcrs: Record<number, Buffer>
  certificate: Buffer
  cabundle: Buffer[]
  userData: Buffer
}): Buffer {
  const pcrEntries: Buffer[][] = []
  for (let i = 0; i < 16; i++) {
    pcrEntries.push([cborUint(0, i), cborBytes(pcrs[i]!)])
  }
  return cborMap([
    [cborText("module_id"), cborText(moduleId)],
    [cborText("digest"), cborText("SHA384")],
    [cborText("timestamp"), cborUint(0, timestampMillis)],
    [cborText("pcrs"), cborMap(pcrEntries)],
    [cborText("certificate"), cborBytes(certificate)],
    [cborText("cabundle"), cborArray(cabundle.map((c) => cborBytes(c)))],
    [cborText("public_key"), cborNull()],
    [cborText("user_data"), cborBytes(userData)],
    [cborText("nonce"), cborNull()],
  ])
}

function pemPubXYFromPriv(pemPath: string): { x: Buffer; y: Buffer } {
  const spkiDer = runOpenssl(["ec", "-in", pemPath, "-pubout", "-outform", "DER"])
  const spki = parseTLV(spkiDer, 0)
  const algo = parseTLV(spkiDer, spki.contentOff)
  const bs = parseTLV(spkiDer, spki.contentOff + algo.totalLen)
  const end = bs.contentOff + bs.len
  return { x: spkiDer.slice(end - 64, end - 32), y: spkiDer.slice(end - 32, end) }
}

function signES384(keyPem: Buffer, msg: Buffer): Buffer {
  const sign = createSign("SHA384")
  sign.update(msg)
  sign.end()
  const der = sign.sign({ key: keyPem, dsaEncoding: "der" })
  const seq = parseTLV(der, 0)
  const r = parseTLV(der, seq.contentOff)
  const s = parseTLV(der, seq.contentOff + r.totalLen)
  return Buffer.concat([
    padInt(der.slice(r.contentOff, r.contentOff + r.len), 48),
    padInt(der.slice(s.contentOff, s.contentOff + s.len), 48),
  ])
}

function padInt(buf: Buffer, len: number): Buffer {
  if (buf.length === len) {
    return buf
  }
  if (buf.length > len && buf[0] === 0) {
    return buf.slice(buf.length - len)
  }
  if (buf.length < len) {
    return Buffer.concat([Buffer.alloc(len - buf.length), buf])
  }
  throw new Error(`unexpected integer length ${buf.length} (want ${len})`)
}

interface TLV {
  tag: number
  len: number
  headerLen: number
  totalLen: number
  contentOff: number
}

function parseTLV(buf: Buffer, off: number): TLV {
  const tag = buf[off]!
  const lenByte = buf[off + 1]!
  let len: number
  let lenLen: number
  if (lenByte < 0x80) {
    len = lenByte
    lenLen = 1
  } else {
    const n = lenByte & 0x7f
    len = 0
    for (let i = 0; i < n; i++) {
      len = (len << 8) | buf[off + 2 + i]!
    }
    lenLen = 1 + n
  }
  const headerLen = 1 + lenLen
  return { tag, len, headerLen, totalLen: headerLen + len, contentOff: off + headerLen }
}

function parseTestRoot(rootDer: Buffer): {
  notAfter: number
  subjectContent: Buffer
  pubKey: Buffer
} {
  const cert = parseTLV(rootDer, 0)
  const tbs = parseTLV(rootDer, cert.contentOff)
  let off = tbs.contentOff
  if (rootDer[off] === 0xa0) {
    off += parseTLV(rootDer, off).totalLen
  }
  off += parseTLV(rootDer, off).totalLen
  off += parseTLV(rootDer, off).totalLen
  off += parseTLV(rootDer, off).totalLen
  const validity = parseTLV(rootDer, off)
  let voff = validity.contentOff
  voff += parseTLV(rootDer, voff).totalLen
  const naTlv = parseTLV(rootDer, voff)
  const notAfter = parseAsn1Time(
    rootDer.slice(naTlv.contentOff, naTlv.contentOff + naTlv.len).toString("ascii"),
    naTlv.tag,
  )
  off = validity.contentOff + validity.len
  const subj = parseTLV(rootDer, off)
  const subjectContent = rootDer.slice(subj.contentOff, subj.contentOff + subj.len)
  off = subj.contentOff + subj.len
  const spki = parseTLV(rootDer, off)
  const algo = parseTLV(rootDer, spki.contentOff)
  const bs = parseTLV(rootDer, spki.contentOff + algo.totalLen)
  const bsEnd = bs.contentOff + bs.len
  const pubKey = rootDer.slice(bsEnd - 96, bsEnd)
  return { notAfter, subjectContent, pubKey }
}

function parseAsn1Time(s: string, tag: number): number {
  if (tag === 0x17) {
    const yy = parseInt(s.slice(0, 2), 10)
    const year = yy >= 50 ? 1900 + yy : 2000 + yy
    return (
      Date.UTC(
        year,
        parseInt(s.slice(2, 4)) - 1,
        parseInt(s.slice(4, 6)),
        parseInt(s.slice(6, 8)),
        parseInt(s.slice(8, 10)),
        parseInt(s.slice(10, 12)),
      ) / 1000
    )
  }
  if (tag === 0x18) {
    return (
      Date.UTC(
        parseInt(s.slice(0, 4)),
        parseInt(s.slice(4, 6)) - 1,
        parseInt(s.slice(6, 8)),
        parseInt(s.slice(8, 10)),
        parseInt(s.slice(10, 12)),
        parseInt(s.slice(12, 14)),
      ) / 1000
    )
  }
  throw new Error(`unsupported ASN.1 time tag 0x${tag.toString(16)}`)
}
