/**
 * `ZkMoneyAccount` (the alpha account plus revocable signers) against a real PXE and node, with
 * software passkeys. On each path that accepts a signature (`entrypoint`, `entrypoint_with_intent`,
 * `authorize_intents`): the original key and a live added key sign, a removed or unknown key cannot
 * build a transaction, every transaction expires an hour after its anchor, and a transaction an
 * added key built before its removal still lands. `add_signer` and `remove_signer` take only the
 * original key's signature over that exact change, from any caller.
 *
 * Proof generation is off: the real account function and the kernel logic run with real signatures,
 * and no proof is produced or verified.
 *
 * Run:
 *   pnpm test:sandbox test/zkmoney_account/revocableSigners.sandbox.test.ts
 *
 * The expiry scenario moves the chain's clock forward by more than an hour, so it is skipped unless
 * asked for. Run it only against a network nothing else is using:
 *   ZKMONEY_WARP=1 pnpm test:sandbox test/zkmoney_account/revocableSigners.sandbox.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { TX_ERROR_INVALID_EXPIRATION_TIMESTAMP } from "@aztec/stdlib/tx"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import type { ProvenTx } from "../../src/obsidion/ObsidionWalletTest.js"
import { SANDBOX_URL, TIMEOUT } from "../utils/constants.js"
import { SoftwareWebauthnKey } from "../utils/softwareWebauthn.js"
import {
  SIGNER_OP_ADD,
  SIGNER_OP_REMOVE,
  addSigner,
  buildAddSigner,
  buildAuthorizeIntents,
  buildCheapCall,
  buildRemoveSigner,
  createAccount,
  land,
  removeSigner,
  setupZkMoney,
  signerChangeWitness,
  unusedIntent,
  type ZkMoneyHarness,
} from "./helpers.js"

/** `SIGNER_REVOCATION_DELAY` in the revocable-signers library. */
const DELAY = 3600n

const NO_SIGNER_NOTE = /Failed to get a note/
const NOT_COMMITTED_KEY = /key does not match the account's committed key/
/** The WebAuthn challenge check in `webauthn.nr`, which carries no message. */
const WRONG_CHALLENGE =
  /Cannot satisfy constraint 'assert\(challenge_base64\[i\] == client_data_json\[36 \+ i\]\)'/
const DUPLICATE_NULLIFIER = "Invalid tx: Existing nullifier"

/** Witness layout: x (32) ‖ y (32) ‖ signature (64) ‖ … */
const SIGNATURE_INDEX = 64

const PATHS = ["entrypoint", "entrypoint_with_intent", "authorize_intents"] as const
type Path = (typeof PATHS)[number]

let h: ZkMoneyHarness

/**
 * Builds a transaction in which `account` checks `signer`'s signature on `path`. The two entrypoints
 * run as the account's own call; `authorize_intents` is called by the unrelated account, so the
 * account's entrypoint does not run in that transaction.
 */
async function buildOn(
  path: Path,
  account: ObsidionAccount,
  signer: SoftwareWebauthnKey,
): Promise<ProvenTx> {
  if (path === "authorize_intents") return buildAuthorizeIntents(h, account.getAddress(), signer)
  account.setAuthProvider(signer.provider())
  const intents = path === "entrypoint_with_intent" ? [unusedIntent()] : []
  return buildCheapCall(h.wallet, account.getAddress(), intents)
}

/** A fresh account with `backup` added and mined. */
async function accountWithBackup() {
  const original = new SoftwareWebauthnKey()
  const backup = new SoftwareWebauthnKey()
  const account = await createAccount(h.wallet, original)
  const address = account.getAddress()
  await addSigner(h, address, backup, original)
  return { account, address, original, backup }
}

const anchorOf = (tx: ProvenTx) => tx.data.constants.anchorBlockHeader.globalVariables

/** `witness` filed under another request hash, as a client that picks its own witnesses can. */
const under = (requestHash: Fr, witness: AuthWitness) =>
  new AuthWitness(requestHash, witness.witness)

function withCorruptedSignature(witness: AuthWitness): AuthWitness {
  const fields = [...witness.witness]
  const index = SIGNATURE_INDEX + 16
  fields[index] = new Fr(fields[index]!.toBigInt() ^ 1n)
  return new AuthWitness(witness.requestHash, fields)
}

function sharedNullifiers(a: ProvenTx, b: ProvenTx): string[] {
  const inA = new Set(a.data.getNonEmptyNullifiers().map((n) => n.toString()))
  return b.data
    .getNonEmptyNullifiers()
    .map((n) => n.toString())
    .filter((n) => inA.has(n))
}

async function warpChainTo(timestamp: bigint): Promise<void> {
  const res = await fetch(SANDBOX_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "nodeDebug_warpL2TimeAtLeastTo",
      params: [Number(timestamp)],
    }),
  })
  const body = (await res.json()) as { error?: { message?: string } }
  if (body.error) throw new Error(`nodeDebug_warpL2TimeAtLeastTo: ${body.error.message}`)
}

beforeAll(async () => {
  h = await setupZkMoney("signers")
}, TIMEOUT)

