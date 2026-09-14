import { readFileSync } from "node:fs"
import { expect, test } from "@playwright/test"
import { attachedMessage } from "../e2e/message"
import { fromPublicInputs } from "../../src/prove/tree/claim"
import { CLAIM_FIELDS } from "../../src/prove/tree/constants"
import { PDF_PROOF_REVISION, type ProofJob } from "../../src/prove/queue/store"
import { loadExtension, stubGmailSession } from "./harness"

const ID = "pdf-refresh-test"
const REFUSAL = "node 8's /Resources is not inline; the proof reads inline resources"
const RECORDS = JSON.parse(
  readFileSync(new URL("../fixtures/corpus/keys.json", import.meta.url), "utf8"),
).records

for (const savedStatus of ["done", "failed"] as const)
  test(`refreshes an older PDF ${savedStatus} refusal once and retries a service result through the extension's prover setting`, async () => {
  const ext = await loadExtension()
  try {
    await stubGmailSession(ext, [{ id: ID, raw: attachedMessage().raw }], RECORDS)
    const claim = fromPublicInputs(Array(CLAIM_FIELDS).fill("0x0"))
    const proof = {
      id: ID,
      leaves: [{ claim }],
      attachment: {
        stream: {
          proved: true,
          proof: { seams: { verifies: true, decodedBytes: true, window: true, closed: true } },
        },
        pages: { proved: true, proof: { open: [], roots: [{}], budget: 4 } },
        objects: { proved: false, refusal: REFUSAL },
      },
    }
    await ext.worker.evaluate(
      async ({ id, proof, savedStatus }) => {
        // Hold execution at the queue boundary: this test checks the real page and keeper, not ZK cost.
        chrome.offscreen.hasDocument = async () => true
        await chrome.storage.local.clear()
        await chrome.storage.local.set({
          "prove.index": [id],
          [`prove.job.${id}`]: {
            id,
            status: savedStatus,
            error: savedStatus === "failed" ? "the PDF proof requires one empty text part" : null,
            resultBytes: 100,
            startedAt: 1,
            finishedAt: 60001,
          },
          [`prove.result.${id}`]: proof,
        })
      },
      { id: ID, proof, savedStatus },
    )

    const page = await ext.context.newPage()
    await page.addInitScript((id) => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime)
      chrome.runtime.sendMessage = ((message: { type: string }) => {
        if (message.type !== "VERIFY_MESSAGE") return send(message)
        return Promise.resolve({
          ok: true,
          data: {
            id,
            aligned: true,
            signed: true,
            payeeDomain: "supplier.example",
            bodyHash: btoa("\0".repeat(32)),
            amount: { value: "10.00", currency: "EUR", source: "pdf" },
            iban: "DE89370400440532013000",
            payoutSource: "pdf",
          },
        })
      }) as typeof chrome.runtime.sendMessage
    }, ID)
    await page.goto(`chrome-extension://${ext.extensionId}/pay.html#${ID}`)
    const job = () =>
      ext.worker.evaluate(
        async (id) =>
          (await chrome.storage.local.get(`prove.job.${id}`))[`prove.job.${id}`] as ProofJob,
        ID,
      )
    await expect.poll(async () => (await job()).status).toBe("queued")
    expect((await job()).pdfRevision).toBe(PDF_PROOF_REVISION)
    await expect(page.locator("#prove-status")).not.toContainText(REFUSAL)
    expect(
      await ext.worker.evaluate(
        async (id) => (await chrome.storage.local.get(`prove.result.${id}`))[`prove.result.${id}`],
        ID,
      ),
    ).toBeNull()

    const take = () =>
      page.evaluate(() => chrome.runtime.sendMessage({ channel: "invoice-prove", kind: "take" }))
    expect((await take()).prover).toEqual({ where: "local" })

    // A current run with a refusal remains visible; it must not continually enqueue itself.
    await ext.worker.evaluate(
      async ({ id, proof, revision }) => {
        const key = `prove.job.${id}`
        const old = (await chrome.storage.local.get(key))[key] as ProofJob
        // The saved result came from a service; the retry goes where the extension is set now.
        await chrome.storage.local.set({
          "prover.config": { where: "local" },
          [key]: {
            ...old,
            status: "done",
            pdfRevision: revision,
            resultBytes: 100,
            finishedAt: Date.now(),
          },
          [`prove.result.${id}`]: proof,
        })
      },
      { id: ID, proof, revision: PDF_PROOF_REVISION },
    )
    await expect(page.locator("#prove-status")).toContainText(`PDF objects: ${REFUSAL}`)
    await expect(page.locator("#prove-status")).toContainText("complete signed-body file binding")
    await expect(page.locator("#prove-again")).toBeEnabled()
    await expect(page.locator("#pay-service")).toBeDisabled()
    await expect(page.locator("#payout-status")).toHaveText("Payout blocked: invoice proof unavailable")
    expect((await job()).status).toBe("done")

    await page.getByRole("button", { name: "Retry proof" }).click()
    await expect.poll(async () => (await job()).status).toMatch(/^(queued|running)$/)
    await expect(page.locator("#prove-where")).toHaveText("Proofs are made in this browser")
    expect((await take()).prover).toEqual({ where: "local" })
    await expect(page.locator("#prove-status")).not.toContainText(REFUSAL)
    await expect(page.locator("#payout-status")).toHaveText("Payout pending")
    await expect(page.locator("#pay-service")).toBeEnabled()
    await expect(page.locator("#pay-service-link")).toBeHidden()
  } finally {
    await ext.close()
  }
})
