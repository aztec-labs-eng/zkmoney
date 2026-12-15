// @vitest-environment node
/**
 * Drives a real Vault on a local network through the wallet's own `CardVaultClient` and Card API
 * client. Skipped unless CARD_LIVE_NODE is set. Env:
 *   CARD_LIVE_NODE            Aztec node URL
 *   CARD_LIVE_API, CARD_LIVE_SIM, CARD_LIVE_AUTH_PRIV   as in live.e2e.test.ts
 *   CARD_LIVE_VAULT           the Vault address
 *   CARD_LIVE_VAULT_SECRET    the Vault secret key (Fr hex)
 *   CARD_LIVE_VAULT_ARTIFACT  path to vault-Vault.json
 *   CARD_LIVE_ACCOUNT_SECRET, CARD_LIVE_ACCOUNT_SALT   (Fr hex), CARD_LIVE_ACCOUNT_SIGNING_KEY (Fq hex)
 *     the user's Schnorr account (EmbeddedWallet.createSchnorrInitializerlessAccount)
 *
 * `@aztec-labs/wallets` is not a dependency of this package. The test loads the copy that the
 * l1-deployer package already installs, so the lockfile stays as it is.
 */
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { loadContractArtifact } from "@aztec-labs/aztec.js/abi"
import { Fq, Fr } from "@aztec-labs/aztec.js/fields"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"
import { createCardApi } from "../../src/card/cardApi"
import { authKeyFromPrivate } from "../../src/card/derivations"
import {
  createCardVaultClient,
  DEFAULT_DELAYS,
  type VaultChain,
  type VaultMethod,
} from "../../src/card/vaultClient"

const env = process.env
const live = env.CARD_LIVE_NODE ? describe : describe.skip
const need = (name: string): string => {
  const v = env[name]
  if (!v) throw new Error(`${name} is not set`)
  return v
}
const WITHDRAW_TIMEOUT_MS = 300_000
const ADDRESS_ARG: Partial<Record<VaultMethod, number>> = {
  set_controller: 0,
  recover: 0,
  set_signer_registry: 0,
}

async function embeddedWallet() {
  const entry = path.resolve(
    fileURLToPath(new URL(".", import.meta.url)),
    "../../../tooling/l1-deployer/node_modules/@aztec-labs/wallets/dest/embedded/entrypoints/node.js",
  )
  const { EmbeddedWallet } = (await import(pathToFileURL(entry).href)) as {
    EmbeddedWallet: { create(node: unknown, options: unknown): Promise<any> }
  }
  return EmbeddedWallet.create(createAztecNodeClient(need("CARD_LIVE_NODE")), {
    ephemeral: true,
    dataDirectory: mkdtempSync(path.join(tmpdir(), "card-live-")),
    pxe: { proverEnabled: false },
  })
}

