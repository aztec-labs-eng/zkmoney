/**
 * fund-operator (U2) — wei-sizing + pre-fund gate unit tests, plus anvil funding flows. Requires an
 * external `anvil --odyssey` at ANVIL_RPC_URL — run via `test:scripts`.
 */

import { beforeAll, describe, expect, it } from "vitest"
import { type Address, type WalletClient, createWalletClient, http, parseEther } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { deployOxidePaymaster } from "@oxide/l1-contracts"

import {
  computeFundPlan,
  depositTarget,
  floatTarget,
  fundOperator,
  readFundingState,
  shortfall,
  stakeDelayFor,
  type FundTargets,
  type GateExpectations,
} from "../../scripts/fund-operator.js"
import { ENTRYPOINT } from "../../src/clients.js"
import {
  ANVIL_RPC_URL,
  CANONICAL_ENTRY_POINT,
  type HarnessClients,
  createHarnessClients,
  deployCanonicalEntryPoint,
} from "../harness/deployRegistrationSet.js"

const PER_OP = 1_000_000_000_000n // 1e12 wei — small so anvil funding math stays trivial

describe("fund-operator — wei sizing (pure)", () => {
  it("targets are exact bigint multiples of perOpMaxCost", () => {
    const t: FundTargets = {
      perOpMaxCost: 430_000_000_000_000_000n,
      depositOps: 7n,
      floatOps: 3n,
      stakeWei: 0n,
      unstakeDelaySec: 0,
    }
    expect(depositTarget(t)).toBe(430_000_000_000_000_000n * 7n)
    expect(floatTarget(t)).toBe(430_000_000_000_000_000n * 3n)
  })

  it("shortfall floors at zero and never goes negative", () => {
    expect(shortfall(3n, 10n)).toBe(7n)
    expect(shortfall(10n, 3n)).toBe(0n)
    expect(shortfall(10n, 10n)).toBe(0n)
  })

  it("a stake top-up uses max(current, target) delay so addStake never decreases it", () => {
    expect(stakeDelayFor(100, 50)).toBe(100)
    expect(stakeDelayFor(50, 100)).toBe(100)
    const plan = computeFundPlan(
      { deposit: 0n, stake: 5n, unstakeDelaySec: 100, bundlerBalance: 0n },
      { perOpMaxCost: 1n, depositOps: 0n, floatOps: 0n, stakeWei: 8n, unstakeDelaySec: 50 },
    )
    expect(plan.stakeShortfall).toBe(3n)
    expect(plan.stakeDelaySec).toBe(100)
  })
})

let clients: HarnessClients

beforeAll(async () => {
  clients = await createHarnessClients()
  await deployCanonicalEntryPoint(clients.deployerWallet, clients.publicClient)
}, 120_000)

const randomAddress = (): Address => privateKeyToAccount(generatePrivateKey()).address

/** A fresh unfunded paymaster (owner == the harness deployer) with signer/bundler baked in. */
async function freshPaymaster(signer: Address, bundler: Address): Promise<Address> {
  return deployOxidePaymaster(
    clients.deployerWallet,
    clients.publicClient,
    CANONICAL_ENTRY_POINT,
    signer,
    bundler,
  )
}

describe("fund-operator — report mode", () => {
  it("shows current 0 against every target on a fresh paymaster", async () => {
    const signer = randomAddress()
    const bundler = randomAddress()
    const paymaster = await freshPaymaster(signer, bundler)
    const targets: FundTargets = {
      perOpMaxCost: PER_OP,
      depositOps: 3n,
      floatOps: 2n,
      stakeWei: 5n * PER_OP,
      unstakeDelaySec: 100,
    }
    const expected: GateExpectations = { signer, bundler, owner: clients.accounts.deployer.address }

    const report = await fundOperator({
      publicClient: clients.publicClient,
      entryPoint: ENTRYPOINT,
      paymaster,
      targets,
      expected,
      execute: false,
    })

    expect(report.state.deposit).toBe(0n)
    expect(report.plan.depositShortfall).toBe(3n * PER_OP)
    expect(report.plan.floatShortfall).toBe(2n * PER_OP)
    expect(report.plan.stakeShortfall).toBe(5n * PER_OP)
    expect(report.gate.signerOk).toBe(true)
    expect(report.gate.bundlerOk).toBe(true)
    expect(report.gate.ownerOk).toBe(true)
    expect(report.actions).toHaveLength(0)
  })
})

