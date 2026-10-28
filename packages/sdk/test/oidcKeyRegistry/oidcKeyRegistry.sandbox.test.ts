/**
 * OidcKeyRegistry — SDK e2e
 *
 * Exercises the registry's JWK + aud lifecycle through the real SDK surface against a
 * sandbox PXE: writes go through the admin `OidcKeyRegistryServer`
 * (setIssuerJwks/addAudToContract/removeAudFromContract) and reads through the
 * client-facing `OidcKeyRegistryService` (isValidJwk/isAudAllowed) — i.e. the same two
 * components the JWK-sync cron and the wallet use in production.
 *
 * Modelled on the old `emailRegistry.test.ts`: the JWKS endpoints are mocked with the shared
 * fetch interceptor (`setupJwtMocking` + the Apple fixture) and the trusted key ids come from
 * `PublicKeyRegistry` — the exact derivation (`deriveJwkId`) the JWK-sync cron feeds into
 * `setIssuerJwks`. Auds use the real `GOOGLE_CLIENT_ID` / `APPLE_AUD` constants.
 * So the ids/auds here match what an actual claim would commit to, rather than opaque stand-ins.
 *
 * The per-key generation-rotation matrix (drop-one-keep-one, count>MAX, pause, role split, etc.)
 * is exhaustively covered by the contract TXE suite
 * (`packages/contracts/contracts/oidc_key_registry/src/test.nr`); this is the SDK-layer
 * complement focused on the add/remove data flow through the server + service.
 *
 * Prerequisites: aztec start (sandbox)
 */

import { beforeAll, afterAll, describe, it, expect } from "vitest"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { BaseAccount } from "@aztec-labs/aztec.js/account"
import { AztecNode } from "@aztec-labs/aztec.js/node"
import { ContractService } from "@obsidion/contracts"
import {
  setupTest,
  setupJwtMocking,
  createJwtPayload,
  GOOGLE_CLIENT_ID,
  APPLE_AUD,
} from "../utils/index.js"
import { STATIC_APPLE_JWKS } from "../utils/jwt/appleJwtGenerator.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { OidcKeyRegistryService } from "../../src/services/oidc/OidcKeyRegistryService.js"
import {
  APPLE_OIDC_ISSUER,
  GOOGLE_OIDC_ISSUER,
  PublicKeyRegistry,
  SUPPORTED_OIDC_ISSUERS,
} from "../../src/email/PublicKeyRegistry.js"
import { processIssuer, processAud } from "../../src/email/utils.js"
import { OidcKeyRegistryServer } from "../../src/services/oidc/OidcKeyRegistryServer.js"

// pnpm test:sandbox test/oidcKeyRegistry/oidcKeyRegistry.sandbox.test.ts

