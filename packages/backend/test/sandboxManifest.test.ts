import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describe, expect, it } from "vitest"
import { CURRENT_INTERFACE_IDS } from "@obsidion/core/constants"
import { extractPinnedOxideEnvTuple, migrationSources } from "@obsidion/core/oxide"
import {
  newestPortal,
  nextSandboxLabel,
  readSandboxManifest,
  sandboxDeployment,
  sandboxManifest,
  sandboxPortal,
  sandboxTuple,
  upsertDeployment,
  type OxideSandboxOutputs,
} from "../scripts/sandboxManifest.js"

const L1 = (n: string) => "0x" + n.repeat(40)
const L2 = (n: string) => "0x" + n.repeat(64)

const REQUIRED_ENTRY_FIELDS = [
  "portal",
  "label",
  "deployedAt",
  "updatedAt",
  "gitSha",
  "rollupVersion",
  "chainId",
  "pool",
  "l2Token",
  "l2SipaBroadcaster",
  "enclaveUrl",
  "pcr0",
  "frozenNotesRefundVerifier",
  "frozenDepositRefundVerifier",
  "unprocessedDepositRefundVerifier",
  "frozenNotesRefundVkSha256",
  "frozenDepositRefundVkSha256",
  "unprocessedDepositRefundVkSha256",
  "depositSubsidyManager",
  "withdrawalSubsidyManager",
  "operationExecutor",
  "fpcFunder",
  "fpcBeneficiary",
  "fpcBeneficiarySalt",
  "nameRegistry",
  "accountMetadataRegistry",
  "namePortal",
  "sipaFactory",
  "sipaResolver",
  "token",
  "resolverProofVerifier",
  "zkTranscriptLib",
  "certManager",
  "nitroValidator",
  "accountFactory",
  "entryPoint",
  "paymaster",
  "ensDomain",
  "ensNode",
  "resolverGatewayUrl",
  "accountServiceUrl",
]

const outputs = (n: string): OxideSandboxOutputs => ({
  token: L1("2"),
  registry: L1("3"),
  accountMetadataRegistry: L1("f"),
  accountFactory: L1("4"),
  paymaster: L1("5"),
  sipaFactory: L1("6"),
  sipaResolver: L1("e"),
  resolverProofVerifier: L1("8"),
  registrationController: L1("d"),
  namePortal: L1("c"),
  portal: L1(n),
  pool: L1("a"),
  subsidyManager: L1("9"),
  withdrawalSubsidyManager: L1("b"),
  operationExecutor: L1("1"),
  fpcFunder: L1("0"),
  l2Token: L2(n),
  l2SipaBroadcaster: L2("b"),
  rollupVersion: "7",
})

const META = {
  enclaveUrl: "http://localhost:5071/rpc",
  pcr0: "0x" + "c".repeat(96),
  chainId: "31337",
  entryPoint: L1("9"),
  ensDomain: "sandbox.oxide",
  ensNode: "",
  resolverGatewayUrl: "http://localhost:5070/{sender}/{data}.json",
  accountServiceUrl: "http://localhost:5060",
  fpcBeneficiary: L2("d"),
  fpcBeneficiarySalt: L2("e"),
}

describe("sandboxDeployment", () => {
  it("carries every field the oxide entry schema requires, labelled sandbox", () => {
    const entry = sandboxDeployment(outputs("1"), META)
    for (const field of REQUIRED_ENTRY_FIELDS) expect(entry, field).toHaveProperty(field)
    expect(entry).toMatchObject({
      label: "sandbox",
      gitSha: "0".repeat(40),
      pcr0: "c".repeat(96),
      frozenNotesRefundVkSha256: "0".repeat(64),
      frozenNotesRefundVerifier: L1("0"),
      nameRegistry: L1("3"),
      registrationController: L1("d"),
      namePortal: L1("c"),
      fpcBeneficiary: META.fpcBeneficiary,
      fpcBeneficiarySalt: META.fpcBeneficiarySalt,
    })
    expect(entry.deployedAt).toBe(entry.updatedAt)
    expect(entry).not.toHaveProperty("schemaVersion")
    expect(entry).not.toHaveProperty("protocols")
    expect(entry).not.toHaveProperty("swapEscrowFactory")
    const { namePortal: _absent, ...bare } = outputs("1")
    expect(sandboxDeployment(bare, META).namePortal).toBe(L1("0"))
  })

  it("refuses a zero subsidy manager, which the relayer would refuse at start", () => {
    expect(() => sandboxDeployment({ ...outputs("1"), subsidyManager: L1("0") }, META)).toThrow(
      /subsidyManager/,
    )
    expect(() =>
      sandboxDeployment({ ...outputs("1"), withdrawalSubsidyManager: "0x0" }, META),
    ).toThrow(/withdrawalSubsidyManager/)
  })

  it("declares the deployed classes with this build's interface ids, only when the deploy saw them", () => {
    const withClasses = sandboxDeployment(
      { ...outputs("1"), l2TokenClassId: L2("a"), l2SipaBroadcasterClassId: L2("b") },
      META,
    )
    expect(withClasses.contracts).toEqual({
      l2Token: { classId: L2("a"), interfaceId: CURRENT_INTERFACE_IDS.oxideToken },
      l2SipaBroadcaster: { classId: L2("b"), interfaceId: CURRENT_INTERFACE_IDS.sipaBroadcaster },
    })
    const { tuple } = extractPinnedOxideEnvTuple(sandboxManifest([withClasses]), {
      portal: L1("1"),
    })
    expect(tuple.contracts?.l2Token.classId).toBe(L2("a"))
    expect(sandboxDeployment(outputs("1"), META)).not.toHaveProperty("contracts")
  })

  it("parses with the wallet reader", () => {
    const entry = sandboxDeployment(
      { ...outputs("1"), swapEscrowFactory: L1("5") },
      { ...META, gitSha: "A".repeat(40) },
    )
    const { tuple } = extractPinnedOxideEnvTuple(sandboxManifest([entry]), { portal: L1("1") })
    expect(tuple.version).toBe("sandbox")
    expect(tuple.registry).toBe(L1("3"))
    expect(tuple.swapEscrowFactory).toBe(L1("5"))
    expect(tuple.gitSha).toBe("a".repeat(40))
  })
})

