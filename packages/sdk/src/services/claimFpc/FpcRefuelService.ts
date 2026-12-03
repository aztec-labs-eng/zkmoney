/**
 * Permissionless ClaimFPC top-up: consume one in-flight skim-funding message via the FPC's
 * `refuel` entrypoint. The FPC pays for the tx out of the claimed amount itself
 * (`claim_and_end_setup`), so this needs no user account, no signature, and no FPC balance.
 *
 * Everything is recoverable from chain + the FPC's own config (its claim secret and fee-per-gas):
 * its caller finds candidate messages in the canonical FeeJuicePortal's `DepositToAztecPublic` L1
 * logs filtered by recipient, whichever
 * funder sent them, and the claim secret is public (oxide's `PORTAL_CONSTANT_SECRET`, mirrored in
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
import { computeFeeJuiceMessageNullifier } from "@aztec-labs/stdlib/messaging"
import { siloNullifier } from "@aztec-labs/stdlib/hash"
import { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { GasFees } from "@aztec-labs/stdlib/gas"
import { createLogger } from "@aztec-labs/foundation/log"
import { ensureContractRegisteredInPXE } from "@obsidion/contracts"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { claimFpcRefuelFee } from "../../feePaymentMethod/claimFpc/claimFpcRefuel.js"

const log = createLogger("wallet-sdk:fpc-refuel")

/** The FPC to top up: each portal generation's L1 funder deposits to its own. */
export interface FpcRefuelTarget {
  address: AztecAddress
  artifact: ContractArtifact
}

/** A skim deposit `refuel` can consume. */
export interface RefuelDeposit {
  amount: bigint
  leafIndex: bigint
  /** What the claim's `refuel` send declares: the FPC's fee-per-gas, or the most the deposit can pay
   * when that is less (`claimFpcRefuelFees`). */
  maxFeesPerGas: GasFees
}

/** An FPC's refuel reads and its `refuel` send: its caller picks the deposit, and when. */
export class FpcRefuelService {
  constructor(
    private readonly wallet: ObsidionWallet,
    private readonly node: AztecNode,
  ) {}

  /** The FPC's fee-juice balance (wei) at the latest block. */
  async feeJuiceBalance(owner: AztecAddress): Promise<bigint> {
    const { feeJuice } = await this.node.getProtocolContractAddresses()
    // Imported on use: the module parses the whole FeeJuice artifact when it loads.
    const { computeFeePayerBalanceStorageSlot } = await import(
      "@aztec-labs/protocol-contracts/fee-juice"
    )
    const slot = await computeFeePayerBalanceStorageSlot(owner)
    return (await this.node.getPublicStorageAt("latest", feeJuice, slot)).toBigInt()
  }

  /**
   * What `refuel` needs from the FPC's config: the public secret its skim deposits hash to, and the
   * fee-per-gas it sponsors at, the most a refuel send declares.
   */
  async refuelConfig(fpc: FpcRefuelTarget): Promise<{ claimSecret: Fr; maxFeesPerGas: GasFees }> {
    const contract = Contract.at(fpc.address, fpc.artifact, this.wallet)
    // Utility read of public state; `from` only scopes note views, and this reads none.
    const sim = await contract.methods.get_config!().simulate({ from: NO_FROM })
    const config = sim.result as {
      claim_secret: bigint
      max_fee_per_da_gas: bigint
      max_fee_per_l2_gas: bigint
    }
    return {
      claimSecret: new Fr(config.claim_secret),
      maxFeesPerGas: new GasFees(config.max_fee_per_da_gas, config.max_fee_per_l2_gas),
    }
  }

  /**
   * The nullifiers the chain holds once the canonical FeeJuice consumes the deposits
   * `messageHashes` name: each message nullifier, siloed by FeeJuice, the consuming contract.
   */
  async claimNullifiers(secret: Fr, messageHashes: readonly Fr[]): Promise<Fr[]> {
    if (!messageHashes.length) return []
    const { feeJuice } = await this.node.getProtocolContractAddresses()
    return Promise.all(
      messageHashes.map(async (messageHash) =>
        siloNullifier(feeJuice, await computeFeeJuiceMessageNullifier(messageHash, secret)),
      ),
    )
  }

  /** Sends `deposit`'s `refuel` without waiting for it. */
  async refuel(fpc: FpcRefuelTarget, deposit: RefuelDeposit): Promise<void> {
    await ensureContractRegisteredInPXE(this.wallet.pxe, this.wallet.node, fpc.address, () =>
      Promise.resolve(fpc.artifact),
    )
    const contract = Contract.at(fpc.address, fpc.artifact, this.wallet)
    const requested = await contract.methods.refuel!(deposit.amount, deposit.leafIndex).request()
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
      fee: claimFpcRefuelFee(deposit.maxFeesPerGas),
      wait: NO_WAIT,
    })
    log.info(`refuel submitted: ${deposit.amount} fee juice (leaf ${deposit.leafIndex})`)
  }
}
