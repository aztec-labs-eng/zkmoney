// A withdrawal's recipient before it is paid: the address its ENS name points to, its screening,
// and its use of Ethereum.
import type { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  ensAddresses,
  ensNameOf,
  l1AddressActivities,
  passThroughScreener,
  PredicateScreeningService,
  resolvePredicateConfig,
  screenings,
  type AddressScreener,
  type EnsClient,
  type QueryFactory,
  type ScreeningVerdict,
} from "@obsidion/front-core"
import { getAddress, isAddress, type Address, type PublicClient } from "viem"
import type { AddressActivity, EngineFailure, ScreenVerdict } from "../protocol"
import type { PredicateSettings } from "./config"

/** The web wallet's screening rules, through its Predicate proxy, which adds the key and answers CORS. */
export function predicateScreener(settings: PredicateSettings, network: Network): AddressScreener {
  const predicate = resolvePredicateConfig(settings, network)
  if (!predicate) return passThroughScreener
  if (!URL.canParse(predicate.baseUrl ?? ""))
    throw new WalletError(
      "config.invalid",
      "VITE_PREDICATE_BASE_URL must be the screening proxy's absolute URL",
    )
  return new PredicateScreeningService(predicate)
}

export const addressOf = (text: string): Address => {
  if (!isAddress(text)) throw new WalletError("invariant", `${text} is not an address`)
  return getAddress(text)
}

export const screenVerdict = (verdict: ScreeningVerdict): ScreenVerdict =>
  verdict.compliant
    ? { status: "compliant" }
    : { status: "blocked", ...(verdict.reason && { reason: verdict.reason }) }

export interface RecipientsDeps {
  query: QueryFactory
  screener: AddressScreener
  l1: Pick<PublicClient, "getTransactionCount" | "getBalance" | "getCode">
  l1ChainId: number
  /** The L1's ENS client, or null on a chain with no ENS registry. */
  ens: EnsClient | null
  /** How a screen that gave no verdict shows. */
  failure: (error: unknown) => EngineFailure
}

export function openRecipients(deps: RecipientsDeps) {
  const verdicts = screenings(deps.query, deps.screener)
  const names = ensAddresses(deps.query, () => deps.ens)
  const activity = l1AddressActivities(deps.query, () => deps.l1)
  /** The page's verdicts, shared by the app's screens and the withdraw flow. */
  const verdict = (address: Address, chainId?: number) => verdicts(address.toLowerCase(), chainId)
  return {
    verdict,
    /** Screens with no cache, as the burn does at the commit point. */
    screener: deps.screener,

    async resolveEns({
      name,
    }: {
      name: string
    }): Promise<{ address: string | null; invalid?: true }> {
      const normalized = ensNameOf(name.trim())
      if (!normalized) return { address: null, invalid: true }
      return { address: await names(normalized).read() }
    },

    async screenAddress(params: { address: string; chainId?: number }): Promise<ScreenVerdict> {
      return verdict(addressOf(params.address), params.chainId)
        .read()
        .then(
          screenVerdict,
          (error): ScreenVerdict => ({ status: "error", failure: deps.failure(error) }),
        )
    },

    async checkAddress(params: {
      address: string
      chainId: number
    }): Promise<{ facts: AddressActivity }> {
      if (params.chainId !== deps.l1ChainId)
        throw new WalletError("invariant", `the page reads no chain ${params.chainId}`)
      const { code, nonce, balance } = await activity(addressOf(params.address)).read()
      return {
        facts: {
          ...(code !== undefined && { code }),
          ...(nonce !== undefined && { nonce }),
          ...(balance !== undefined && { balanceWei: balance.toString() }),
        },
      }
    },
  }
}

export type Recipients = ReturnType<typeof openRecipients>