live("card live chain e2e", () => {
  it(
    "changes caps and withdraws through CardVaultClient and the Card API",
    async () => {
      const wallet = await embeddedWallet()
      const node = createAztecNodeClient(need("CARD_LIVE_NODE"))
      const account = await wallet.createSchnorrInitializerlessAccount(
        Fr.fromHexString(need("CARD_LIVE_ACCOUNT_SECRET")),
        Fr.fromHexString(need("CARD_LIVE_ACCOUNT_SALT")),
        Fq.fromHexString(need("CARD_LIVE_ACCOUNT_SIGNING_KEY")),
      )
      const from = account.address as AztecAddress
      const vault = AztecAddress.fromStringUnsafe(need("CARD_LIVE_VAULT"))
      const artifact = loadContractArtifact(
        JSON.parse(readFileSync(need("CARD_LIVE_VAULT_ARTIFACT"), "utf8")),
      )
      const instance = await node.getContract(vault)
      if (!instance) throw new Error("the Vault is not deployed on this node")
      await wallet.registerContract(instance, artifact, Fr.fromHexString(need("CARD_LIVE_VAULT_SECRET")))
      const contract = Contract.at(vault, artifact, wallet)

      const read = async (method: string, ...args: unknown[]) =>
        (await contract.methods[method]!(...args).simulate({ from })).result as any
      const listCount = async (list: bigint) => Number(await read("list_count", list))

      const chain: VaultChain = {
        l2Time: async () =>
          Number((await node.getBlockData("latest"))!.header.globalVariables.timestamp),
        deployVault: async () => {
          throw new Error("the Vault is already deployed")
        },
        transferToVault: async () => {
          throw new Error("this test does not fund")
        },
        // The last entry of timed list 1 that has taken effect: `effective_at <= now - 1`.
        controllerIndex: async () => {
          const now = Number((await node.getBlockData("latest"))!.header.globalVariables.timestamp)
          const count = await listCount(1n)
          let current = 0
          for (let i = 0; i < count; i++) {
            const entry = await read("list_entry", 1n, BigInt(i))
            if (Number(entry.effective_at) <= now - 1) current = i
          }
          return current
        },
        callVault: async (_vault, method, args) => {
          const typed = args.map((arg, i) =>
            typeof arg !== "string"
              ? arg
              : ADDRESS_ARG[method] === i
              ? AztecAddress.fromStringUnsafe(arg)
              : Fr.fromString(arg),
          )
          const sent = await contract.methods[method]!(...typed).send({
            from,
            additionalScopes: [vault],
          })
          return { txHash: String(sent.receipt?.txHash ?? "") }
        },
      }

      // The API follows the L2 clock, which runs ahead of the wall clock.
      // Read the L2-following clock again every 2 s: the local L2 clock runs faster than the wall clock.
      const clockUrl = `${need("CARD_LIVE_SIM").replace(/\/$/, "")}/sim/clock`
      let clockNow = ((await (await fetch(clockUrl)).json()) as { now: number }).now
      let read0 = Date.now()
      const clockTimer = setInterval(() => {
        void fetch(clockUrl)
          .then((r) => r.json() as Promise<{ now: number }>)
          .then((c) => {
            clockNow = c.now
            read0 = Date.now()
          })
          .catch(() => {})
      }, 2000)
      clockTimer.unref?.()
      const api = createCardApi({
        baseUrl: need("CARD_LIVE_API").replace(/\/$/, ""),
        nowSeconds: () => Math.floor(clockNow + (Date.now() - read0) / 1000),
        fetch: (url, init) => fetch(url, init),
        key: await authKeyFromPrivate(need("CARD_LIVE_AUTH_PRIV")),
      })
      const config = await api.config()
      const client = createCardVaultClient(chain, {
        randomField: () => Fr.random(),
        wiring: async () => ({
          token: config.token,
          batcher: config.batcher,
          signerRegistry: config.signerRegistry,
          delays: { ...DEFAULT_DELAYS, ...config.delays },
        }),
      })

      // (1) A direct change adds an entry to the caps list. It applies after the delay.
      const capsBefore = await listCount(2n)
      const caps = await client.setCaps(vault.toString(), {
        perTxn: 700n * 10n ** 18n,
        perDay: 3_000n * 10n ** 18n,
      })
      expect(await listCount(2n)).toBeGreaterThan(capsBefore)
      expect(caps.effectiveAt).toBeGreaterThan(await chain.l2Time())

      // (2) A fast withdrawal: the Vault request, then the reservation, then wait for the payout.
      const amount = 5n * 10n ** 18n
      const { requestId } = await client.requestWithdrawal(vault.toString(), amount)
      await api.withdrawals.create({ requestId: requestId.toString(), amount: amount.toString() })
      const deadline = Date.now() + WITHDRAW_TIMEOUT_MS
      let status = ""
      while (Date.now() < deadline) {
        const found = (await api.withdrawals.list()).withdrawals.find(
          (w) => w.requestId === requestId.toString(),
        )
        status = found?.status ?? ""
        if (status === "done" || status === "executed") break
        if (status === "failed" || status === "expired") break
        await new Promise((r) => setTimeout(r, 5_000))
      }
      expect(["done", "executed"]).toContain(status)
    },
    600_000,
  )
})