describe("upsertDeployment", () => {
  it("appends a new portal after the retired ones", () => {
    const a = sandboxDeployment(outputs("1"), META)
    const b = sandboxDeployment(outputs("2"), { ...META, label: "sandbox-1" })
    const doc = upsertDeployment(sandboxManifest([a]), b)
    expect(doc.deployments.map((d) => d.portal)).toEqual([a.portal, b.portal])
    expect(migrationSources(doc, sandboxTuple(doc, b.portal)).map((t) => t.portal)).toEqual([
      a.portal,
    ])
  })

  it("leaves every existing entry byte-identical across a roll", () => {
    const a = sandboxDeployment(outputs("1"), META)
    const b = sandboxDeployment(outputs("2"), { ...META, label: "sandbox-1" })
    const live = sandboxManifest([a, b])
    const before = JSON.stringify(live.deployments)
    const c = sandboxDeployment(outputs("3"), { ...META, label: nextSandboxLabel(live) })
    const rolled = upsertDeployment(live, c)
    expect(JSON.stringify(rolled.deployments.slice(0, 2))).toBe(before)
    expect(c.label).toBe("sandbox-2")
  })

  it("gives every entry its own label, as the relayer requires", () => {
    const a = sandboxDeployment(outputs("1"), META)
    expect(nextSandboxLabel(sandboxManifest([]))).toBe("sandbox")
    expect(nextSandboxLabel(sandboxManifest([a]))).toBe("sandbox-1")
    expect(() =>
      upsertDeployment(sandboxManifest([a]), sandboxDeployment(outputs("2"), META)),
    ).toThrow(/label sandbox/)
  })

  it("keeps the frozen chain handles of a republished portal", () => {
    const a = sandboxDeployment(outputs("1"), { ...META, ensNode: "" })
    const live = sandboxManifest([a])
    expect(() =>
      upsertDeployment(live, sandboxDeployment({ ...outputs("1"), pool: L1("f") }, META)),
    ).toThrow(/frozen field pool/)
    const moved = upsertDeployment(
      live,
      sandboxDeployment(outputs("1"), { ...META, enclaveUrl: "http://x/rpc", ensNode: L2("1") }),
    )
    expect(moved.deployments[0]?.enclaveUrl).toBe("http://x/rpc")
    expect(moved.deployments[0]?.ensNode).toBe(L2("1"))
    expect(moved.deployments[0]?.deployedAt).toBe(a.deployedAt)
    expect(() =>
      upsertDeployment(moved, sandboxDeployment(outputs("1"), { ...META, ensNode: L2("2") })),
    ).toThrow(/frozen field ensNode/)
  })

  it("replaces a republished portal in place, compared lowercase", () => {
    const a = sandboxDeployment(outputs("1"), META)
    const b = sandboxDeployment(outputs("2"), { ...META, label: "sandbox-1" })
    const again = {
      ...a,
      portal: a.portal.toUpperCase().replace("0X", "0x"),
      enclaveUrl: "http://x/rpc",
    }
    const doc = upsertDeployment(sandboxManifest([a, b]), again)
    expect(doc.deployments.map((d) => d.enclaveUrl)).toEqual([META.enclaveUrl, "http://x/rpc"])
    expect(doc.deployments.at(-1)?.portal).toBe(again.portal)
  })

  it("names the newest portal", () => {
    const a = sandboxDeployment(outputs("1"), META)
    const doc = sandboxManifest([a])
    expect(newestPortal(doc)).toBe(a.portal)
    expect(() => newestPortal(sandboxManifest([]))).toThrow(/no deployments/)
  })
})

describe("readSandboxManifest", () => {
  it("reads a schema 4 document and refuses anything else", () => {
    const dir = mkdtempSync(join(tmpdir(), "sandbox-manifest-"))
    const path = join(dir, "sandbox.json")
    const doc = sandboxManifest([sandboxDeployment(outputs("1"), META)])
    writeFileSync(path, JSON.stringify(doc))
    expect(readSandboxManifest(path)).toEqual(doc)
    writeFileSync(path, JSON.stringify({ schemaVersion: "3", versions: {} }))
    expect(() => readSandboxManifest(path)).toThrow(/schema 4/)
    expect(() => readSandboxManifest(join(dir, "missing.json"))).toThrow(/not found/)
  })
})

describe("sandboxPortal", () => {
  it("takes OXIDE_PORTAL, else the pin the sandbox deploy wrote, else refuses", () => {
    const dir = mkdtempSync(join(tmpdir(), "sandbox-env-"))
    const envPath = join(dir, ".env.sandbox")
    expect(sandboxPortal({ OXIDE_PORTAL: L1("1") }, envPath)).toBe(L1("1"))
    writeFileSync(envPath, `NETWORK=sandbox\nOXIDE_PORTAL="${L1("2")}"\n`)
    expect(sandboxPortal({}, envPath)).toBe(L1("2"))
    expect(() => sandboxPortal({}, join(dir, "absent"))).toThrow(/OXIDE_PORTAL/)
    expect(() => sandboxPortal({ OXIDE_PORTAL: "v4" }, envPath)).toThrow(/OXIDE_PORTAL/)
  })
})
