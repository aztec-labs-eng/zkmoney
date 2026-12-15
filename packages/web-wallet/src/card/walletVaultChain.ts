/**
 * `VaultChain` over the wallet session: the account's passkey signer, the page's PXE and node. The
 * Vault artifact loads on demand, so the card code adds nothing to the page until the card tab
 * opens. Each Vault call rides the ClaimFPC "registered" rail, as registration's broadcast does:
 * the account signs one batch, and the FPC pays its fee. Funding uses the wallet's sponsored token
 * send, the same path as a payment.
 *
 * Not proven on a sandbox: the rail's policy must admit the Vault's calls.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import { WalletError } from "@obsidion/core/errors"
import { latestChainSeconds, type ClaimSponsorDeps } from "@obsidion/front-core"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  RAIL_REGISTERED,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { VaultArg, VaultChain, VaultMethod } from "./vaultClient"

/** The signed-in account's wallet, contracts and token, once the session has unlocked them. */
/** The position of the address argument of each call that takes one; other text arguments are fields. */
const ADDRESS_ARGS: Partial<Record<VaultMethod, number>> = {
  set_controller: 0,
  recover: 0,
  set_signer_registry: 0,
}

export interface VaultKit {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
}

export interface WalletVaultChainDeps {
  session: ClaimSponsorDeps["session"]
  kit(): Promise<VaultKit>
  /** The compiled Vault contract. */
  loadArtifact(): Promise<ContractArtifact>
  /** The wallet's sponsored token transfer to an address, by raw amount. */
  sendTokens(to: AztecAddress, rawAmount: bigint): Promise<{ txHash: string }>
}

export function createWalletVaultChain(deps: WalletVaultChainDeps): VaultChain {
  const { session } = deps

  /** One sponsored batch of the interaction's calls; resolves with the tx hash once mined. */
  async function sendSponsored(
    interaction: { request(): Promise<{ calls: unknown[] }> },
    scopes: AztecAddress[],
  ): Promise<string> {
    const { wallet, account, contractService } = await deps.kit()
    const address = account.getAddress()
    const sponsor = await session.page.sponsors.context(
      { session, wallet, account, contractService },
      RAIL_REGISTERED,
    )
    const { fpcAddress, fpcArtifact, railId, policy, subscribe } = sponsor
    const innerCalls = (await interaction.request()).calls as never[]
    const common = {
      fpcAddress,
      fpcArtifact,
      railId,
      policy,
      user: address,
      innerCalls,
      classWitnesses: [],
    }
    const payload = subscribe
      ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
      : await buildClaimSponsorPayload(common)
    const { receipt } = await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: address,
      additionalScopes: [address, ...scopes],
      fee: claimFpcSponsoredFee(policy, innerCalls),
    })
    return receipt.txHash.toString()
  }

  return {
    async l2Time() {
      return latestChainSeconds((await deps.kit()).wallet.node)
    },
    async deployVault(args) {
      const { wallet, account } = await deps.kit()
      const artifact = await deps.loadArtifact()
      const { publicKeys } = await deriveKeys(args.secretKey)
      const deploy = Contract.deploy(
        wallet,
        artifact,
        [
          args.authKeyHash,
          args.recoveryHash,
          args.controllerSalt,
          args.cardSalt,
          { per_txn: args.caps.perTxn, per_day: args.caps.perDay },
          AztecAddress.fromStringUnsafe(args.wiring.token),
          AztecAddress.fromStringUnsafe(args.wiring.batcher),
          AztecAddress.fromStringUnsafe(args.wiring.signerRegistry),
          {
            request_window: BigInt(args.wiring.delays.requestWindow),
            user_change: BigInt(args.wiring.delays.userChange),
            exit: BigInt(args.wiring.delays.exit),
            auth_expiry: BigInt(args.wiring.delays.authExpiry),
            registry_min_age: BigInt(args.wiring.delays.registryMinAge),
          },
        ],
        undefined,
        { salt: args.salt, publicKeys, deployer: account.getAddress() },
      )
      // The private constructor needs the Vault's keys in the PXE before it runs.
      const instance = await deploy.getInstance()
      await wallet.registerContract(instance, artifact, args.secretKey)
      const txHash = await sendSponsored(deploy, [instance.address])
      return { address: instance.address.toString(), txHash }
    },
    async controllerIndex(vault: string) {
      const { wallet, account } = await deps.kit()
      const artifact = await deps.loadArtifact()
      const contract = Contract.at(AztecAddress.fromStringUnsafe(vault), artifact, wallet)
      const read = async (method: string, ...args: unknown[]) =>
        (await contract.methods[method]!(...args).simulate({ from: account.getAddress() }))
          .result as bigint
      const [count, now] = [Number(await read("list_count", 1n)), await this.l2Time()]
      // The last entry that has taken effect: `effective_at <= now - 1`.
      let current = 0
      for (let i = 0; i < count; i++) {
        const entry = (await read("list_entry", 1n, BigInt(i))) as unknown as {
          effective_at: bigint
        }
        if (Number(entry.effective_at) <= now - 1) current = i
      }
      return current
    },
    async callVault(vault: string, method: VaultMethod, args: VaultArg[]) {
      const { wallet } = await deps.kit()
      const artifact = await deps.loadArtifact()
      const vaultAddress = AztecAddress.fromStringUnsafe(vault)
      const contract = Contract.at(vaultAddress, artifact, wallet)
      const fn = contract.methods[method]
      // The ABI wants addresses and fields as typed values; the client passes hex text.
      const typed = args.map((arg, i) =>
        typeof arg !== "string"
          ? arg
          : ADDRESS_ARGS[method] === i
          ? AztecAddress.fromStringUnsafe(arg)
          : Fr.fromString(arg),
      )
      if (!fn)
        throw new WalletError("card.notReady", `The Vault contract has no function ${method}`)
      return { txHash: await sendSponsored(fn(...typed), [vaultAddress]) }
    },
    transferToVault: (vault, amount) =>
      deps.sendTokens(AztecAddress.fromStringUnsafe(vault), amount),
  }
}
