import type { OxideEnvTuple } from "@obsidion/core/types"
import { OxideManifestValidationError } from "@obsidion/core/oxide"
import {
  ContractService,
  type ContractServiceFactory,
  type ContractServiceOptions,
  type IContractServiceStorage,
  Network,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { logger } from "../../utils/logger"
import { bestEffort, WalletError } from "../errors"
import { service, type Backoff, type Service } from "./service"

const RETRY: Backoff = { baseMs: 4_000, maxMs: 60_000 }

export interface ContractServiceDeps {
  network: Network
  storage: IContractServiceStorage
  options: ContractServiceOptions
}

/** Builds a wallet's contract service; a snapshot for another network fails it. */
export function contractServiceFactory({
  network,
  storage,
  options,
}: ContractServiceDeps): ContractServiceFactory {
  return (node, pxe) => {
    logger.log("initializing contract service: ", network)
    if (options.source === "profile") {
      if (!options.config)
        throw new WalletError("invariant", 'contract service: source "profile" without a snapshot')
      if (options.config.network !== network)
        throw new WalletError(
          "invariant",
          `Config snapshot is for network "${options.config.network}" but the wallet is on ` +
            `"${network}"`,
        )
    }
    const service = new ContractService(storage, node, pxe, network, options)
    logger.log("contract service created: ", service.getNetwork())
    return service
  }
}

export interface OpenContractServiceDeps {
  wallet: Service<ObsidionWallet>
  options: Pick<ContractServiceOptions, "onL1AddressesLoaded">
}

/** The page's contract service: the wallet's, built once the wallet is. The wallet owns it. */
export function openContractService(deps: OpenContractServiceDeps): Service<ContractService> {
  return service("contractService", { from: [deps.wallet], retry: RETRY }, async ([wallet]) => {
    const contracts = wallet.contractService
    void bestEffort(
      "config.unread",
      contracts
        .getL1Addresses()
        .then((l1Addresses) => deps.options.onL1AddressesLoaded?.(l1Addresses)),
    )
    return contracts
  })
}

/**
 * Fails once the pinned policy refuses a mainnet manifest (wrong schema or missing field), so the
 * wallet never runs on empty registry rows. A failed fetch is not fatal: the tuple's next reader
 * reads it again.
 */
export function manifestGate(
  network: Network,
  tuple: { read(): Promise<OxideEnvTuple> },
): Service<true> {
  return service("manifestGate", { from: [], retry: "manual" }, async (): Promise<true> => {
    if (network !== Network.MAINNET) return true
    const refused = await bestEffort(
      "config.unread",
      tuple.read().then(
        () => undefined,
        (error: unknown) =>
          error instanceof OxideManifestValidationError ? error : Promise.reject(error),
      ),
    )
    if (refused)
      throw new WalletError(
        "config.invalid",
        "Mainnet oxide manifest is incompatible (wrong schema or missing required field). " +
          "Refusing to boot against empty registry rows.",
        { cause: refused },
      )
    return true
  })
}
