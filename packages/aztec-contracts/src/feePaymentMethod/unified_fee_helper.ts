import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { GasSettings } from "@aztec/stdlib/gas"
import { BaseWallet } from "@aztec/wallet-sdk/base-wallet"
import { AppAttestFeePaymentMethod } from "./app_attest_fee_payment_method.js"
import { QuoteFPCFeePaymentMethod } from "./quote_fee_payment_method.js"
import { ZKAppAttestFeePaymentMethod } from "./zk_app_attest_fee_payment_method.js"

interface SponsorFlowResponse {
  flow: "sponsor"
  signature: string
  validUntil: number
  txIndex: number
  userIdHash: string
  maxFee: string
}

interface SponsorZKFlowResponse {
  flow: "sponsor_zk"
  /** Cert chain verification key as hex-encoded Field array. */
  certChainVkey: string[]
  /** Cert chain proof as hex-encoded Field array. */
  certChainProof: string[]
  /** Grumpkin public key X coordinate (hex-encoded Field). */
  grumpkinPkX: string
  /** Grumpkin public key Y coordinate (hex-encoded Field). */
  grumpkinPkY: string
  /** 64-byte Schnorr signature (base64). */
  signature: string
  validUntil: number
  txIndex: number
  userIdHash: string
  maxFee: string
}

interface QuoteFlowResponse {
  flow: "quote"
  acceptedAsset: string
  fjAmount: string
  aaPaymentAmount: string
  validUntil: number
  signature: string
  operatorAddress: string
}

type UnifiedFeeResponse = SponsorFlowResponse | SponsorZKFlowResponse | QuoteFlowResponse

export interface CreatePaymentMethodParams {
  response: UnifiedFeeResponse
  fpcAddress: AztecAddress
  gasSettings: GasSettings
  /** Needed for quote flow (msg_sender). */
  sender: AztecAddress
  /** Needed for quote flow (auth witnesses). */
  wallet: BaseWallet
}

/**
 * Build the correct FeePaymentMethod from a unified fee response.
 * The caller never needs to branch on flow type.
 */
export function createPaymentMethodFromResponse(
  params: CreatePaymentMethodParams,
): FeePaymentMethod {
  const { response, fpcAddress, gasSettings, sender, wallet } = params

  if (response.flow === "sponsor") {
    const signatureBytes = Array.from(Buffer.from(response.signature, "base64"))
    const maxFee = BigInt(response.maxFee)
    const userIdHash = Fr.fromHexString(response.userIdHash)
    return new AppAttestFeePaymentMethod(
      fpcAddress,
      gasSettings,
      signatureBytes,
      response.validUntil,
      response.txIndex,
      userIdHash,
      maxFee,
    )
  }

  if (response.flow === "sponsor_zk") {
    const certChainVkey = response.certChainVkey.map((hex) => Fr.fromHexString(hex))
    const certChainProof = response.certChainProof.map((hex) => Fr.fromHexString(hex))
    const grumpkinPkX = Fr.fromHexString(response.grumpkinPkX)
    const grumpkinPkY = Fr.fromHexString(response.grumpkinPkY)
    const signatureBytes = Array.from(Buffer.from(response.signature, "base64"))
    const maxFee = BigInt(response.maxFee)
    const userIdHash = Fr.fromHexString(response.userIdHash)
    return new ZKAppAttestFeePaymentMethod(
      fpcAddress,
      gasSettings,
      certChainVkey,
      certChainProof,
      grumpkinPkX,
      grumpkinPkY,
      signatureBytes,
      response.validUntil,
      response.txIndex,
      userIdHash,
      maxFee,
    )
  }

  // Quote flow
  const sigBytes = Buffer.from(response.signature, "hex")
  const quoteSig = Array.from(sigBytes)
  const operatorAddress = AztecAddress.fromString(response.operatorAddress)
  const acceptedAsset = AztecAddress.fromString(response.acceptedAsset)
  const aaPaymentAmount = BigInt(response.aaPaymentAmount)
  const validUntil = BigInt(response.validUntil)

  return new QuoteFPCFeePaymentMethod(
    fpcAddress,
    operatorAddress,
    acceptedAsset,
    sender,
    wallet,
    gasSettings,
    aaPaymentAmount,
    validUntil,
    quoteSig,
  )
}
