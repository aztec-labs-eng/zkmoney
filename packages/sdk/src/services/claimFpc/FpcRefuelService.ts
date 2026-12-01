/**
 * Permissionless ClaimFPC top-up: after a wallet's own L2 ops, check the FPC's fee-juice balance
 * and, below a threshold, consume one in-flight skim-funding message via the FPC's `refuel`
 * entrypoint. The FPC pays for the tx out of the claimed amount itself (`claim_and_end_setup`),
 * so this needs no user account, no signature, and no FPC balance.
 *
 * Everything is recoverable from chain + the FPC's own config: candidate messages come from the
 * canonical FeeJuicePortal's `DepositToAztecPublic` L1 logs filtered by recipient, whichever funder
 * sent them, and the claim secret is public (oxide's `PORTAL_CONSTANT_SECRET`, mirrored in
 * `config.claim_secret`). Losing a claim race to another wallet is the expected common case and
 * costs only local proving time — the duplicate message nullifier drops the tx before any fee is
 * charged.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { NO_WAIT } from "@aztec-labs/aztec.js/contracts"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { createLogger } from "@aztec-labs/foundation/log"
import type { PublicClient } from "viem"
import { ensureContractRegisteredInPXE } from "@obsidion/contracts"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { claimFpcRefuelFee } from "../../feePaymentMethod/claimFpc/claimFpcRefuel.js"
import { FpcRefuelDeposits, type RefuelCursor } from "./fpcRefuelDeposits.js"

const log = createLogger("wallet-sdk:fpc-refuel")

export type { RefuelCursor }

/** The FPC to top up: each portal generation's L1 funder deposits to its own. */
export interface FpcRefuelTarget {
  address: AztecAddress
  artifact: ContractArtifact
}

export interface FpcRefuelOptions {
  /** Fee-juice balance (wei) below which a refuel is attempted. */
  threshold: bigint
  /** The first L1 block a deposit to the FPC can be in; undefined when unknown. */
  scanFloor: () => Promise<bigint | undefined>
}

/** One refuel check of an FPC: its caller decides when, and how often, checks run. */
export class FpcRefuelService {
  private readonly threshold: bigint
  private readonly deposits: FpcRefuelDeposits

  constructor(
    private readonly wallet: ObsidionWallet,
    private readonly node: AztecNode,
    l1: PublicClient,
    options: FpcRefuelOptions,
  ) {
    this.threshold = options.threshold
    this.deposits = new FpcRefuelDeposits(l1, node, options.scanFloor)
  }

  /**
   * Below the threshold, scans from `cursor` and sends one claimable skim deposit's `refuel`,
   * without waiting for it. Returns the cursor the FPC's next check starts at, when it has one.
   */
  async refuel(fpc: FpcRefuelTarget, cursor?: RefuelCursor): Promise<RefuelCursor | undefined> {
    const balance = await this.feeJuiceBalance(fpc.address)
    if (balance >= this.threshold) return cursor
    log.info(`ClaimFPC fee juice ${balance} below ${this.threshold}, scanning for skim deposits`)

    const scan = await this.deposits.scan(fpc.address, () => this.claimSecret(fpc), cursor)
    const candidate = scan.deposit
    if (!candidate) {
      log.info("no claimable skim deposit in flight")
      return scan.cursor
    }

    await ensureContractRegisteredInPXE(this.wallet.pxe, this.wallet.node, fpc.address, () =>
      Promise.resolve(fpc.artifact),
    )
    const contract = Contract.at(fpc.address, fpc.artifact, this.wallet)
    const requested = await contract.methods.refuel!(
      candidate.amount,
      candidate.leafIndex,
    ).request()
    // Declare the FPC as feePayer (it set_as_fee_payer()s in-circuit) so no wallet default
    // payment method gets merged in — a NO_FROM entrypoint payload must stay a single call.
    const payload = new ExecutionPayload(
      requested.calls,
      requested.authWitnesses,
      requested.capsules,
      requested.extraHashedArgs,
      fpc.address,
    )
    await this.wallet.sendTx(payload, {
      from: NO_FROM,
      fee: claimFpcRefuelFee(),
      wait: NO_WAIT,
    })
    log.info(`refuel submitted: ${candidate.amount} fee juice (leaf ${candidate.leafIndex})`)
    return scan.cursor
  }

  private async feeJuiceBalance(owner: AztecAddress): Promise<bigint> {
    const { feeJuice } = await this.node.getProtocolContractAddresses()
    // Imported on use: the module parses the whole FeeJuice artifact when it loads.
    const { computeFeePayerBalanceStorageSlot } = await import(
      "@aztec-labs/protocol-contracts/fee-juice"
    )
    const slot = await computeFeePayerBalanceStorageSlot(owner)
    return (await this.node.getPublicStorageAt("latest", feeJuice, slot)).toBigInt()
  }

  private async claimSecret(fpc: FpcRefuelTarget): Promise<Fr> {
    const contract = Contract.at(fpc.address, fpc.artifact, this.wallet)
    // Utility read of public state; `from` only scopes note views, and this reads none.
    const sim = await contract.methods.get_config!().simulate({ from: NO_FROM })
    const config = sim.result as { claim_secret: bigint }
    return new Fr(config.claim_secret)
  }
}
