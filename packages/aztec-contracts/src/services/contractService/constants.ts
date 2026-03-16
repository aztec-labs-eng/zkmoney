import { ContractName } from "./types.js"

export const CONTRACT_SERVICE_VERSION = "0.7.0"
export const networks = ["testnet", "sandbox"]

export const DEFAULT_CONTRACTS = {
  twitterTLS: "twitter_tls",
  zkpEscrow: "zkpEscrow",
  payToEmail: "payToEmail",
  obsidionAccount: "obsidionAccount",
  webauthnModule: "webauthnModule",
  devModule: "devModule",
  ecdsaK256Module: "ecdsaK256Module",
  mpkJwtRecoveryModule: "mpkJwtRecoveryModule",
  autoShielder: "autoShielder",
  obsidionTokenBridge: "obsidionTokenBridge",
  emailRegistry: "emailRegistry",
  identityRegistry: "identityRegistry",
  WETH: "WETH",
  DAI: "DAI",
  USDC: "USDC",
  tokenDripper: "tokenDripper",
  sendToEmail: "sendToEmail",
  sponsorFPC: "sponsorFPC",
  fpcContract: "fpcContract",
  fpcUSDContract: "fpcUSDContract",
  fpcEURContract: "fpcEURContract",
  l1SendToEmail: "l1SendToEmail",
  l1TwitterTLS: "l1TwitterTLS",
  obsidionFPC: "obsidionFPC",
} as const

export const DEFAULT_CONTRACTS_NAME = [
  DEFAULT_CONTRACTS.zkpEscrow,
  DEFAULT_CONTRACTS.payToEmail,
  DEFAULT_CONTRACTS.obsidionAccount,
  DEFAULT_CONTRACTS.webauthnModule,
  DEFAULT_CONTRACTS.devModule,
  DEFAULT_CONTRACTS.ecdsaK256Module,
  DEFAULT_CONTRACTS.mpkJwtRecoveryModule,
  DEFAULT_CONTRACTS.autoShielder,
  DEFAULT_CONTRACTS.obsidionTokenBridge,
  DEFAULT_CONTRACTS.emailRegistry,
  DEFAULT_CONTRACTS.identityRegistry,
  DEFAULT_CONTRACTS.WETH,
  DEFAULT_CONTRACTS.sendToEmail,
  DEFAULT_CONTRACTS.DAI,
  DEFAULT_CONTRACTS.USDC,
  DEFAULT_CONTRACTS.tokenDripper,
  DEFAULT_CONTRACTS.sponsorFPC,
  DEFAULT_CONTRACTS.fpcContract,
  DEFAULT_CONTRACTS.fpcUSDContract,
  DEFAULT_CONTRACTS.fpcEURContract,
  DEFAULT_CONTRACTS.twitterTLS,
  DEFAULT_CONTRACTS.l1SendToEmail,
  DEFAULT_CONTRACTS.l1TwitterTLS,
  DEFAULT_CONTRACTS.obsidionFPC,
] as const

/**
 * FPC Payment Types - specifies which FPC contract to use for fee payments
 */
export enum FPCPaymentType {
  USDC = "USDC",
  EURC = "EURC",
  SPONSOR_FPC = "sponsorFPC",
  OBSIDION_FPC = "obsidionFPC",
}

// TODO: For the FPC, maybe we keep the names AppAttest and Quote, but they point to other functions.

/**
 * Maps FPC payment type to the corresponding contract name
 */
export function getFPCContractName(paymentType: FPCPaymentType): ContractName {
  switch (paymentType) {
    case FPCPaymentType.USDC:
      return DEFAULT_CONTRACTS.fpcUSDContract
    case FPCPaymentType.EURC:
      return DEFAULT_CONTRACTS.fpcEURContract
    case FPCPaymentType.SPONSOR_FPC:
      return DEFAULT_CONTRACTS.sponsorFPC
    case FPCPaymentType.OBSIDION_FPC:
      return DEFAULT_CONTRACTS.obsidionFPC
    default:
      throw new Error(`Unknown FPC payment type: ${paymentType}`)
  }
}
