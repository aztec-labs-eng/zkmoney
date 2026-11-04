/**
 * The `sky` vault position against Sky savings' escrow path: both fill the same savings bridge, the
 * vault route costs no more, and the position's balance is the savings position. Needs
 * `pnpm sandbox:up`; run with `pnpm test:positions`.
 */
import { afterAll, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  buildSavingsMove,
  deploymentPositions,
  deriveSkyEscrowSalts,
  quoteSavingsMove,
  readSavingsPrice,
  savingsValue,
  waitForMoveState,
} from "@obsidion/front-core/positions"
import { ContractService, registerBroadcaster } from "@obsidion/sdk"
import { OxidePortalAbi } from "@oxide/l1-contracts"
import { parseUnits } from "viem"
import type { Address, Hex } from "viem"
import { createAccount, recoveryAddress } from "../../scripts/positions/account.js"
import { fundAccount, openPositionsSession } from "../../scripts/positions/session.js"
import { vaultFeatureId } from "../../scripts/positions/vaultRows.js"

const MOVE_MS = 900_000
const AMOUNT = parseUnits("50", 18)
const SHARE = 10n ** 18n

const alias = `parity-${Date.now()}`
await createAccount(alias, false)
const opened = await openPositionsSession(alias)
const { session, positions, deployment, main } = opened
const masterSecret = Fr.fromString(session.stored.masterSecret)

afterAll(() => opened.close())

/** Sky savings over the pinned Main, as the web wallet composes it. */
function skySavings() {
  const found = deploymentPositions(deployment, main).find((p) => p.kind === "sky")
  if (found?.kind !== "sky") throw new Error("the sandbox deployment has no Sky savings")
  return { ...found.sky, deployments: { ...found.sky.deployments, main: main.tuple } }
}

function bridgeAt(portal: string) {
  const bridge = deployment.bridges.find((b) => b.portal.toLowerCase() === portal.toLowerCase())
  if (!bridge) throw new Error(`the deployment has no bridge at ${portal}`)
  return bridge
}

/** Moves `amount` of Main's DAI into Sky savings through its escrow, and claims the shares. */
async function escrowMove(amount: bigint) {
  const { deployments, factory } = skySavings()
  const quote = await quoteSavingsMove({ client: session.l1, deployments, factory }, "in", amount)
  const build = await buildSavingsMove(
    {
      broadcaster: await registerBroadcaster(
        session.wallet,
        ContractService.getInstance(),
        main.tuple.l2Broadcaster!,
      ),
      deployments,
      factory,
      masterSecret,
      recipient: session.account.getAddress(),
      recoveryAccount: recoveryAddress(session.stored),
    },
    quote,
  )
  const fromBlock = await session.l1.getBlockNumber()
  const service = await session.tokenService(main)
  await session.serial(async () => {
    const sent = await service.exitToL1Private(build.escrowOptions.escrow, String(amount), {
      userAccount: session.account,
      useRawAmount: true,
      proverTip: 0n,
      resolveSpendMetadata: await session.account.makeSpendMetadataResolver(),
      withdrawal: { tuple: main.tuple, l1: session.l1, escrow: build.escrowOptions },
    })
    await sent.txPromise
  })
  const deposit = await vi.waitFor(
    async () => {
      await session.advance()
      const [log] = await session.l1.getContractEvents({
        address: deployments.savings.portal as Address,
        abi: OxidePortalAbi,
        eventName: "Deposit",
        args: { recipientCommitment: build.recipientCommitment },
        fromBlock,
      })
      if (!log) throw new Error(`escrow ${build.escrow} has not deposited yet`)
      return log.args
    },
    { timeout: MOVE_MS, interval: 10_000 },
  )
  await opened.account.claim(bridgeAt(deployments.savings.portal), {
    inboxIndex: deposit.index!,
    amount: deposit.amount!,
    messageKey: deposit.key! as Hex,
    secret: deriveSkyEscrowSalts(masterSecret, build.nonce).recipient,
  })
  return { quote, shares: deposit.amount! }
}

it(
  "fills the escrow path's savings bridge, for no more than its fees, and reads as its position",
  async () => {
    const sky = vaultFeatureId(deployment, "sky")
    await fundAccount(opened, 2n * AMOUNT)
    const savings = await session.tokenService(bridgeAt(skySavings().deployments.savings.portal))

    const escrow = await escrowMove(AMOUNT)
    expect(await savings.getBalance()).toBe(escrow.shares)

    const added = await positions.add(sky, AMOUNT)
    await waitForMoveState(positions, added.id, "done", { ms: MOVE_MS })
    const held = await savings.getBalance()
    expect(held - escrow.shares).toBeGreaterThanOrEqual(added.quote!.minOut)
    expect(added.quote!.relayerTip).toBeLessThanOrEqual(escrow.quote.fee)
    expect(held - escrow.shares).toBeGreaterThanOrEqual(escrow.shares)

    const balance = await positions.balance(sky)
    expect(balance.shares).toBe(held)
    // The savings position prices through one share, so it may round below the vault by a wei a share.
    const { sharePrice } = await readSavingsPrice(session.l1, balance.vault)
    const value = savingsValue(held, sharePrice)
    expect(balance.assets - value).toBeGreaterThanOrEqual(0n)
    expect(balance.assets - value).toBeLessThanOrEqual(held / SHARE + 1n)
  },
  3 * MOVE_MS,
)
