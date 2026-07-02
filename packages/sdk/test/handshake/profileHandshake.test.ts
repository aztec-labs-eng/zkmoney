/**
 * Profiles the leg-1 non-interactive handshake txs (nonInteractiveHandshake.test.ts) step by
 * step on the upstream v5 `Token` (same contract as leg 1). Three txs are profiled (gates mode,
 * no proving) and then sent for real:
 *
 *   1. transfer #1 — first contact: account init + handshake bootstrap fold in
 *   2. spend-back  — recipient's first tx from PXE B (reverse-direction bootstrap)
 *   3. transfer #2 — established handshake (steady state)
 *
 * Between #1 and the spend-back, the recipient's PXE proves discovery: balance via pure sync and
 * sender identification from the private `Transfer{from,to,amount}` event. Results are written to
 * docs/handshake/leg1-tx-profiles.md.
 *
 * Requires a live sandbox: `aztec start --local-network`.
 */
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Contract } from "@aztec/aztec.js/contracts"
import { BlockNumber } from "@aztec/foundation/branded-types"
import { TokenContract, TokenContractArtifact } from "@aztec/noir-contracts.js/Token"
import { TIMEOUT } from "../utils/index.js"
import { profile } from "../utils/profiler.js"
import { setupTest, setupAdditionalPXE } from "../utils/helper.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { ContractService, ObsidionAccount } from "../../src/index.js"
import { createFreshAccount, ensureHandshakeRegistryPublished } from "./helpers.js"

const MINT = 100n * 10n ** 18n
const SEND_1 = 10n * 10n ** 18n
const SPEND_BACK = 4n * 10n ** 18n
const SEND_2 = 5n * 10n ** 18n

const OUTPUT_PATH = fileURLToPath(
  new URL("../../../../docs/handshake/leg1-tx-profiles.md", import.meta.url),
)

interface TransferEventFields {
  from: { toString(): string }
  to: { toString(): string }
  amount: bigint
}

type Profiled = { steps: { id: number; method: string; gateCount: number }[]; totalGateCount: number }

let node: Awaited<ReturnType<typeof setupTest>>["node"]
let walletA: ObsidionWalletTest
let walletB: ObsidionWalletTest
let funder: ObsidionAccount
let sender: ObsidionAccount
let recipient: ObsidionAccount
let tokenA: TokenContract
let tokenB: TokenContract

async function privateBalance(token: TokenContract, owner: { toString(): string }) {
  const res: any = await token.methods
    .balance_of_private(owner as any)
    .simulate({ from: owner as any })
  return BigInt(res?.result ?? res)
}

function renderProfile(title: string, profiled: Profiled): string {
  const rows = profiled.steps
    .map((s) => `| ${s.id} | \`${s.method}\` | ${s.gateCount.toLocaleString("en-US")} |`)
    .join("\n")
  return [
    `## ${title}`,
    "",
    "| # | Step | Gates |",
    "|---|------|------:|",
    rows,
    `| | **TOTAL** | **${profiled.totalGateCount.toLocaleString("en-US")}** |`,
    "",
  ].join("\n")
}

beforeAll(async () => {
  const setup = await setupTest()
  node = setup.node
  walletA = setup.wallet
  ;({ account: funder } = await createFreshAccount(walletA))
  const deployment = Contract.deploy(
    walletA,
    TokenContractArtifact,
    [funder.getAddress(), "Spike Token", "SPK", 18n],
    "constructor",
  )
  const deployResult = await deployment.send({ from: funder.getAddress() } as any)
  tokenA = deployResult.contract as TokenContract
  const tokenInstance = await deployment.getInstance()
  ;({ account: sender } = await createFreshAccount(walletA))
  await tokenA.methods
    .mint_to_private(sender.getAddress(), MINT)
    .send({ from: funder.getAddress() } as any)
  await ensureHandshakeRegistryPublished(walletA, funder.getAddress())

  // Recipient keys live on PXE B only — same first-contact shape as leg 1.
  const setupB = await setupAdditionalPXE(node)
  walletB = setupB.wallet
  ;({ account: recipient } = await createFreshAccount(walletB))
  await ensureHandshakeRegistryPublished(walletB, setupB.accounts[0]!.getAddress())
  await walletB.pxe.registerContract({ instance: tokenInstance, artifact: TokenContractArtifact })
  tokenB = TokenContract.at(tokenA.address, walletB)
}, TIMEOUT)

afterAll(() => {
  ContractService.resetInstance()
})

