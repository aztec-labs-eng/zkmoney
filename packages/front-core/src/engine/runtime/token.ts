import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  TokenService,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type RegisteredTeeSigner,
} from "@obsidion/sdk"
import type { TeeSignerSource } from "../../tee/teeSignerSource"
import { logger } from "../../utils/logger"
import { within } from "./runtime"
import {
  keyedService,
  service,
  valueOf,
  type Backoff,
  type KeyedService,
  type Service,
  type ServiceState,
} from "./service"
import type { ReadonlyStore } from "../store/store"

const RETRY: Backoff = { baseMs: 4_000, maxMs: 60_000 }

/**
 * The TEE co-signer, connected with no account behind it: a visitor cashing a link out signs too.
 * It connects while `when` holds, and a failed connect retries on the backoff.
 */
export function openTeeSigner(
  source: TeeSignerSource,
  when: ReadonlyStore<boolean>,
): Service<RegisteredTeeSigner> {
  return service("teeSigner", { from: [], when, retry: RETRY }, async (_, signal) => {
    const connected = await source.load(signal)
    logger.log("[teeSigner] connected", {
      teeRegistry: connected.teeRegistry.toString(),
      source: source.label,
    })
    return connected
  })
}

export interface TokenDeps {
  wallet: Service<ObsidionWallet>
  account: Service<ObsidionAccount>
  /** The token's contracts resolve through it. */
  contractService: Service<ContractService>
  teeSigner: ReadonlyStore<ServiceState<RegisteredTeeSigner>>
  /** Builds only while true. */
  when: ReadonlyStore<boolean>
  create(wallet: ObsidionWallet, account: ObsidionAccount): Promise<TokenService>
}

/** The wallet token's service, with its metadata read and the current TEE signer attached. */
export function openToken(deps: TokenDeps): Service<TokenService> {
  return service(
    "token",
    {
      from: [deps.wallet, deps.account, deps.contractService],
      when: deps.when,
      retry: RETRY,
    },
    async ([wallet, account], signal) => {
      const token = await within(deps.create(wallet, account), "token", { signal })
      await within(token.fetchTokenInformation(), "token metadata", { signal })
      let attached = valueOf(deps.teeSigner)
      token.setTeeSigner(attached)
      const off = deps.teeSigner.subscribe(() => {
        const next = valueOf(deps.teeSigner)
        if (next !== attached) token.setTeeSigner((attached = next))
      })
      signal.addEventListener("abort", () => (off(), token.setTeeSigner(undefined)))
      return token
    },
  )
}

/** The page's token services, by account and token, over the page's wallet. */
export type TokenServices = KeyedService<[ObsidionAccount, string], TokenService>

/**
 * One service per L2 token and account: every reader of a token shares it, so the PXE registers
 * the token once. A new wallet builds each again. A failed create is tried again on the next call.
 */
export const pageTokenServices = (wallet: Service<ObsidionWallet>): TokenServices =>
  keyedService(
    "tokenService",
    {
      from: [wallet],
      retry: "manual",
      key: (account: ObsidionAccount, l2Token: string) => [
        account.getAddress().toString(),
        l2Token,
      ],
    },
    ([account, l2Token], [wallet]) =>
      TokenService.create(wallet, account, AztecAddress.fromStringUnsafe(l2Token)),
  )
