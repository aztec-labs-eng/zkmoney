/**
 * Post-migration L2-address self-heal (plan U2). Lands a gasless
 * `Registry.updateUserL2Address` through the account-service so a migrated
 * account's resolver record stops naming its old-generation rollup version and
 * incoming deposits resolve to the new generation.
 *
 * The account is already onboarded (this fires on the registered-but-stale
 * branch), so it is the sponsored-op tail only — NO deploy, name claim, or r1
 * ceremony: build the single-call batch → sponsor → adopt the sponsored fields →
 * sign with the account's active key → bundle → poll the receipt. The op is the
 * single shape `opAllowlist` sanctions for updates.
 */
import type { Address, Hex } from "viem"
import {
  buildUserOp,
  dummyR1Signature,
  encodeExecuteBatch,
  encodeUpdateUserL2Address,
} from "@oxide/l1-contracts"
import type { UserOpJson } from "@obsidion/front-core"
import {
  adoptSponsorship,
  packedToJson,
  waitForUserOpReceipt,
  type OxideAccountServiceRoutes,
  type OxideL1Reader,
} from "@obsidion/front-core"

export interface OxideL2AddressUpdateDeps {
  registry: Address
  entryPoint: Address
  /** The phone's L1 OxideAccount (already predicted by the caller). */
  oxideAccount: Address
  /** The account's current L2 address (bytes32 hex) written into the record. */
  l2Address: Hex
  /** The live/canonical rollup version written into the record. */
  rollupVersion: bigint
  /**
   * Sign the sponsored op's userOpHash with the account's ACTIVE auth key. An
   * onboarded account has handed control to its r1/passkey key and REJECTS a
   * bootstrap-k1 signature (AA24 — proven by the account-service anvil e2e,
   * `e2e-anvil.test.ts`), so in production this is the WebAuthn/passkey UserOp
   * signer; a raw k1 signer only validates for a pre-handover account. Not
   * popup-free when it's the passkey — the self-heal rides the migration flow the
   * user is already in.
   */
  signUserOpHash: (userOpHash: Hex) => Promise<Hex>
  accountService: Pick<OxideAccountServiceRoutes, "sponsor" | "bundle" | "receipt">
  /** Registers/returns this device's account-service App-Attest keyId (gates the routes). */
  attest: { ensureRegisteredKey(): Promise<string> }
  l1: Pick<OxideL1Reader, "getAccountNonce" | "getUserOpHash">
  /** Delay between receipt polls; defaults to real setTimeout, injectable for tests. */
  sleep?: (ms: number) => Promise<void>
}

export async function runOxideL2AddressUpdate(
  deps: OxideL2AddressUpdateDeps,
): Promise<{ oxideAccount: Address }> {
  const { registry, entryPoint, oxideAccount, l2Address, rollupVersion, accountService, l1 } = deps
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  const keyId = await deps.attest.ensureRegisteredKey()

  const calls = [
    { target: registry, value: 0n, data: encodeUpdateUserL2Address(l2Address, rollupVersion) },
  ]
  const callData = encodeExecuteBatch(calls)
  const nonce = await l1.getAccountNonce(entryPoint, oxideAccount)
  // The dummy signature is shaped like the r1/WebAuthn signature the active key produces, so the
  // sponsor's gas estimation simulates accurately.
  const userOp = buildUserOp({
    sender: oxideAccount,
    nonce,
    callData,
    signature: dummyR1Signature(0n),
  })

  const sponsored = await accountService.sponsor({ keyId, userOp: packedToJson(userOp) })

  // Adopt ONLY the sponsored fields into OUR locally-built op (the sponsor re-prices gas — its
  // own spend — but never dictates sender/nonce/callData), derive the userOpHash independently,
  // and sign it with the active key.
  const finalOp = adoptSponsorship(userOp, sponsored)
  const localHash = await l1.getUserOpHash(entryPoint, finalOp)
  const signedOp: UserOpJson = {
    ...packedToJson(finalOp),
    signature: await deps.signUserOpHash(localHash),
  }
  const { userOpHash } = await accountService.bundle({
    keyId,
    userOp: signedOp,
    userOpHash: localHash,
  })
  const receipt = await waitForUserOpReceipt(accountService, userOpHash, sleep)
  if (!receipt.success) {
    throw new Error(`updateUserL2Address op ${userOpHash} reverted on-chain (tx ${receipt.txHash})`)
  }
  return { oxideAccount }
}
