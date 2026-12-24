/**
 * What a deploy's ClaimFPC binds, which its address commits to: the manifest's contracts, and two
 * inputs the target sets, the recipient of the NamePortal's attestations and the migration rail's
 * deadline. Neither input has a default, so a target without one stops at the deploy script's gate,
 * and a value the contract would misread stops in the deployer.
 */
import { spawnSync } from "node:child_process"
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  claimFpcDeployment,
  claimFpcMigrationClaimDeadline,
  claimFpcNamePortalRecipient,
  type ClaimFpcManifestFields,
} from "../src/claimFpcConfig.js"
import { REPO_ROOT, scratchDir, stub } from "./composeHarness.js"

/** The ClaimFPC that every v6 mainnet account holds an attestation to. */
const MAINNET_RECIPIENT = "0x15cd6b14759b315baf74cd8f5934fa951ad9a2336e2968038835e84e1261612b"
const MAINNET_DEADLINE = "1794082763"

afterEach(() => vi.unstubAllEnvs())

describe("claimFpcNamePortalRecipient", () => {
  it("reads an Aztec address", async () => {
    expect((await claimFpcNamePortalRecipient(MAINNET_RECIPIENT)).toString()).toBe(
      MAINNET_RECIPIENT,
    )
  })

  it("reads the env var the deploy script exports", async () => {
    vi.stubEnv("CLAIM_FPC_NAME_PORTAL_RECIPIENT", MAINNET_RECIPIENT)
    expect((await claimFpcNamePortalRecipient()).toString()).toBe(MAINNET_RECIPIENT)
  })

  it("has no default, and names the env var and the target knob that set it", async () => {
    vi.stubEnv("CLAIM_FPC_NAME_PORTAL_RECIPIENT", undefined)
    const missing =
      "CLAIM_FPC_NAME_PORTAL_RECIPIENT is required and has no default: set " +
      "claimFpcNamePortalRecipient in targets/<target>.json"
    await expect(claimFpcNamePortalRecipient()).rejects.toThrow(missing)
    await expect(claimFpcNamePortalRecipient("")).rejects.toThrow(missing)
  })

  it.each([
    ["a word", "recipient"],
    ["an L1 address", `0x${"ab".repeat(20)}`],
    ["hex without its prefix", MAINNET_RECIPIENT.slice(2)],
    ["31 bytes", MAINNET_RECIPIENT.slice(0, -2)],
    ["33 bytes", `${MAINNET_RECIPIENT}2b`],
    ["the zero address", `0x${"00".repeat(32)}`],
    ["a value above the field modulus", `0x${"ff".repeat(32)}`],
    // The x coordinate of no curve point, so the address of no contract.
    ["a field element that is no address", `0x${"00".repeat(31)}03`],
  ])("refuses %s", async (_what, raw) => {
    await expect(claimFpcNamePortalRecipient(raw)).rejects.toThrow(
      /CLAIM_FPC_NAME_PORTAL_RECIPIENT must be a valid, nonzero Aztec address of 32 bytes/,
    )
  })
})

describe("claimFpcMigrationClaimDeadline", () => {
  it("reads an L1 timestamp in seconds", () => {
    expect(claimFpcMigrationClaimDeadline(MAINNET_DEADLINE)).toBe(1_794_082_763n)
    expect(claimFpcMigrationClaimDeadline("4294967295")).toBe(4_294_967_295n)
  })

  it("reads the env var the deploy script exports", () => {
    vi.stubEnv("CLAIM_FPC_MIGRATION_CLAIM_DEADLINE", MAINNET_DEADLINE)
    expect(claimFpcMigrationClaimDeadline()).toBe(1_794_082_763n)
  })

  it("has no default, and names the env var and the target knob that set it", () => {
    vi.stubEnv("CLAIM_FPC_MIGRATION_CLAIM_DEADLINE", undefined)
    const missing =
      "CLAIM_FPC_MIGRATION_CLAIM_DEADLINE is required and has no default: set " +
      "claimFpcMigrationClaimDeadline in targets/<target>.json"
    expect(() => claimFpcMigrationClaimDeadline()).toThrow(missing)
    expect(() => claimFpcMigrationClaimDeadline("")).toThrow(missing)
  })

  it.each([
    "0",
    "-1",
    "1e9",
    "0x6aef5a8b",
    "1794082763.5",
    " 1794082763",
    "01794082763",
    // Milliseconds: every account's NameClaim deadline is below it, so the gate would admit all.
    "1794082763000",
    "4294967296",
  ])("refuses %j", (raw) => {
    expect(() => claimFpcMigrationClaimDeadline(raw)).toThrow(
      /CLAIM_FPC_MIGRATION_CLAIM_DEADLINE must be an L1 timestamp in seconds/,
    )
  })
})

