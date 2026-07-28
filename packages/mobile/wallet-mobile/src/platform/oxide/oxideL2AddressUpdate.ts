/**
 * Post-migration L2-address self-heal (plan U2). Lands a gasless, k1-signed
 * `Registry.updateUserL2Address` through the account-service so a migrated
 * account's resolver record stops naming its old-generation rollup version and
 * incoming deposits resolve to the new generation.
 *
 * The account is already onboarded (this fires on the registered-but-stale
 * branch), so it is the sponsored-op tail only — NO deploy, name claim, or r1
 * ceremony: build the single-call batch → sponsor → verify the returned op is
 * unaltered → sign with the bootstrap k1 key → bundle. Popup-free background
 * self-heal, exactly the a1-onboarding signing model (`runOxideRegistration`).
 * The op is the single shape `opAllowlist` sanctions for updates.
 */
import type { Address, Hex } from "viem"
import {
  type PackedUserOperation,
  buildUserOp,
  encodeExecuteBatch,
  encodeUpdateUserL2Address,
} from "@oxide/l1-contracts"
import type { UserOpJson } from "../accountService/AccountServiceClient"
import {
  packedToJson,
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
  accountService: Pick<OxideAccountServiceRoutes, "sponsor" | "bundle">
  /** Registers/returns this device's account-service App-Attest keyId (gates the routes). */
  attest: { ensureRegisteredKey(): Promise<string> }
  l1: Pick<OxideL1Reader, "getAccountNonce" | "getUserOpHash">
}

export async function runOxideL2AddressUpdate(
  deps: OxideL2AddressUpdateDeps,
): Promise<{ oxideAccount: Address }> {
  const { registry, entryPoint, oxideAccount, l2Address, rollupVersion, accountService, l1 } = deps

  const keyId = await deps.attest.ensureRegisteredKey()

  const calls = [
    { target: registry, value: 0n, data: encodeUpdateUserL2Address(l2Address, rollupVersion) },
  ]
  const callData = encodeExecuteBatch(calls)
  const nonce = await l1.getAccountNonce(entryPoint, oxideAccount)
  const userOp = buildUserOp({ sender: oxideAccount, nonce, callData })

  const sponsored = await accountService.sponsor({ keyId, userOp: packedToJson(userOp) })

  // Adopt ONLY the server's paymasterAndData into OUR locally-built op, then
  // independently re-derive the userOpHash and require a match — proving the
  // server swapped no field we didn't send. Only then do we k1-sign.
  const localOp: PackedUserOperation = {
    ...userOp,
    paymasterAndData: sponsored.userOp.paymasterAndData,
  }
  const localHash = await l1.getUserOpHash(entryPoint, localOp)
  if (localHash.toLowerCase() !== sponsored.userOpHash.toLowerCase()) {
    throw new Error(
      "sponsor response altered the op: locally-derived userOpHash does not match the server's",
    )
  }
  const signedOp: UserOpJson = {
    ...packedToJson(localOp),
    signature: await deps.signUserOpHash(localHash),
  }
  await accountService.bundle({ keyId, userOp: signedOp, userOpHash: localHash })
  return { oxideAccount }
}
