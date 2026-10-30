import type { AccountContract } from "@aztec-labs/aztec.js/account"
import { BaseAccount } from "@aztec-labs/aztec.js/account"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { loadContractArtifact, type ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import type { CompleteAddress } from "@aztec-labs/stdlib/contract"
import { ObsidionAccountEntrypoint } from "./ObsidionAccountEntrypoint.js"
import type { AlphaPasskeySet } from "./alphaPasskeySet.js"
import type { AlphaAuthProvider } from "../auth/AlphaAuthProvider.js"

/**
 * aztec.js account contract for `ObsidionAccountSecretCode`.
 *
 * There is no initializer. The address commits the passkey set (`immutablesHash`), and the
 * secret code is enrolled by a later private call. Pass `auth` as the passkey provider for that
 * deploying call, and as a `SecretCodeAlphaAuthProvider` once a code is enrolled.
 */
export class SecretCodeAccountContract implements AccountContract {
  private constructor(
    private readonly artifact: ContractArtifact,
    private readonly passkeySet: AlphaPasskeySet,
    private readonly auth: AlphaAuthProvider,
  ) {}

  static async create(
    artifact: ContractArtifact,
    auth: AlphaAuthProvider,
  ): Promise<SecretCodeAccountContract> {
    return new SecretCodeAccountContract(artifact, await auth.getPasskeySet(), auth)
  }

  getContractArtifact(): Promise<ContractArtifact> {
    return Promise.resolve(this.artifact)
  }

  /** No constructor. The first transaction from the account publishes the instance. */
  getInitializationFunctionAndArgs(): Promise<undefined> {
    return Promise.resolve(undefined)
  }

  getImmutablesHash(): Promise<Fr> {
    return Promise.resolve(this.passkeySet.immutablesHash)
  }

  getAuthWitnessProvider(_completeAddress: CompleteAddress): AlphaAuthProvider {
    return this.auth
  }

  getAccount(completeAddress: CompleteAddress): BaseAccount {
    return new BaseAccount(
      new ObsidionAccountEntrypoint(completeAddress.address, this.auth),
      this.auth,
      completeAddress,
    )
  }
}

/** `loadContractArtifact` over the committed `artifacts/ObsidionAccountSecretCode.json`. */
export function loadSecretCodeAccountArtifact(json: NoirCompiledContract): ContractArtifact {
  return loadContractArtifact(json)
}
