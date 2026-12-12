/**
 * The card client over a plain account wallet, with no page and no session. A Node script (the end-to-end run) builds
 * it from an `ObsidionWallet`, its account and token service, and drives the same methods the screens call.
 */
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  CardVaultService,
  type CardVaultConfig,
  type CardVaultServiceDeps,
  type ObsidionWallet,
  type RegisteredTeeSigner,
  type TokenService,
} from "@obsidion/sdk"
import { CardClient, type CardClientConfig, type KycStep } from "./cardClient"

export interface NodeCardClientArgs {
  wallet: ObsidionWallet
  /** The account that controls the Vaults. It must be one of the wallet's accounts. */
  account: AztecAddress
  tokenService: TokenService
  /** The wallet's master secret: the Vault and recovery keys derive from it. */
  msk: Fr
  /** The enclave signer. Only `withdraw`, `complete_exit` and `repay` use it. */
  teeSigner?: RegisteredTeeSigner
  services: CardClientConfig
  vault: Omit<CardVaultConfig, "artifact"> & { artifact: ContractArtifact }
  /** Sends `amount` token base units from the account to `to`. The deposit is this transfer. */
  sendToken: CardVaultServiceDeps["sendToken"]
  fee?: CardVaultServiceDeps["fee"]
  onSent?: CardVaultServiceDeps["onSent"]
  kyc?: KycStep
  /** Unix seconds. */
  now: () => number
}

/** A KYC step with no proof: for a Card API whose KYC verifier takes any proof. The test verifier of the Card API takes the proof `ok`. */
export const noKyc: KycStep = { collect: async () => ({ kycProof: "" }) }

export function createCardClient(args: NodeCardClientArgs): CardClient {
  const vaults = new CardVaultService(args.wallet, {
    config: args.vault,
    account: args.account,
    tokenService: args.tokenService,
    teeSigner: args.teeSigner,
    sendToken: args.sendToken,
    fee: args.fee,
    onSent: args.onSent,
  })
  return new CardClient({
    config: args.services,
    msk: args.msk,
    account: args.account,
    vaults,
    now: args.now,
    kyc: args.kyc ?? noKyc,
  })
}
