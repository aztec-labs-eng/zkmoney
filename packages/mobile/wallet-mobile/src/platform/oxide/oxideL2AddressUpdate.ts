/**
 * Post-migration L2-address self-heal (plan U2). Lands a gasless
 * `AccountMetadataRegistry.updateL2Address` through the account-service so a
 * migrated account's resolver record stops naming its old-generation rollup
 * version and incoming deposits resolve to the new generation.
 *
 * The account is already onboarded (this fires on the registered-but-stale
 * branch), so it is the sponsored-op tail only — NO deploy, name claim, or r1
 * ceremony: build the single-call batch → sponsor → adopt the sponsored fields →
 * sign with the account's active key → bundle → poll the receipt for the
 * locally-signed hash → re-read the user record. The op is the single shape
 * `opAllowlist` sanctions for updates.
 */
import type { Address, Hex } from "viem"
import {
  buildUserOp,
  dummyR1Signature,
  encodeExecuteBatch,
  encodeUpdateL2Address,
} from "@oxide/l1-contracts"
import type { UserOpJson } from "@obsidion/front-core"
import {
  adoptSponsorship,
  packedToJson,
  waitForUserOpReceipt,
  type AccountServiceClient,
  type OxideL1Reader,
} from "@obsidion/front-core"

export interface OxideL2AddressUpdateDeps {
  /** The AccountMetadataRegistry holding the user record — the call target and the post-verify read. */
  accountMetadataRegistry: Address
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
  accountService: Pick<AccountServiceClient, "sponsor" | "bundle" | "receipt">
  /** Registers/returns this device's account-service App-Attest keyId (gates the routes). */
  attest: { ensureRegisteredKey(): Promise<string> }
  l1: Pick<OxideL1Reader, "getAccountNonce" | "readUserRecord" | "getUserOpHash">
  /** Delay between receipt polls; defaults to real setTimeout, injectable for tests. */
  sleep?: (ms: number) => Promise<void>
}

const eqHex = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()
// ~10s budget (5 x 2s) for the record read to reflect the just-landed op.
const POST_VERIFY_MAX_RETRIES = 5
const POST_VERIFY_RETRY_DELAY_MS = 2000

export async function runOxideL2AddressUpdate(
  deps: OxideL2AddressUpdateDeps,
): Promise<{ oxideAccount: Address }> {
  const {
    accountMetadataRegistry,
    entryPoint,
    oxideAccount,
    l2Address,
    rollupVersion,
    accountService,
    l1,
  } = deps
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  const keyId = await deps.attest.ensureRegisteredKey()

  const calls = [
    {
      target: accountMetadataRegistry,
      value: 0n,
      data: encodeUpdateL2Address(oxideAccount, l2Address, rollupVersion),
    },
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
  await accountService.bundle({
    keyId,
    userOp: signedOp,
    userOpHash: localHash,
  })
  const receipt = await waitForUserOpReceipt(accountService, localHash, sleep)
  if (!receipt.success) {
    throw new Error(`updateL2Address op ${localHash} reverted on-chain (tx ${receipt.txHash})`)
  }

  // A successful receipt for the signed op is advisory: clear retry state only once the registry
  // actually records the intended l2Address+rollupVersion, or stale routing can strand deposits.
  // Retry to absorb read lag, then fail closed so the next launch self-heals rather than believing
  // a repair that never landed.
  for (let attempt = 0; ; attempt++) {
    const user = await l1.readUserRecord(accountMetadataRegistry, oxideAccount)
    if (user && eqHex(user.l2Address, l2Address) && user.rollupVersion === rollupVersion) {
      return { oxideAccount }
    }
    if (attempt >= POST_VERIFY_MAX_RETRIES) {
      throw new Error(
        user
          ? `updateL2Address landed but the registry records l2Address ${user.l2Address} ` +
            `and rollupVersion ${user.rollupVersion}, not ${l2Address} and ${rollupVersion}`
          : `updateL2Address landed but ${oxideAccount} has no record in ${accountMetadataRegistry}`,
      )
    }
    await sleep(POST_VERIFY_RETRY_DELAY_MS)
  }
}
