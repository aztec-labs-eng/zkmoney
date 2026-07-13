/**
 * verify-bootstrap (U3) against a local anvil registration set. Requires an external `anvil --odyssey`
 * at ANVIL_RPC_URL — run via `test:scripts`.
 */

import { beforeAll, describe, expect, it } from "vitest"
import { type Address, parseEther } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"

import {
  allPassed,
  runBootstrapChecks,
  type CheckRow,
  type VerifyInputs,
} from "../../scripts/verify-bootstrap.js"
import { ENTRYPOINT } from "../../src/clients.js"
import {
  type HarnessClients,
  type RegistrationSet,
  createHarnessClients,
  deployRegistrationSet,
} from "../harness/deployRegistrationSet.js"

let clients: HarnessClients
let set: RegistrationSet

beforeAll(async () => {
  clients = await createHarnessClients()
  set = await deployRegistrationSet({
    deployerWallet: clients.deployerWallet,
    publicClient: clients.publicClient,
    sponsor: clients.accounts.sponsor.address,
    bundler: clients.accounts.bundler.address,
    domainOwner: clients.accounts.domainOwner.address,
  })
}, 120_000)

const randomAddress = (): Address => privateKeyToAccount(generatePrivateKey()).address

/** The all-correct inputs for the deployed set; individual tests override one field to tamper. */
function baseInputs(over: Partial<VerifyInputs> = {}): VerifyInputs {
  return {
    publicClient: clients.publicClient,
    entryPoint: ENTRYPOINT,
    paymaster: set.paymaster,
    registry: set.registry,
    signer: clients.accounts.sponsor.address,
    bundler: clients.accounts.bundler.address,
    domainOwner: clients.accounts.domainOwner.address,
    owner: clients.accounts.deployer.address,
    funding: null,
    ...over,
  }
}

const row = (rows: CheckRow[], name: string): CheckRow => rows.find((r) => r.name === name)!

describe("verify-bootstrap — all pass", () => {
  it("every row passes on a correctly deployed stack (funding skipped)", async () => {
    const rows = await runBootstrapChecks(baseInputs())
    expect(allPassed(rows)).toBe(true)
    for (const name of [
      "p256",
      "paymaster-signer",
      "bundler-allowlisted",
      "registry-domainOwner",
      "paymaster-owner",
    ]) {
      expect(row(rows, name).pass).toBe(true)
    }
  })

  it("passes funding rows when the deposit clears the minimum", async () => {
    const rows = await runBootstrapChecks(
      baseInputs({ funding: { minDeposit: parseEther("0.5"), minFloat: 0n, minStake: 0n } }),
    )
    expect(allPassed(rows)).toBe(true)
    expect(row(rows, "deposit").pass).toBe(true)
  })
})

describe("verify-bootstrap — tampered preconditions flip a row and fail overall", () => {
  it("bundler not allowlisted", async () => {
    const rows = await runBootstrapChecks(baseInputs({ bundler: randomAddress() }))
    expect(row(rows, "bundler-allowlisted").pass).toBe(false)
    expect(allPassed(rows)).toBe(false)
  })

  it("signer mismatch", async () => {
    const rows = await runBootstrapChecks(baseInputs({ signer: randomAddress() }))
    expect(row(rows, "paymaster-signer").pass).toBe(false)
    expect(allPassed(rows)).toBe(false)
  })

  it("registry domainOwner mismatch (wrong-env / handshake wiring)", async () => {
    const rows = await runBootstrapChecks(baseInputs({ domainOwner: randomAddress() }))
    expect(row(rows, "registry-domainOwner").pass).toBe(false)
    expect(allPassed(rows)).toBe(false)
  })

  it("paymaster owner mismatch", async () => {
    const rows = await runBootstrapChecks(baseInputs({ owner: randomAddress() }))
    expect(row(rows, "paymaster-owner").pass).toBe(false)
    expect(allPassed(rows)).toBe(false)
  })

  it("deposit below threshold", async () => {
    const rows = await runBootstrapChecks(
      baseInputs({ funding: { minDeposit: parseEther("2"), minFloat: 0n, minStake: 0n } }),
    )
    expect(row(rows, "deposit").pass).toBe(false)
    expect(allPassed(rows)).toBe(false)
  })
})
