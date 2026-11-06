/**
 * The Sky escrow rail on the running sandbox: an escrow position made the old way in (a direct
 * Stake burn, test-only) is listed, moved out through the engine, replayed on a fresh database,
 * and recovered when its route is made to revert. Needs `pnpm sandbox:up` with its Sky bridge; run
 * with `pnpm test:holdings`.
 */
import { afterAll, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import { catalogHoldings } from "@obsidion/front-core/holdings"
import type { YieldHolding } from "@obsidion/front-core/holdings"
import { deriveSkyEscrowSalts, selectMoveState, waitForMoveState } from "@obsidion/front-core/moves"
import type { MoveRecord } from "@obsidion/front-core/moves"
import {
  buildSkyEscrowMove,
  quoteSkyEscrowTip,
  quoteSkyReleaseTip,
  readExecutorSubsidy,
  readPlainWithdrawalFee,
  SkyRoute,
} from "@obsidion/sdk"
import { MockDaiUsdsAbi } from "@oxide/l1-contracts/abis/MockDaiUsds.js"
import { SkyWithdrawalExecutorAbi } from "@oxide/l1-contracts/abis/SkyWithdrawalExecutor.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { createWalletClient, erc20Abi, http, parseUnits } from "viem"
import { generatePrivateKey, mnemonicToAccount, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import type { Address, Hex } from "viem"
import { createAccount, L1_RPC_URL, recoveryAddress } from "../../scripts/holdings/account.js"
import { fundAccount, openMovesSession } from "../../scripts/holdings/session.js"
import type { Opened } from "../../scripts/holdings/session.js"

const MOVE_MS = 900_000
const REPLAY_MS = 600_000
const AMOUNT = parseUnits("20", 18)

type EscrowHolding = YieldHolding & {
  rail: "skyEscrow"
  escrow: NonNullable<YieldHolding["escrow"]>
}

/** The manifest without the engine's Sky holding, as production's is before D8: the escrow's is the one Sky line. */
const withoutEngineSky = (id: string) => !id.startsWith("fea-vault-sky-")
const open = (device?: string) => openMovesSession(alias, undefined, device, withoutEngineSky)

const alias = `escrow-${Date.now()}`
await createAccount(alias, false)
const first = await open()
const holding = ((): EscrowHolding => {
  const found = catalogHoldings(first.catalog).find(
    (h): h is EscrowHolding => h.rail === "skyEscrow" && h.kind === "yield" && !!h.escrow,
  )
  if (!found) {
    throw new Error("the sandbox deploys no Sky escrow: bring it up with OXIDE_SANDBOX_SKY=1")
  }
  return found
})()
const { featureId } = holding

/** The sandbox deployer owns the mock DAI/USDS converter; it also pays the recovery's gas. */
const owner = createWalletClient({
  account: mnemonicToAccount(ANVIL_TEST_MNEMONIC),
  chain: foundry,
  transport: http(L1_RPC_URL),
})

afterAll(() => setBroken(first, false))

/** The old way in, which the engine never offers: a burn of Main's DAI into a Stake escrow. */
async function burnIn(opened: Opened, amount: bigint): Promise<void> {
  const { session, main } = opened
  const { l1, stored } = session
  const factory = holding.escrow.factory as Address
  const dai = main.tuple.token as Address
  const executor = main.tuple.plainWithdrawalExecutor as Address
  const subsidy = await readExecutorSubsidy(l1, executor)
  const [release, withdrawalFee] = await Promise.all([
    quoteSkyReleaseTip(l1, subsidy, SkyRoute.Stake),
    readPlainWithdrawalFee(l1, EthAddress.fromString(executor)),
  ])
  const escrowFunding = amount - withdrawalFee - release.relayerTip
  const tip = await quoteSkyEscrowTip(
    l1,
    {
      skyEscrowFactory: factory,
      operationExecutor: main.tuple.operationExecutor as Address,
      dai,
      withdrawalSubsidy: subsidy,
    },
    { route: SkyRoute.Stake, escrowFunding, sender: factory },
  )
  const nonce = Fr.random().toString() as Hex
  const salts = deriveSkyEscrowSalts(Fr.fromString(stored.masterSecret), nonce)
  const recipientCommitment = (
    await computeRecipientCommitment(salts.recipient, session.account.getAddress())
  ).toString() as Hex
  const move = buildSkyEscrowMove({
    factory,
    dai,
    executor,
    withdrawalFee,
    broadcaster: main.tuple.l2Broadcaster!,
    route: SkyRoute.Stake,
    recipientCommitment,
    recovery: { salt: salts.recovery, account: recoveryAddress(stored) },
    nonce,
    escrowTip: tip.relayerTip,
    releaseTip: release.relayerTip,
  })
  const service = await session.tokenService(main)
  await session.serial(async () => {
    const sent = await service.exitToL1Private(EthAddress.fromString(move.escrow), String(amount), {
      userAccount: session.account,
      useRawAmount: true,
      proverTip: 0n,
      resolveSpendMetadata: await session.account.makeSpendMetadataResolver(),
      withdrawal: { tuple: main.tuple, l1, escrow: move.options },
    })
    await sent.txPromise
  })
}

/** Breaks or mends the DAI/USDS converter every escrow route runs through. */
async function setBroken(opened: Opened, broken: boolean): Promise<void> {
  const { l1 } = opened.session
  const daiUsds = await l1.readContract({
    address: holding.escrow.withdrawalExecutor as Address,
    abi: SkyWithdrawalExecutorAbi,
    functionName: "DAI_USDS",
  })
  const hash = await owner.writeContract({
    address: daiUsds,
    abi: MockDaiUsdsAbi,
    functionName: "setBroken",
    args: [broken],
  })
  await l1.waitForTransactionReceipt({ hash })
}

const escrowMoves = (opened: Opened): MoveRecord[] =>
  opened.moves.records.get().records.filter((m) => m.featureId === featureId)

/** The replayed escrow move `direction`, once a fresh device rebuilt it from its burn. */
async function replayed(opened: Opened, direction: "in" | "out"): Promise<MoveRecord> {
  let found: MoveRecord | undefined
  await vi.waitFor(
    () => {
      found = escrowMoves(opened).find(
        (m) => m.direction === direction && m.replayedFrom !== undefined,
      )
      expect(found).toBeDefined()
    },
    { timeout: REPLAY_MS, interval: 5_000 },
  )
  return found!
}

const daiBalance = (opened: Opened, at: Address) =>
  opened.session.l1.readContract({
    address: opened.main.tuple.token as Address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [at],
  })

describe("the Sky escrow rail", () => {
  it(
    "lists the escrow position, claims the old way in, and moves it out through the engine",
    async () => {
      const listed = first.moves.list().find((p) => p.featureId === featureId)
      expect(listed).toMatchObject({ kind: "yield", availability: "ready" })
      await fundAccount(first, AMOUNT)
      await burnIn(first, AMOUNT)
      await first.close()

      // A device opened after the burn replays it as an escrow move in, and claims its deposit.
      const device = await open(`in-${Date.now()}`)
      try {
        const added = await replayed(device, "in")
        expect(added).toMatchObject({
          rail: "skyEscrow",
          escrow: { factory: holding.escrow.factory },
        })
        await waitForMoveState(device.moves, added.id, "done", { ms: MOVE_MS })
        const { amount: shares } = await device.moves.balance(featureId)
        expect(shares).toBeGreaterThan(0n)

        await expect(device.moves.add(featureId, 1n)).rejects.toMatchObject({
          code: "holding.exitOnly",
        })
        const withdrawn = await device.moves.withdraw(featureId, shares)
        expect(withdrawn).toMatchObject({
          rail: "skyEscrow",
          escrow: { factory: holding.escrow.factory },
        })
        expect(device.moves.recoverable(withdrawn)).toBe(true)
        await waitForMoveState(device.moves, withdrawn.id, "done", { ms: MOVE_MS })
        const after = await device.moves.balance(featureId)
        expect(after.amount).toBe(0n)
        expect(after.base).toBeGreaterThan(0n)
      } finally {
        await device.close()
      }
    },
    3 * MOVE_MS,
  )

  it(
    "replays both escrow moves on a fresh database",
    async () => {
      const fresh = await open(`fresh-${Date.now()}`)
      try {
        await vi.waitFor(
          () => {
            expect(
              escrowMoves(fresh).map((m) => [
                m.direction,
                m.rail,
                m.phase,
                m.replayedFrom !== undefined,
              ]),
            ).toEqual([
              ["out", "skyEscrow", "claimed", true],
              ["in", "skyEscrow", "claimed", true],
            ])
          },
          { timeout: REPLAY_MS, interval: 5_000 },
        )
      } finally {
        await fresh.close()
      }
    },
    REPLAY_MS,
  )

  it(
    "recovers an escrow move whose route reverts, to an address the account names",
    async () => {
      await setBroken(first, true)
      const funded = await open(`funded-${Date.now()}`)
      try {
        await fundAccount(funded, AMOUNT)
        await burnIn(funded, AMOUNT)
      } finally {
        await funded.close()
      }
      const to = privateKeyToAccount(generatePrivateKey()).address
      const device = await open(`broken-${Date.now()}`)
      try {
        const stuck = await replayed(device, "in")
        expect(stuck.escrow).toBeDefined()
        // The release pays the escrow; its run reverts on the broken converter, so it keeps the DAI.
        await vi.waitFor(
          async () => expect(await daiBalance(device, stuck.escrow!.address)).toBeGreaterThan(0n),
          { timeout: MOVE_MS, interval: 5_000 },
        )
        const txHash = await device.moves.recover(featureId, stuck.id, to)
        expect(await daiBalance(device, to)).toBeGreaterThan(0n)
        expect(await daiBalance(device, stuck.escrow!.address)).toBe(0n)
        const recovered = escrowMoves(device).find((m) => m.id === stuck.id)!
        expect(recovered).toMatchObject({
          phase: "recovered",
          recoveredTo: to,
          l1: { recoveryTx: txHash },
        })
        expect(selectMoveState(recovered, undefined, Date.now())).toEqual({ kind: "recovered" })
        await expect(device.moves.recover(featureId, stuck.id, to)).rejects.toMatchObject({
          code: "move.noRecovery",
        })
      } finally {
        await device.close()
      }

      // A fresh database reads the recovery off the escrow's event, never a release off its code.
      const fresh = await open(`recovered-${Date.now()}`)
      try {
        await vi.waitFor(
          () => {
            const moves = escrowMoves(fresh).filter((m) => m.direction === "in")
            expect(
              moves.map((m) => [m.phase, m.recoveredTo, m.replayedFrom !== undefined]),
            ).toEqual([
              ["recovered", to, true],
              ["claimed", undefined, true],
            ])
          },
          { timeout: REPLAY_MS, interval: 5_000 },
        )
      } finally {
        await fresh.close()
      }
    },
    2 * MOVE_MS + 2 * REPLAY_MS,
  )
})
