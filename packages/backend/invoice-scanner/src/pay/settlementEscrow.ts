/**
 * The exact-output escrow on L1 (`packages/contracts/l1/src/SettlementEscrow.sol`), for the funding
 * shape the plain withdrawal cannot serve: the funding token is not the transfer's source token, so
 * the payer's token has to be swapped into exactly the source amount on the way to the deposit
 * address. `Terms` is the escrow's address preimage; encoding it here byte for byte is what lets the
 * service name the counterfactual address before any code exists there.
 *
 * Off on the sandbox, where there is no Uniswap: `INVOICE_SCANNER_SETTLEMENT_ESCROW_FACTORY` unset
 * leaves this whole module unreached, and a mismatched funding token is refused by the plain leg.
 */

import {
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  type Hex,
  type PublicClient,
} from "viem"

import type { DepositInstruction } from "./payout.js"
import type { PaymentIntent } from "./intent.js"
import { fundingBaseUnits, FundingRefused } from "./funding.js"
import { toBaseUnits, type TokenRef } from "./token.js"

/** `SettlementEscrow.Terms`, field for field and in order. */
export interface SettlementTerms {
  payee: Hex
  outputToken: Hex
  exactOutput: bigint
  maxInput: bigint
  refundTo: Hex
  deadline: bigint
  relayerTip: bigint
  commitment: Hex
}

const TERMS_ABI = [
  {
    type: "tuple",
    name: "terms",
    components: [
      { name: "payee", type: "address" },
      { name: "outputToken", type: "address" },
      { name: "exactOutput", type: "uint256" },
      { name: "maxInput", type: "uint256" },
      { name: "refundTo", type: "address" },
      { name: "deadline", type: "uint64" },
      { name: "relayerTip", type: "uint256" },
      { name: "commitment", type: "bytes32" },
    ],
  },
] as const

const TERMS_PARAM = { ...TERMS_ABI[0], name: "_terms" } as const

const FACTORY_ABI = [
  {
    type: "function",
    name: "predictEscrowAddress",
    stateMutability: "view",
    inputs: [TERMS_PARAM],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "settle",
    stateMutability: "nonpayable",
    inputs: [TERMS_PARAM],
    outputs: [{ name: "escrow", type: "address" }],
  },
  {
    type: "function",
    name: "refund",
    stateMutability: "nonpayable",
    inputs: [TERMS_PARAM],
    outputs: [{ name: "escrow", type: "address" }],
  },
] as const

/** `abi.encode(terms)`: eight static words, the clone's immutable args. */
export function encodeTerms(terms: SettlementTerms): Hex {
  return encodeAbiParameters(TERMS_ABI, [terms])
}

export function termsHash(terms: SettlementTerms): Hex {
  return keccak256(encodeTerms(terms))
}

export interface SettlementTermsInput {
  intent: PaymentIntent
  deposit: DepositInstruction
  /** The L1 token Bridge is paid in, as `Terms.outputToken`. `TokenRef.address` is L2; this is not. */
  outputToken: { address: Hex; decimals: number }
  /** L1 address the unspent input returns to. */
  refundTo: Hex
  /** Funding-token base units the payer authorised, buffer included. */
  maxInput: bigint
  deadline: number
  relayerTip?: bigint
}

/**
 * The terms for one bank payout: Bridge's deposit address is the payee, its source amount is the
 * exact output, and the intent's commitment is the nonce. Nothing else decides where money goes.
 */
export function settlementTermsFor(input: SettlementTermsInput): SettlementTerms {
  const { deposit, intent } = input
  if (deposit.memo)
    throw new FundingRefused("deposit needs a memo, which a withdrawal cannot carry")
  const outputRef: TokenRef = { address: "", symbol: "", decimals: input.outputToken.decimals }
  const exactOutput = fundingBaseUnits(deposit.amount, outputRef)
  if (!Number.isInteger(input.deadline) || input.deadline <= 0) {
    throw new RangeError(`deadline must be unix seconds (got ${input.deadline})`)
  }
  if (input.maxInput <= 0n) throw new RangeError("maxInput must be positive")
  return {
    payee: deposit.toAddress as Hex,
    outputToken: input.outputToken.address,
    exactOutput,
    maxInput: input.maxInput,
    refundTo: input.refundTo,
    deadline: BigInt(input.deadline),
    relayerTip: input.relayerTip ?? 0n,
    commitment: intent.commitment.commitment as Hex,
  }
}

/** The invoiced total's own base units, for a caller sizing `maxInput` from a quote. */
export function exactOutputOf(intent: PaymentIntent, decimals: number): bigint {
  return BigInt(toBaseUnits(intent.amount, decimals))
}

export interface SettlementEscrowConfig {
  factory: Hex
  l1RpcUrl: string
}

/**
 * The factory as the service uses it: the address to fund, and the calldata to settle or refund,
 * for whoever holds an L1 key. Submitting is not done here; the operator EOA that absorbs the gas
 * is a deployment concern, like account-service's.
 */
export class SettlementEscrowFactory {
  constructor(private readonly client: PublicClient, readonly address: Hex) {}

  async predictEscrowAddress(terms: SettlementTerms): Promise<Hex> {
    const { data } = await this.client.call({
      to: this.address,
      data: encodeFunctionData({
        abi: FACTORY_ABI,
        functionName: "predictEscrowAddress",
        args: [terms],
      }),
    })
    if (!data) throw new Error(`factory ${this.address} answered predictEscrowAddress with no data`)
    return decodeFunctionResult({ abi: FACTORY_ABI, functionName: "predictEscrowAddress", data })
  }

  settleCalldata(terms: SettlementTerms): Hex {
    return encodeFunctionData({ abi: FACTORY_ABI, functionName: "settle", args: [terms] })
  }

  refundCalldata(terms: SettlementTerms): Hex {
    return encodeFunctionData({ abi: FACTORY_ABI, functionName: "refund", args: [terms] })
  }
}
