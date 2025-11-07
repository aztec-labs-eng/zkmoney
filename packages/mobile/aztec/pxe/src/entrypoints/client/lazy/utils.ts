import { BBRNPrivateKernelProver } from "@aztec/bb-prover/client/rn"
import { randomBytes } from "@aztec/foundation/crypto"
import { createLogger } from "@aztec/foundation/log"
import { createStore } from "@aztec/kv-store/sqlite"
import { NativeACVMSimulator } from "@aztec/simulator/client"
import type { AztecNode } from "@aztec/stdlib/interfaces/client"

import type { PXEServiceConfig } from "../../../config/index.js"
import { PXEService } from "../../../pxe_service/pxe_service.js"
import { PXE_DATA_SCHEMA_VERSION } from "../../../storage/index.js"
import type { PXECreationOptions } from "../../pxe_creation_options.js"

import { type ContractArtifact } from "@aztec/stdlib/abi"
import {
  type ProtocolContractName,
  type ProtocolContract,
  type ProtocolContractsProvider,
  ProtocolContractAddress,
  ProtocolContractSalt,
} from "@aztec/protocol-contracts"
import { AuthRegistryArtifact } from "@aztec/protocol-contracts/auth-registry"
import { ContractInstanceRegistryArtifact } from "@aztec/protocol-contracts/instance-registry"
import { ContractClassRegistryArtifact } from "@aztec/protocol-contracts/class-registry"
import { MultiCallEntrypointArtifact } from "@aztec/protocol-contracts/multi-call-entrypoint"
import { FeeJuiceArtifact } from "@aztec/protocol-contracts/fee-juice"
import { RouterArtifact } from "@aztec/protocol-contracts/router"
import {
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"

/**
 * Create and start an PXEService instance with the given AztecNode.
 * Returns a Promise that resolves to the started PXEService instance.
 *
 * @param aztecNode - The AztecNode instance to be used by the server.
 * @param config - The PXE Service Config to use
 * @param
 * @returns A Promise that resolves to the started PXEService instance.
 */
export async function createPXEService(
  aztecNode: AztecNode,
  config: PXEServiceConfig,
  options: PXECreationOptions = { loggers: {} },
) {
  const logSuffix =
    typeof options.useLogSuffix === "boolean"
      ? options.useLogSuffix
        ? randomBytes(3).toString("hex")
        : undefined
      : options.useLogSuffix

  const l1Contracts = await aztecNode.getL1ContractAddresses()
  const configWithContracts = {
    ...config,
    l1Contracts,
  } as PXEServiceConfig

  const loggers = options.loggers ?? {}

  const storeLogger = loggers.store
    ? loggers.store
    : createLogger("pxe:data:sqlite" + (logSuffix ? `:${logSuffix}` : ""))

  const store =
    options.store ??
    (await createStore("pxe_data", PXE_DATA_SCHEMA_VERSION, configWithContracts, storeLogger))

  const simulator = new NativeACVMSimulator()
  const proverLogger = loggers.prover
    ? loggers.prover
    : createLogger("pxe:bb:wasm:bundle" + (logSuffix ? `:${logSuffix}` : ""))

  const prover = options.prover ?? new BBRNPrivateKernelProver(simulator, proverLogger)

  // TODO: we shouldve used/modified pxe/server's createPXEServiceWithSimulator
  // console.log("createStaticProtocolContractsProvider")
  const protocolContractsProvider = new StaticProtocolContractsProvider()

  const pxeLogger = loggers.pxe
    ? loggers.pxe
    : createLogger("pxe:service" + (logSuffix ? `:${logSuffix}` : ""))
  const pxe = await PXEService.create(
    aztecNode,
    store,
    prover,
    simulator,
    protocolContractsProvider,
    config,
    pxeLogger,
  )
  return pxe
}

class StaticProtocolContractsProvider implements ProtocolContractsProvider {
  getProtocolContractArtifact(name: ProtocolContractName): Promise<ProtocolContract> {
    switch (name) {
      case "AuthRegistry":
        return makeProtocolContract("AuthRegistry", AuthRegistryArtifact)
      case "ContractInstanceRegistry":
        return makeProtocolContract("ContractInstanceRegistry", ContractInstanceRegistryArtifact)
      case "ContractClassRegistry":
        return makeProtocolContract("ContractClassRegistry", ContractClassRegistryArtifact)
      case "MultiCallEntrypoint":
        return makeProtocolContract("MultiCallEntrypoint", MultiCallEntrypointArtifact)
      case "FeeJuice":
        return makeProtocolContract("FeeJuice", FeeJuiceArtifact)
      case "Router":
        return makeProtocolContract("Router", RouterArtifact)
      default:
        throw new Error(`Unknown protocol contract name: ${name}`)
    }
  }
}

async function makeProtocolContract(
  name: ProtocolContractName,
  artifact: ContractArtifact,
): Promise<ProtocolContract> {
  const address = ProtocolContractAddress[name]
  const salt = ProtocolContractSalt[name]
  // TODO(@spalladino): This computes the contract class from the artifact twice.
  const contractClass = await getContractClassFromArtifact(artifact)
  const instance = await getContractInstanceFromInstantiationParams(artifact, { salt })
  return {
    instance: { ...instance, address },
    contractClass,
    artifact,
    address,
  }
}
