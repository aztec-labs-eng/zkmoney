/**
 * The card client against a running Card System and a running Aztec node: set up the Vault, find it
 * again as a new device, apply, turn the card on, fund, lock, withdraw fast and withdraw alone.
 *
 * It runs only when `CARD_E2E_API_URL` (the card-api origin) and `AZTEC_NODE_URL` are set. The
 * coordinator's e2e also sets `CARD_E2E_FIXTURE`: the path of an ES module that owns the stack the
 * Card System runs on, and exports `setup(): Promise<CardE2eFixture>`. The fixture holds what a
 * test cannot make on its own: the funded account on the program's token, the enclave signer that
 * is registered on that token, and the Card System services that the test steps by hand.
 *
 * Run: `CARD_E2E_API_URL=… AZTEC_NODE_URL=… CARD_E2E_FIXTURE=… pnpm test:e2e`.
 */
import { pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import type { CardClient, IdentityProofProvider } from "@obsidion/front-core/headless"
import { buildCardClient, type CardClientParts } from "../../src/flows/card/cardWiring"

export interface CardE2eFixture {
  /** The wallet, account, token, enclave signer, master secret and program values of the run. */
  parts: Omit<CardClientParts, "write">
  /** The identity proof that the Card System's verifier accepts. */
  identity: IdentityProofProvider
  /** Moves the chain's clock forward by `seconds`, so a delay on chain can pass. */
  advanceTime(seconds: number): Promise<void>
  /** Runs the Card System's services once: vault-sync, card-ops and the settler. */
  stepCardSystem(): Promise<void>
}

const apiUrl = process.env.CARD_E2E_API_URL
const nodeUrl = process.env.AZTEC_NODE_URL
const fixturePath = process.env.CARD_E2E_FIXTURE
const TIMEOUT = 30 * 60_000

/** Each write runs at once, with no operations store: the test is the whole session. */
const write: CardClientParts["write"] = async (_summary, run) => {
  await run({ operationId: `card-e2e-${Date.now()}`, kind: "send", onTxHash: async () => {} })
}

describe.skipIf(!apiUrl || !nodeUrl)("card client against the Card System (e2e)", () => {
  it(
    "runs the card flows",
    async () => {
      if (!fixturePath) {
        throw new WalletError(
          "invariant",
          "CARD_E2E_FIXTURE is not set: point it at the module that owns the e2e stack",
        )
      }
      const mod = (await import(pathToFileURL(fixturePath).href)) as {
        setup(): Promise<CardE2eFixture>
      }
      const fixture = await mod.setup()
      const make = async (): Promise<CardClient> =>
        (
          await buildCardClient({
            ...fixture.parts,
            program: { ...fixture.parts.program, cardApiUrl: apiUrl! },
            write,
          })
        ).client

      // A new account has no Vault. The wallet deploys it and tells the Card System.
      const device = await make()
      expect(await device.find()).toBeUndefined()
      const vault = await device.setUp()

      // A new device derives the same Vault from the same secret, with no Card System record.
      const other = await make()
      expect((await other.find())?.address).toBe(vault.address)
      await fixture.stepCardSystem()

      // Apply, get the card issued, and attach it.
      await device.apply(fixture.identity, new Date().toISOString())
      await fixture.stepCardSystem()
      let status = await device.status()
      expect(status.card?.status).toBe("issued")
      await device.attachCard(status.card!.cardId)
      await fixture.stepCardSystem()
      status = await device.status()
      expect(status.card?.status).toBe("active")

      // Fund: a plain token transfer to the Vault, counted once the chain finalizes it.
      await device.fund(5_000n)
      await fixture.stepCardSystem()
      expect(await device.chainBalanceCents()).toBe(5_000n)
      status = await device.status()
      expect(status.balances.tokensCents).toBeGreaterThan(0n)

      // Lock and unlock at once.
      await device.lock()
      expect((await device.status()).card?.userLocked).toBe(true)
      await device.unlock()
      expect((await device.status()).card?.userLocked).toBe(false)

      // Fast withdrawal: the Card System co-signs and the wallet sends the Vault call.
      await device.withdrawFast(1_000n)
      await fixture.stepCardSystem()
      expect(await device.chainBalanceCents()).toBe(4_000n)

      // Caps: a request shows as pending until its delay passes.
      await device.requestCaps(100n, 200n)
      expect((await device.limits()).caps.pending).toBeDefined()

      // Independent withdrawal: request, wait out the exit delay, pay out. No Card System call.
      await device.requestExit(4_000n)
      const open = (await device.limits()).exit
      expect(open?.requestedCents).toBe(4_000n)
      await fixture.advanceTime(Number(fixture.parts.program.exitDelay) + 3_700)
      await device.exit()
      expect(await device.chainBalanceCents()).toBe(0n)
    },
    TIMEOUT,
  )
})
