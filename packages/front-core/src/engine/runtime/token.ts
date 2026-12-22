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
  contractService: Service<ContractService>
  teeSigner: ReadonlyStore<ServiceState<RegisteredTeeSigner>>
  when: ReadonlyStore<boolean>
  create(wallet: ObsidionWallet, account: ObsidionAccount): Promise<TokenService>
}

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

export type TokenServices = KeyedService<[ObsidionAccount, string], TokenService>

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