describe("fund-operator — execute", () => {
  it("reaches every target then no-ops on a second run", async () => {
    const signer = randomAddress()
    const bundler = randomAddress()
    const paymaster = await freshPaymaster(signer, bundler)
    const targets: FundTargets = {
      perOpMaxCost: PER_OP,
      depositOps: 3n,
      floatOps: 2n,
      stakeWei: 5n * PER_OP,
      unstakeDelaySec: 100,
    }
    const expected: GateExpectations = { signer, bundler, owner: clients.accounts.deployer.address }

    const first = await fundOperator({
      publicClient: clients.publicClient,
      entryPoint: ENTRYPOINT,
      paymaster,
      targets,
      expected,
      execute: true,
      fundingWallet: clients.deployerWallet,
      fundingAddress: clients.accounts.deployer.address,
      ownerWallet: clients.deployerWallet,
    })
    expect(first.actions).toHaveLength(3)

    const state = await readFundingState(clients.publicClient, ENTRYPOINT, paymaster, bundler)
    expect(state.deposit).toBe(3n * PER_OP)
    expect(state.bundlerBalance).toBe(2n * PER_OP)
    expect(state.stake).toBe(5n * PER_OP)

    const second = await fundOperator({
      publicClient: clients.publicClient,
      entryPoint: ENTRYPOINT,
      paymaster,
      targets,
      expected,
      execute: true,
      fundingWallet: clients.deployerWallet,
      fundingAddress: clients.accounts.deployer.address,
      ownerWallet: clients.deployerWallet,
    })
    expect(second.actions).toHaveLength(0)
  })

  it("tops up stake with max(current, target) delay without reverting", async () => {
    const signer = randomAddress()
    const bundler = randomAddress()
    const paymaster = await freshPaymaster(signer, bundler)
    const expected: GateExpectations = { signer, bundler, owner: clients.accounts.deployer.address }
    const base = {
      publicClient: clients.publicClient,
      entryPoint: ENTRYPOINT,
      paymaster,
      expected,
      execute: true,
      ownerWallet: clients.deployerWallet,
    }

    await fundOperator({
      ...base,
      targets: {
        perOpMaxCost: PER_OP,
        depositOps: 0n,
        floatOps: 0n,
        stakeWei: 5n * PER_OP,
        unstakeDelaySec: 100,
      },
    })
    // A higher stake target with a LOWER delay must not revert (max keeps the on-chain delay).
    await fundOperator({
      ...base,
      targets: {
        perOpMaxCost: PER_OP,
        depositOps: 0n,
        floatOps: 0n,
        stakeWei: 8n * PER_OP,
        unstakeDelaySec: 50,
      },
    })

    const state = await readFundingState(clients.publicClient, ENTRYPOINT, paymaster, bundler)
    expect(state.stake).toBe(8n * PER_OP)
    expect(state.unstakeDelaySec).toBe(100)
  })
})

describe("fund-operator — pre-fund gate", () => {
  it("refuses when the on-chain signer does not match", async () => {
    const signer = randomAddress()
    const bundler = randomAddress()
    const paymaster = await freshPaymaster(signer, bundler)
    await expect(
      fundOperator({
        publicClient: clients.publicClient,
        entryPoint: ENTRYPOINT,
        paymaster,
        targets: {
          perOpMaxCost: PER_OP,
          depositOps: 1n,
          floatOps: 0n,
          stakeWei: 0n,
          unstakeDelaySec: 0,
        },
        expected: { signer: randomAddress(), bundler, owner: clients.accounts.deployer.address },
        execute: true,
        fundingWallet: clients.deployerWallet,
        fundingAddress: clients.accounts.deployer.address,
        ownerWallet: clients.deployerWallet,
      }),
    ).rejects.toThrow(/pre-fund gate failed[\s\S]*signer/)
  })

  it("refuses when ownership was not transferred to the gated owner", async () => {
    const signer = randomAddress()
    const bundler = randomAddress()
    const paymaster = await freshPaymaster(signer, bundler)
    await expect(
      fundOperator({
        publicClient: clients.publicClient,
        entryPoint: ENTRYPOINT,
        paymaster,
        targets: {
          perOpMaxCost: PER_OP,
          depositOps: 1n,
          floatOps: 0n,
          stakeWei: 0n,
          unstakeDelaySec: 0,
        },
        expected: { signer, bundler, owner: randomAddress() }, // gated owner never took ownership
        execute: true,
        fundingWallet: clients.deployerWallet,
        fundingAddress: clients.accounts.deployer.address,
        ownerWallet: clients.deployerWallet,
      }),
    ).rejects.toThrow(/gated owner/)
  })
})

describe("fund-operator — all-or-nothing source preflight", () => {
  it("aborts before the first broadcast when the funding wallet is short", async () => {
    const signer = randomAddress()
    const bundler = randomAddress()
    const paymaster = await freshPaymaster(signer, bundler)

    // A poor funding wallet that cannot cover a 1-ETH deposit target.
    const poor = privateKeyToAccount(generatePrivateKey())
    const poorWallet: WalletClient = createWalletClient({
      account: poor,
      chain: foundry,
      transport: http(ANVIL_RPC_URL),
    })
    const seed = await clients.deployerWallet.sendTransaction({
      to: poor.address,
      value: parseEther("0.001"),
    } as any)
    await clients.publicClient.waitForTransactionReceipt({ hash: seed })

    await expect(
      fundOperator({
        publicClient: clients.publicClient,
        entryPoint: ENTRYPOINT,
        paymaster,
        targets: {
          perOpMaxCost: parseEther("1"),
          depositOps: 1n,
          floatOps: 0n,
          stakeWei: 0n,
          unstakeDelaySec: 0,
        },
        expected: { signer, bundler, owner: clients.accounts.deployer.address },
        execute: true,
        fundingWallet: poorWallet,
        fundingAddress: poor.address,
        ownerWallet: clients.deployerWallet,
      }),
    ).rejects.toThrow(/short[\s\S]*aborting before any broadcast/)

    // Nothing was broadcast — the deposit is still zero.
    const state = await readFundingState(clients.publicClient, ENTRYPOINT, paymaster, bundler)
    expect(state.deposit).toBe(0n)
  })
})
