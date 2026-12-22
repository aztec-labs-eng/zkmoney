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

export interface FpcRefuelTarget {
  address: AztecAddress
  artifact: ContractArtifact
}

export interface RefuelDeposit {
  amount: bigint
  leafIndex: bigint
  maxFeesPerGas: GasFees
}

export class FpcRefuelService {
  constructor(
    private readonly wallet: ObsidionWallet,
    private readonly node: AztecNode,
  ) {}

  async feeJuiceBalance(owner: AztecAddress): Promise<bigint> {
    const { feeJuice } = await this.node.getProtocolContractAddresses()
    const { computeFeePayerBalanceStorageSlot } = await import(
      "@aztec-labs/protocol-contracts/fee-juice"
    )
    const slot = await computeFeePayerBalanceStorageSlot(owner)
    return (await this.node.getPublicStorageAt("latest", feeJuice, slot)).toBigInt()
  }

  async refuelConfig(fpc: FpcRefuelTarget): Promise<{ claimSecret: Fr; maxFeesPerGas: GasFees }> {
    const contract = Contract.at(fpc.address, fpc.artifact, this.wallet)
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

  async claimNullifiers(secret: Fr, messageHashes: readonly Fr[]): Promise<Fr[]> {
    if (!messageHashes.length) return []
    const { feeJuice } = await this.node.getProtocolContractAddresses()
    return Promise.all(
      messageHashes.map(async (messageHash) =>
        siloNullifier(feeJuice, await computeFeeJuiceMessageNullifier(messageHash, secret)),
      ),
    )
  }

  async refuel(fpc: FpcRefuelTarget, deposit: RefuelDeposit): Promise<void> {
    await ensureContractRegisteredInPXE(this.wallet.pxe, this.wallet.node, fpc.address, () =>
      Promise.resolve(fpc.artifact),
    )
    const contract = Contract.at(fpc.address, fpc.artifact, this.wallet)
    const requested = await contract.methods.refuel!(deposit.amount, deposit.leafIndex).request()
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