afterAll(() => h?.restoreContractService())

describe("ZkMoneyAccount revocable signers", { timeout: TIMEOUT }, () => {
  describe.each(PATHS)("%s", (path) => {
    it("accepts the original key and an added key", async () => {
      const { account, original, backup } = await accountWithBackup()

      for (const signer of [original, backup]) {
        const tx = await buildOn(path, account, signer)
        // Only the two intent paths write a note, which tells them from the plain entrypoint.
        expect(tx.data.getNonEmptyNoteHashes()).toHaveLength(path === "entrypoint" ? 0 : 1)
        await land(tx)
      }
    })

    it("a removed key cannot build a transaction", async () => {
      const { account, address, original, backup } = await accountWithBackup()
      await buildOn(path, account, backup)

      await removeSigner(h, address, backup, original)

      await expect(buildOn(path, account, backup)).rejects.toThrow(NO_SIGNER_NOTE)
    })

    it("a key never added cannot build a transaction", async () => {
      const original = new SoftwareWebauthnKey()
      const account = await createAccount(h.wallet, original)
      await buildOn(path, account, original)

      await expect(buildOn(path, account, new SoftwareWebauthnKey())).rejects.toThrow(
        NO_SIGNER_NOTE,
      )
    })

    // The PXE rounds an expiration down to whole hours after the anchor, so the equality holds for
    // any delay from 3600 s up to 7199 s.
    it("expires an hour after the anchor, whichever key signed", async () => {
      const { account, original, backup } = await accountWithBackup()

      for (const signer of [original, backup]) {
        const tx = await buildOn(path, account, signer)
        expect(tx.data.expirationTimestamp).toBe(anchorOf(tx).timestamp + DELAY)
      }
    })

    it("a transaction an added key built before its removal still lands", async () => {
      const { account, address, original, backup } = await accountWithBackup()
      const built = await buildOn(path, account, backup)

      const removal = await removeSigner(h, address, backup, original)
      expect(anchorOf(built).blockNumber).toBeLessThan(removal.blockNumber)
      await expect(buildOn(path, account, backup)).rejects.toThrow(NO_SIGNER_NOTE)

      const receipt = await land(built)
      expect(receipt.blockNumber).toBeGreaterThan(removal.blockNumber)
    })
  })

  // The control for the `authorize_intents` expiry: that transaction differs from this one only in
  // the call the unrelated account makes.
  it("a transaction that does not touch the account expires more than an hour after its anchor", async () => {
    const tx = await buildCheapCall(h.wallet, h.caller)

    expect(tx.data.expirationTimestamp).toBeGreaterThan(anchorOf(tx).timestamp + DELAY)
  })

  it("after a removal the original key still sends on every path", async () => {
    const { account, address, original, backup } = await accountWithBackup()
    await removeSigner(h, address, backup, original)

    for (const path of PATHS) await land(await buildOn(path, account, original))
  })

  describe("signer management", () => {
    it("an unrelated account adds and later removes a signer with the original key's signature", async () => {
      const original = new SoftwareWebauthnKey()
      const backup = new SoftwareWebauthnKey()
      const account = await createAccount(h.wallet, original)
      const address = account.getAddress()
      expect(h.caller.equals(address)).toBe(false)

      await addSigner(h, address, backup, original)
      await buildOn("entrypoint", account, backup)

      await removeSigner(h, address, backup, original)
      await expect(buildOn("entrypoint", account, backup)).rejects.toThrow(NO_SIGNER_NOTE)
    })

    it("an added key's signature is refused for add_signer and for remove_signer", async () => {
      const { address, backup } = await accountWithBackup()
      const other = new SoftwareWebauthnKey()

      const add = await signerChangeWitness(h, address, SIGNER_OP_ADD, other, backup)
      await expect(buildAddSigner(h, address, other, add)).rejects.toThrow(NOT_COMMITTED_KEY)

      const remove = await signerChangeWitness(h, address, SIGNER_OP_REMOVE, backup, backup)
      await expect(buildRemoveSigner(h, address, backup, remove)).rejects.toThrow(NOT_COMMITTED_KEY)
    })

    it("a corrupted signature under the original key is refused as an invalid signature", async () => {
      const { address, original, backup } = await accountWithBackup()
      const other = new SoftwareWebauthnKey()

      const add = await signerChangeWitness(h, address, SIGNER_OP_ADD, other, original)
      await expect(buildAddSigner(h, address, other, withCorruptedSignature(add))).rejects.toThrow(
        /add_signer validation failed/,
      )
      await buildAddSigner(h, address, other, add)

      const remove = await signerChangeWitness(h, address, SIGNER_OP_REMOVE, backup, original)
      await expect(
        buildRemoveSigner(h, address, backup, withCorruptedSignature(remove)),
      ).rejects.toThrow(/remove_signer validation failed/)
      await buildRemoveSigner(h, address, backup, remove)
    })

    // In the three cases below the signature is filed under the request hash the function asks for,
    // and the function's own signature under that hash is accepted.
    it("the original key's signature for adding a key does not remove that key", async () => {
      const { address, original, backup } = await accountWithBackup()
      const add = await signerChangeWitness(h, address, SIGNER_OP_ADD, backup, original)
      const remove = await signerChangeWitness(h, address, SIGNER_OP_REMOVE, backup, original)

      await expect(
        buildRemoveSigner(h, address, backup, under(remove.requestHash, add)),
      ).rejects.toThrow(WRONG_CHALLENGE)
      await buildRemoveSigner(h, address, backup, remove)
    })

    it("the original key's signature for adding one key does not add another", async () => {
      const { address, original, backup } = await accountWithBackup()
      const other = new SoftwareWebauthnKey()
      const addBackup = await signerChangeWitness(h, address, SIGNER_OP_ADD, backup, original)
      const addOther = await signerChangeWitness(h, address, SIGNER_OP_ADD, other, original)

      await expect(
        buildAddSigner(h, address, other, under(addOther.requestHash, addBackup)),
      ).rejects.toThrow(WRONG_CHALLENGE)
      await buildAddSigner(h, address, other, addOther)
    })

    it("the original key's signature for one account is refused by another account with the same original key", async () => {
      const original = new SoftwareWebauthnKey()
      const backup = new SoftwareWebauthnKey()
      const first = (await createAccount(h.wallet, original)).getAddress()
      const second = (await createAccount(h.wallet, original)).getAddress()
      expect(first.equals(second)).toBe(false)

      const forFirst = await signerChangeWitness(h, first, SIGNER_OP_ADD, backup, original)
      const forSecond = await signerChangeWitness(h, second, SIGNER_OP_ADD, backup, original)
      await land(await buildAddSigner(h, first, backup, forFirst))

      await expect(
        buildAddSigner(h, second, backup, under(forSecond.requestHash, forFirst)),
      ).rejects.toThrow(WRONG_CHALLENGE)
      await buildAddSigner(h, second, backup, forSecond)
    })

    // The contract asserts nothing here: both adds emit the key's initialization nullifier, and the
    // node refuses the second.
    it("a signer cannot be added twice", async () => {
      const original = new SoftwareWebauthnKey()
      const backup = new SoftwareWebauthnKey()
      const address = (await createAccount(h.wallet, original)).getAddress()
      const witness = await signerChangeWitness(h, address, SIGNER_OP_ADD, backup, original)
      const first = await buildAddSigner(h, address, backup, witness)
      await land(first)

      const second = await buildAddSigner(h, address, backup, witness)
      expect(sharedNullifiers(first, second)).toHaveLength(1)
      await expect(second.send()).rejects.toThrow(DUPLICATE_NULLIFIER)
    })

    it("a removed signer cannot be added again", async () => {
      const original = new SoftwareWebauthnKey()
      const backup = new SoftwareWebauthnKey()
      const address = (await createAccount(h.wallet, original)).getAddress()
      const witness = await signerChangeWitness(h, address, SIGNER_OP_ADD, backup, original)
      const first = await buildAddSigner(h, address, backup, witness)
      await land(first)
      await removeSigner(h, address, backup, original)

      const again = await buildAddSigner(h, address, backup, witness)
      expect(sharedNullifiers(first, again)).toHaveLength(1)
      await expect(again.send()).rejects.toThrow(DUPLICATE_NULLIFIER)
    })
  })

  describe.skipIf(process.env.ZKMONEY_WARP !== "1")("expiry (moves the chain's clock)", () => {
    it("a transaction built before the removal is refused once the chain is past its expiration", async () => {
      const { account, address, original, backup } = await accountWithBackup()
      const stale: ProvenTx[] = []
      for (const path of PATHS) stale.push(await buildOn(path, account, backup))
      const expiration = stale.reduce(
        (latest, tx) =>
          tx.data.expirationTimestamp > latest ? tx.data.expirationTimestamp : latest,
        0n,
      )
      const anchor = stale[0]!.data.constants.anchorBlockHeader

      const removal = await removeSigner(h, address, backup, original)
      for (const tx of stale) expect(await h.node.isValidTx(tx)).toEqual({ result: "valid" })

      await warpChainTo(expiration + 1n)
      const latest = await h.node.getBlockData("latest")
      expect(latest!.header.globalVariables.timestamp).toBeGreaterThan(expiration)

      for (const tx of stale) {
        expect(await h.node.isValidTx(tx)).toEqual({
          result: "invalid",
          reason: [TX_ERROR_INVALID_EXPIRATION_TIMESTAMP],
        })
        await expect(tx.send()).rejects.toThrow(/Invalid expiration timestamp/)
      }

      // The chain the stale transactions were built on is intact: only their expiration explains
      // the refusal.
      const removalNow = await h.node.getTxReceipt(removal.txHash)
      expect(removalNow.isMined() && removalNow.blockHash.equals(removal.blockHash)).toBe(true)
      const anchorNow = await h.node.getBlockData(anchor.globalVariables.blockNumber)
      expect(anchorNow!.blockHash.equals(await anchor.hash())).toBe(true)

      await land(await buildOn("entrypoint", account, original))
    })
  })
})
