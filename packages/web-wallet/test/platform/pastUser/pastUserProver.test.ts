// @vitest-environment node
/** The web's past-user prover adapter: a wallet off the list comes back as a value, any other failure still throws. */
import { afterEach, describe, expect, it, vi } from "vitest"
import type {
  PastUserProofReply,
  PastUserProofRequest,
} from "../../../src/platform/pastUser/pastUserProof.worker"
import { pastUserListing, provePastUser } from "../../../src/platform/pastUser/pastUserProver"
import { IPHONE_BB_SETTINGS, offMacUserAgent, onMacUserAgent } from "../../support/macUserAgent"
import { WalletError } from "@obsidion/core/errors"

const PROOF = { proof: "0xaa", publicInputs: ["0x01", "0x02", "0x03", "0x04"] }

describe("past-user listing", () => {
  it("lists a proven wallet with its proof", async () => {
    await expect(pastUserListing(Promise.resolve(PROOF))).resolves.toEqual({
      listed: true,
      ...PROOF,
    })
  })

  it("answers a wallet off the list as not listed", async () => {
    await expect(
      pastUserListing(Promise.reject(new WalletError("pastUser.notListed"))),
    ).resolves.toEqual({
      listed: false,
    })
  })

  it("rethrows any other failure", async () => {
    const failure = new Error("worker crashed")
    await expect(pastUserListing(Promise.reject(failure))).rejects.toBe(failure)
  })
})

describe("the past-user proof's bb.js start", () => {
  afterEach(offMacUserAgent)

  /** The bb.js settings the page posts to the proving worker, which has no touch points of its own. */
  async function workerSettings() {
    const posted: PastUserProofRequest[] = []
    vi.stubGlobal("location", { href: "https://zk.money/" })
    vi.stubGlobal(
      "Worker",
      class {
        onmessage?: (event: { data: PastUserProofReply }) => void
        postMessage(req: PastUserProofRequest) {
          posted.push(req)
          queueMicrotask(() =>
            this.onmessage?.({
              data: { ok: true, proof: "0xaa", publicInputs: PROOF.publicInputs },
            }),
          )
        }
        terminate() {}
      },
    )
    await provePastUser(
      { accountServiceUrl: "https://account.example" },
      {
        signature: "0x01",
        owner: "0x02",
      },
    )
    return posted[0]!.ios
  }

  it("gives a desktop-mode iPad the iPhone settings", async () => {
    onMacUserAgent(5)
    expect(await workerSettings()).toEqual(IPHONE_BB_SETTINGS)
  })

  it("gives a Mac none of them", async () => {
    onMacUserAgent(0)
    expect(await workerSettings()).toEqual({})
  })
})