describe("OidcKeyRegistry (SDK e2e: JWK + aud add/remove)", () => {
  let wallet: ObsidionWalletTest
  let node: AztecNode
  let contractService: ContractService
  let operatorAccount: BaseAccount
  let otherAccount: BaseAccount
  let server: OidcKeyRegistryServer
  let service: OidcKeyRegistryService
  let restoreFetch: () => void

  // Real provider key ids (Poseidon2 of the RSA pubkey, via PublicKeyRegistry.deriveJwkId).
  let googleJwkId: `0x${string}`
  let appleJwkId: `0x${string}`

  // Issuer hashes computed exactly as the circuit/registry do (packed poseidon2 of the iss bytes).
  const googleHIss = processIssuer(GOOGLE_OIDC_ISSUER)
  const appleHIss = processIssuer(APPLE_OIDC_ISSUER)

  const isJwkValid = (jwk: string, hIss: string) => service.isValidJwk(jwk, operatorAccount, hIss)
  const isAudAllowed = (aud: string) => service.isAudAllowed(processAud(aud), operatorAccount)

  beforeAll(async () => {
    const { node: _node, wallet: _wallet, accounts, contractService: _cs } = await setupTest()
    node = _node
    wallet = _wallet
    contractService = _cs
    operatorAccount = accounts[0]!
    otherAccount = accounts[1]!

    // Mock JWKS endpoints so PublicKeyRegistry returns deterministic fixture keys.
    ;({ restoreFetch } = setupJwtMocking(createJwtPayload(), undefined, STATIC_APPLE_JWKS))

    const pkr = new PublicKeyRegistry()
    const jwkIdsByIssuer = Object.fromEntries(
      await Promise.all(
        SUPPORTED_OIDC_ISSUERS.map(async (issuer) => {
          const key = (await pkr.getPublicKeysByIssuer(issuer))[0]
          if (!key?.jwk_id) throw new Error(`No JWK for ${issuer}`)
          return [issuer, key.jwk_id] as const
        }),
      ),
    )
    googleJwkId = jwkIdsByIssuer[GOOGLE_OIDC_ISSUER]!
    appleJwkId = jwkIdsByIssuer[APPLE_OIDC_ISSUER]!

    const networkId = poseidon2Hash([BigInt(await node.getBlockNumber())]).toString()

    // operator == guardian == deployer for this test (the contract takes both in the constructor).
    server = new OidcKeyRegistryServer(
      // @ts-ignore — ObsidionWalletTest extends ObsidionWallet
      wallet,
      operatorAccount,
      networkId,
      contractService,
    )
    const contract = await server.deployOidcKeyRegistry()

    service = new OidcKeyRegistryService(
      // @ts-ignore — ObsidionWalletTest extends ObsidionWallet
      wallet,
      contract.address,
    )
  }, 120_000)

  afterAll(() => {
    restoreFetch?.()
  })

  it("lists the Google JWK; unlisted and cross-issuer lookups are rejected", async () => {
    await server.setIssuerJwks(GOOGLE_OIDC_ISSUER, [BigInt(googleJwkId)])

    expect(await isJwkValid(googleJwkId, googleHIss)).toBe(true)
    // the (real) Apple key id was not listed under Google
    expect(await isJwkValid(appleJwkId, googleHIss)).toBe(false)
    // issuer scoping: the Google key does not validate under the Apple issuer
    expect(await isJwkValid(googleJwkId, appleHIss)).toBe(false)
  })

  it("removes the Google JWK by re-listing to empty (generation bump)", async () => {
    // The contract has no remove-one primitive — removal is "re-list the survivors". With a
    // single provider key, that's the empty set; the multi-key drop-one-keep-one case is covered
    // in the contract TXE suite.
    await server.setIssuerJwks(GOOGLE_OIDC_ISSUER, [BigInt(googleJwkId)])
    expect(await isJwkValid(googleJwkId, googleHIss)).toBe(true)

    await server.setIssuerJwks(GOOGLE_OIDC_ISSUER, [])
    expect(await isJwkValid(googleJwkId, googleHIss)).toBe(false)
  })

  it("keeps issuers independent (Apple keys do not leak into Google)", async () => {
    await server.setIssuerJwks(GOOGLE_OIDC_ISSUER, [BigInt(googleJwkId)])
    await server.setIssuerJwks(APPLE_OIDC_ISSUER, [BigInt(appleJwkId)])

    expect(await isJwkValid(googleJwkId, googleHIss)).toBe(true)
    expect(await isJwkValid(appleJwkId, appleHIss)).toBe(true)
    // each key is only trusted under its own issuer
    expect(await isJwkValid(appleJwkId, googleHIss)).toBe(false)
    expect(await isJwkValid(googleJwkId, appleHIss)).toBe(false)
  })

  it("adds and removes an aud", async () => {
    expect(await isAudAllowed(GOOGLE_CLIENT_ID)).toBe(false)

    await server.addAudToContract(GOOGLE_CLIENT_ID)
    expect(await isAudAllowed(GOOGLE_CLIENT_ID)).toBe(true)

    await server.removeAudFromContract(GOOGLE_CLIENT_ID)
    expect(await isAudAllowed(GOOGLE_CLIENT_ID)).toBe(false)
    // an aud that was never added is not allowed
    expect(await isAudAllowed(APPLE_AUD)).toBe(false)
  })

  it("rejects JWK writes from a non-operator", async () => {
    const nonOperator = new OidcKeyRegistryServer(
      // @ts-ignore — ObsidionWalletTest extends ObsidionWallet
      wallet,
      otherAccount,
      "0",
      contractService,
    )
    await expect(
      nonOperator.setIssuerJwks(GOOGLE_OIDC_ISSUER, [BigInt(googleJwkId)]),
    ).rejects.toThrow()
  })
})
