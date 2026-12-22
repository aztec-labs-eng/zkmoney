import { DEFAULT_CONTRACTS, type OidcKeyRegistryContract } from "@obsidion/contracts"
import { ServiceContractBase } from "../ServiceBase.js"
import { assert } from "ts-essentials"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { Account } from "@aztec-labs/aztec.js/account"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/aztec.js/fields"

export class OidcKeyRegistryService extends ServiceContractBase {
  constructor(wallet: ObsidionWallet, oidcKeyRegistryAddress?: AztecAddress) {
    super(DEFAULT_CONTRACTS.oidcKeyRegistry, wallet, oidcKeyRegistryAddress)
  }

  public async getOidcKeyRegistryContract(): Promise<OidcKeyRegistryContract> {
    return (await this.getContract()) as OidcKeyRegistryContract
  }

  public async isValidJwk(
    jwkId: string | bigint,
    account: Account,
    issHash?: string | bigint,
  ): Promise<boolean> {
    assert(issHash !== undefined, "Issuer hash is required for OIDC JWK validation")
    const registry = await this.getOidcKeyRegistryContract()
    const simResult = await registry.methods
      .is_valid_jwk(Fr.fromString(issHash.toString()), Fr.fromString(jwkId.toString()))
      .simulate({ from: account.getAddress() })
    return simResult.result
  }

  public async isAudAllowed(audHash: string | bigint, account: Account): Promise<boolean> {
    const registry = await this.getOidcKeyRegistryContract()
    const simResult = await registry.methods
      .is_aud_allowed(Fr.fromString(audHash.toString()))
      .simulate({ from: account.getAddress() })
    return simResult.result
  }
}
