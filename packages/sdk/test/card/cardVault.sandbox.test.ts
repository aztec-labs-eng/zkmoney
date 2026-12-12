/**
 * The card Vault service on the sandbox, with the wallet's own token and enclave: it creates the
 * Vault from an MSK, finds it again from the chain, deposits in one transaction through the TEE
 * two-pass flow, and reads the notes back. The Card System's registries and Batcher are not
 * deployed: the Vault only names their addresses until a card payment or a co-signed withdrawal
 * calls them. Needs the Aztec sandbox on :8080 and anvil on :8545 (`pnpm test:sandbox`).
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { beforeAll, describe, expect, it } from "vitest"
import { cardCommitment, publicKeyOf, recoveryKey } from "../../src/card/cardKeys"
import { CardVaultService, type CardAccount } from "../../src/card/CardVaultService"
import { NEVER } from "../../src/card/vaultView"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"

const DAI = 10n ** 18n

describe("CardVaultService (sandbox)", () => {
  let service: CardVaultService
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  const msk = Fr.random()

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
    const user = sandbox.accounts[0]!
    const account: CardAccount = {
      getAddress: () => user.getAddress(),
      makeSpendMetadataResolver: async () => sandbox.resolveSpendMetadata,
      makeDepositSpendMetadataResolver: async () => sandbox.resolveDepositSpendMetadata,
    }
    service = new CardVaultService(
      sandbox.wallet,
      account,
      sandbox.tokenService,
      sandbox.teeSigner,
      msk,
      {
        batcher: await AztecAddress.random(),
        signerRegistry: await AztecAddress.random(),
        cosignerRegistry: await AztecAddress.random(),
        maxNote: 1_000_000n * DAI,
      },
    )
  })

  it("finds no Vault before the first one is created", async () => {
    expect(await service.isInitialized(0)).toBe(false)
    expect(await service.findVaults()).toEqual([])
  })

  it("creates the Vault with its first card, and finds it again from the MSK alone", async () => {
    const vault = await service.vault(0)
    const sent = await service.init(vault, {
      salt: vault.salt,
      recovery: await publicKeyOf(await recoveryKey(msk)),
      perTx: 100n * DAI,
      perDay: 300n * DAI,
      images: [],
      card: await cardCommitment("card-1", vault.salt),
    })
    await sent.txPromise

    expect(await service.isInitialized(0)).toBe(true)
    const found = await service.findVaults()
    expect(found.map((v) => v.address.toString())).toEqual([vault.address.toString()])

    const view = await service.read(vault)
    expect(view.caps).toEqual([{ from: 0n, until: NEVER, perTx: 100n * DAI, perDay: 300n * DAI }])
    expect(view.cards.map((c) => c.removedAt)).toEqual([NEVER])
    expect(view.deposits).toBe(0n)
  })

  it("deposits in one transaction and reads the funds back", async () => {
    const vault = await service.vault(0)
    const user = sandbox.accounts[0]!
    const before = await sandbox.tokenService.getBalance(user)
    await (
      await service.deposit(vault, 25n * DAI)
    ).txPromise
    expect((await service.read(vault)).deposits).toBe(25n * DAI)
    expect(before - (await sandbox.tokenService.getBalance(user))).toBe(25n * DAI)
  })

  it("changes the caps and files an independent withdrawal request", async () => {
    const vault = await service.vault(0)
    await (
      await service.setCaps(vault, 50n * DAI, 200n * DAI)
    ).txPromise
    await (
      await service.requestWithdrawal(vault, 5n * DAI)
    ).txPromise
    const view = await service.read(vault)
    expect(view.caps.some((c) => c.until === NEVER && c.perTx === 50n * DAI)).toBe(true)
    expect(view.requests).toHaveLength(1)
    expect(view.requests[0]!.amount).toBe(5n * DAI)
  })
})
