import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { Hex } from "viem"
import { diagnosticText, WalletError } from "@obsidion/core/errors"
import type { RegistrationSchedule } from "@obsidion/core/types"
import {
  type ContractService,
  assertGoldenTicketLinkUnspent,
  assertGoldenTicketNoteSettled,
  decodePaylinkInline,
  finishGoldenTicketWitness,
  prepareGoldenTicketWitness,
  type ObsidionWallet,
  type PreparedGoldenTicketWitness,
} from "@obsidion/sdk"
import {
  type AccountServiceClient,
  accountServiceRefusal,
  bestEffort,
  type Chain,
  deriveBootstrapKey,
  type GoldenTicketProver,
  type TicketDevice,
} from "@obsidion/front-core/headless"
import { rememberTicketSpent } from "../paylink/ticketSpent"

export type GoldenTicketOutcome =
  | "created"
  | "repeat"
  | "unavailable"
  | "below_threshold"
  | "cannot_cover"

export interface GoldenTicketRedeemed {
  status: GoldenTicketOutcome
  amount?: bigint
}

export const PREPARED_ROOT_MAX_AGE_BLOCKS = 100

export function createPreparedTicket(prover: GoldenTicketProver) {
  let prepared:
    | { wallet: ObsidionWallet; fragment: string; witness: Promise<PreparedGoldenTicketWitness> }
    | undefined
  const holds = (wallet: ObsidionWallet, fragment: string) =>
    prepared?.wallet === wallet && prepared.fragment === fragment
  return {
    prover,
    holds,
    read(chain: Chain, fragment: string): Promise<PreparedGoldenTicketWitness> {
      if (!prepared || !holds(chain.wallet, fragment)) {
        const witness = (async () =>
          prepareGoldenTicketWitness(chain, decodePaylinkInline(fragment)))()
        prepared = { wallet: chain.wallet, fragment, witness }
        witness.catch(() => {
          if (prepared?.witness === witness) prepared = undefined
        })
      }
      return prepared.witness
    },
    forget(wallet: ObsidionWallet, fragment: string): void {
      if (holds(wallet, fragment)) prepared = undefined
    },
  }
}

export type PreparedTicket = ReturnType<typeof createPreparedTicket>

export function prewarmGoldenTicket(
  prepared: PreparedTicket,
  chain: Chain,
  fragment: string,
): void {
  void bestEffort("prover.unwarmed", prepared.prover.warm())
  void bestEffort("unknown", prepared.read(chain, fragment))
}

async function redeemableWitness(
  prepared: PreparedTicket,
  chain: Chain,
  fragment: string,
  head: number,
): Promise<{ witness: PreparedGoldenTicketWitness; settled: Promise<void> }> {
  const early = prepared.holds(chain.wallet, fragment)
  const reuse = await bestEffort("unknown", prepared.read(chain, fragment))
  const age = reuse ? head - reuse.blockNumber : -1
  if (reuse && age >= 0 && age <= PREPARED_ROOT_MAX_AGE_BLOCKS) {
    const settled = early
      ? assertGoldenTicketNoteSettled(chain, decodePaylinkInline(fragment), reuse)
      : Promise.resolve()
    void bestEffort("unknown", settled)
    return { witness: reuse, settled }
  }
  prepared.forget(chain.wallet, fragment)
  return { witness: await prepared.read(chain, fragment), settled: Promise.resolve() }
}

export async function redeemGoldenTicketForLink(args: {
  wallet: ObsidionWallet
  contractService: ContractService
  accountService: AccountServiceClient
  secretKey: Fr
  fragment: string
  device: TicketDevice
  prepared: PreparedTicket
  covers?: (
    amount: bigint,
    advertised: RegistrationSchedule | undefined,
  ) => Promise<boolean> | boolean
  onProving?: () => void
}): Promise<GoldenTicketRedeemed> {
  const [info, head] = await Promise.all([
    args.accountService.domainInfo(),
    args.wallet.node.getBlockNumber().then(Number),
  ])
  if (!info.goldenTicket) return { status: "unavailable" }
  const threshold = BigInt(info.goldenTicket.threshold)
  const advertised = info.goldenTicket.schedule
    ? {
        fee: BigInt(info.goldenTicket.schedule.fee),
        min: BigInt(info.goldenTicket.schedule.minDeposit),
      }
    : undefined
  const ownerHex = deriveBootstrapKey(args.secretKey).address.toLowerCase() as Hex
  const { prepared, wallet, contractService, fragment } = args
  const { witness, settled } = await redeemableWitness(
    prepared,
    { wallet, contractService },
    fragment,
    head,
  )
  const ticket = finishGoldenTicketWitness(witness, {
    threshold,
    owner: EthAddress.fromString(ownerHex),
  })
  const amount = ticket.amount
  if (amount < threshold) return { status: "below_threshold", amount }
  if (args.covers && !(await args.covers(amount, advertised)))
    return { status: "cannot_cover", amount }
  args.onProving?.()
  try {
    const { proof } = await prepared.prover.prove(ticket.inputs).catch((err: unknown) => {
      throw ticketUnproven(err)
    })
    await settled
    await assertGoldenTicketLinkUnspent({ wallet, contractService }, decodePaylinkInline(fragment))
    const { status } = await args.accountService.redeemGoldenTicket({
      proof: `0x${Buffer.from(proof).toString("hex")}`,
      root: ticket.publicInputs.root.toString() as Hex,
      blockNumber: ticket.publicInputs.blockNumber,
      nullifier: ticket.nullifier.toString() as Hex,
      owner: ownerHex,
      classIds: ticket.publicInputs.classIds.map(String) as [Hex, Hex],
    })
    return { status, amount }
  } catch (err) {
    prepared.forget(wallet, fragment)
    if (ticketsPaused(err)) return { status: "unavailable", amount }
    if (accountServiceRefusal(err)?.error?.includes("ticket_spent"))
      void bestEffort("unknown", rememberTicketSpent(args.device, args.fragment))
    throw err
  }
}

const TICKET_ASSERTS = [
  "escrow class is not a paylink",
  "paylink note is not under the root",
  "paylink amount below threshold",
  "paylink token mismatch",
] as const

function ticketUnproven(err: unknown): unknown {
  const text = diagnosticText(err)
  const assert =
    TICKET_ASSERTS.find((name) => text.includes(name)) ??
    (/^Assertion failed\b/.test(text) ? "unnamed" : undefined)
  if (assert === undefined) return err
  return new WalletError("registration.ticketUnproven", undefined, { cause: err, data: { assert } })
}

const ticketsPaused = (err: unknown): boolean => {
  const refusal = accountServiceRefusal(err)
  return Number(refusal?.status) === 503 && refusal?.error === "ticket_paused"
}