describe("claimFpcDeployment", () => {
  const MANIFEST = {
    registry: "0x00000000000000000000000000000000000eeee1",
    namePortal: "0x00000000000000000000000000000000000eeee2",
    registrationSIPAFactory: "0x00000000000000000000000000000000000eeee3",
    relayLedger: `0x${"00".repeat(29)}1ed9e7`,
  } satisfies ClaimFpcManifestFields
  const bind = async (manifest: ClaimFpcManifestFields) =>
    claimFpcDeployment({
      chainId: 31337,
      manifest,
      accountFactory: "0x00000000000000000000000000000000000eeee4",
      accountImplementation: "0x00000000000000000000000000000000000eeee5",
      domainOwnerPubKey: "0x04",
      namePortalRecipient: await claimFpcNamePortalRecipient(MAINNET_RECIPIENT),
      migrationClaimDeadline: claimFpcMigrationClaimDeadline(MAINNET_DEADLINE),
    })

  it("binds the manifest's contracts and the target's inputs", async () => {
    expect(await bind(MANIFEST)).toMatchObject({
      nameRegistry: MANIFEST.registry,
      namePortal: MANIFEST.namePortal,
      registrationSIPAFactory: MANIFEST.registrationSIPAFactory,
      relayLedger: MANIFEST.relayLedger,
      namePortalRecipient: MAINNET_RECIPIENT,
      migrationClaimDeadline: 1_794_082_763n,
    })
  })

  it.each(["registry", "namePortal", "registrationSIPAFactory", "relayLedger"] as const)(
    "refuses a manifest whose %s is missing or zero",
    async (field) => {
      const zero = `0x${"0".repeat(MANIFEST[field].length - 2)}`
      await expect(bind({ ...MANIFEST, [field]: undefined })).rejects.toThrow(field)
      await expect(bind({ ...MANIFEST, [field]: zero })).rejects.toThrow(field)
    },
  )
})

describe("a deploy target", () => {
  it("sets both inputs wherever it sets one, to values the deploy accepts", async () => {
    const targetsDir = join(REPO_ROOT, "targets")
    const targets = readdirSync(targetsDir)
      .filter((file) => file.endsWith(".json"))
      .map((file) => ({ file, ...JSON.parse(readFileSync(join(targetsDir, file), "utf8")) }))
      .filter(
        (target) =>
          "claimFpcNamePortalRecipient" in target || "claimFpcMigrationClaimDeadline" in target,
      )
    expect(targets.map((target) => target.file)).toContain("prod.json")
    for (const target of targets) {
      await expect(
        claimFpcNamePortalRecipient(target.claimFpcNamePortalRecipient),
        target.file,
      ).resolves.toBeDefined()
      expect(
        () => claimFpcMigrationClaimDeadline(target.claimFpcMigrationClaimDeadline),
        target.file,
      ).not.toThrow()
    }
  })
})

describe("run_contract_deployer.sh", () => {
  const script = join(
    REPO_ROOT,
    "packages/tooling/deployctl/bash/contracts/run_contract_deployer.sh",
  )
  let dir: string

  /** The script's preflight on a target with `knobs` beside the fields the script reads first. */
  const preflight = (knobs: Record<string, string>) => {
    const target = {
      target: "dev",
      environment: "dev",
      network: "testnet",
      ssmPrefix: "/obsidion/dev",
    }
    writeFileSync(join(dir, "target.json"), JSON.stringify({ ...target, ...knobs }))
    return spawnSync("bash", [script, "dev", "--preflight"], {
      env: {
        ...process.env,
        PATH: `${join(dir, "bin")}:${process.env.PATH}`,
        DEPLOY_TARGETS_DIR: join(dir, "targets"),
      },
      encoding: "utf8",
    })
  }

  beforeEach(() => {
    dir = scratchDir("run-contract-deployer-")
    // Stands in for the target resolver: writes the test's target where the script asked for it.
    stub(
      join(dir, "bin", "node"),
      `mkdir -p "$(dirname "$3")" && cp "${join(dir, "target.json")}" "$3"`,
    )
    // The script's first command past the gate is a pnpm build. This one reports what a deploy
    // would inherit, in the two variables bash expands, and stops the script before any credential.
    const inherited = "${CLAIM_FPC_NAME_PORTAL_RECIPIENT} ${CLAIM_FPC_MIGRATION_CLAIM_DEADLINE}"
    stub(join(dir, "bin", "pnpm"), `echo "deploy inherits ${inherited}" >&2\nexit 1`)
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it("passes a target's two inputs on to the deploy", () => {
    const result = preflight({
      claimFpcNamePortalRecipient: MAINNET_RECIPIENT,
      claimFpcMigrationClaimDeadline: MAINNET_DEADLINE,
    })
    expect(result.stderr).toContain(`deploy inherits ${MAINNET_RECIPIENT} ${MAINNET_DEADLINE}`)
  })

  it.each([
    ["no recipient", { claimFpcMigrationClaimDeadline: MAINNET_DEADLINE }],
    [
      "an L1 address as its recipient",
      {
        claimFpcNamePortalRecipient: `0x${"ab".repeat(20)}`,
        claimFpcMigrationClaimDeadline: MAINNET_DEADLINE,
      },
    ],
  ])("stops a target with %s before the deploy starts", (_what, knobs) => {
    const result = preflight(knobs)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("target dev needs claimFpcNamePortalRecipient")
    expect(result.stderr).not.toContain("deploy inherits")
  })

  it.each([
    ["no deadline", { claimFpcNamePortalRecipient: MAINNET_RECIPIENT }],
    [
      "a zero deadline",
      { claimFpcNamePortalRecipient: MAINNET_RECIPIENT, claimFpcMigrationClaimDeadline: "0" },
    ],
  ])("stops a target with %s before the deploy starts", (_what, knobs) => {
    const result = preflight(knobs)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("target dev needs claimFpcMigrationClaimDeadline")
    expect(result.stderr).not.toContain("deploy inherits")
  })
})