describe("profile: leg-1 handshake txs", () => {
  it(
    "profiles first contact, discovery + sender-identification on PXE B, spend-back, steady state",
    async () => {
      // --- Tx 1: first contact (account init + handshake bootstrap fold into this one tx) ---
      const transfer1 = tokenA.methods.transfer_in_private(
        sender.getAddress(),
        recipient.getAddress(),
        SEND_1,
        0,
      )
      const profile1 = await profile(transfer1, { from: sender.getAddress() })
      await transfer1.send({ from: sender.getAddress() })

      // --- Discovery on PXE B: balance via pure sync ---
      const recipientBalance = await privateBalance(tokenB, recipient.getAddress())
      expect(recipientBalance).toBe(SEND_1)

      // --- Tx 2: spend-back — recipient's first tx, sent from PXE B ---
      const spendBack = tokenB.methods.transfer_in_private(
        recipient.getAddress(),
        sender.getAddress(),
        SPEND_BACK,
        0,
      )
      const profileSpendBack = await profile(spendBack, { from: recipient.getAddress() })
      await spendBack.send({ from: recipient.getAddress() })
      const senderBalanceAfterReturn = await privateBalance(tokenA, sender.getAddress())
      expect(senderBalanceAfterReturn).toBe(MINT - SEND_1 + SPEND_BACK)

      // --- Tx 3: steady state — sender reuses the established handshake, this time via
      // `transfer`, which also emits the private Transfer{from,to,amount} event. The event is
      // delivered onchain_unconstrained, which tags onto the handshake committed by tx 1 —
      // making it (and the notes) pure-sync discoverable. (`transfer_in_private` emits no
      // event, and a FIRST-contact `transfer` would fall back to legacy sender-scoped tags.)
      const transfer2 = tokenA.methods.transfer(recipient.getAddress(), SEND_2)
      const profile2 = await profile(transfer2, { from: sender.getAddress() })
      await transfer2.send({ from: sender.getAddress() })
      const recipientFinal = await privateBalance(tokenB, recipient.getAddress())
      expect(recipientFinal).toBe(SEND_1 - SPEND_BACK + SEND_2)

      // --- Sender identification on PXE B: recover who paid from the Transfer event alone ---
      const currentBlock = await node.getBlockNumber()
      const events = await walletB.getPrivateEvents<TransferEventFields>(
        TokenContract.events.Transfer,
        {
          contractAddress: tokenA.address,
          fromBlock: BlockNumber(1),
          toBlock: BlockNumber(currentBlock + 1),
          scopes: [recipient.getAddress()],
        },
      )
      const incoming = events.filter(
        ({ event }) =>
          event.to.toString() === recipient.getAddress().toString() &&
          BigInt(event.amount) === SEND_2,
      )
      expect(incoming).toHaveLength(1)
      const senderFromEvent = incoming[0]!.event.from.toString()
      expect(senderFromEvent).toBe(sender.getAddress().toString())

      // --- Results file ---
      const doc = [
        "# Leg-1 handshake tx profiles",
        "",
        "Generated by `packages/sdk/test/handshake/profileHandshake.test.ts` (gates mode,",
        "no proving) against a live sandbox. Upstream v5 `Token` — the leg-1 contract shape:",
        "`transfer_in_private` notes are `onchain_constrained`; `transfer` adds the",
        "`Transfer{from,to,amount}` event (all `onchain_unconstrained`, see caveat below).",
        "",
        renderProfile(
          "Tx 1 — sender transfer #1 (first contact: account init + handshake bootstrap)",
          profile1,
        ),
        renderProfile(
          "Tx 2 — recipient spend-back (first recipient tx, from PXE B, reverse bootstrap)",
          profileSpendBack,
        ),
        renderProfile(
          "Tx 3 — sender transfer #2 via `transfer` (established handshake + Transfer event)",
          profile2,
        ),
        "## Discovery assertions (PXE B, pure sync)",
        "",
        `- Recipient balance after tx 1: \`${recipientBalance}\` (= send amount, no registerSender, no offchain message)`,
        `- Sender identified from the private \`Transfer\` event of tx 3: \`${senderFromEvent}\``,
        `- Sender address (ground truth): \`${sender.getAddress().toString()}\``,
        `- Sender balance after spend-back (discovered on PXE A via pure sync): \`${senderBalanceAfterReturn}\``,
        `- Recipient balance after tx 3: \`${recipientFinal}\``,
        "",
        "## Event-emission caveat (upstream v5 Token)",
        "",
        "`transfer_in_private` (used for tx 1 + spend-back) delivers notes `onchain_constrained`",
        "but emits NO Transfer event. `transfer` (tx 3) emits the event, but delivers everything",
        "`onchain_unconstrained` — discoverable by pure sync only once a handshake is already",
        "committed (tx 1 here). A first-contact `transfer` would fall back to legacy",
        "sender-scoped tags and stay invisible without `registerSender`.",
        "",
      ].join("\n")
      writeFileSync(OUTPUT_PATH, doc)
      console.log(`[profile] results written to ${OUTPUT_PATH}`)
    },
    TIMEOUT * 2,
  )
})
