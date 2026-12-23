// @vitest-environment node
/** An account's sponsored messages, which share its one ClaimFPC subscription. */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec-labs/aztec.js/abi"
import { createProver, pageSponsors } from "@obsidion/front-core/headless"
import { getHardcodedArtifact } from "@obsidion/sdk"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { expect, it, vi } from "vitest"
import { anyCall } from "../../fixtures/sponsorPolicy"
import { sendSponsored, type SponsoredDeps } from "../../../src/flows/operations/sponsoredSend"

const callTo = (to: AztecAddress) =>
  FunctionCall.from({
    name: "post",
    to,
    selector: FunctionSelector.fromField(Fr.ONE),
    type: FunctionType.PRIVATE,
    hideMsgSender: false,
    isStatic: false,
    args: [],
    returnType: undefined,
  })

it("reads whether the account subscribed only once the message before it landed", async () => {
  const steps: string[] = []
  const land: (() => void)[] = []
  const address = AztecAddress.fromStringUnsafe("0x" + "0a".repeat(32))
  const fpcArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
  const policy = await anyCall()
  const deps = {
    account: { getAddress: () => address },
    wallet: {
      sendTx: (_: unknown, { operationId }: { operationId: string }) => {
        steps.push(`sent:${operationId}`)
        return new Promise<void>((resolve) => land.push(resolve))
      },
    },
    session: {
      page: {
        prover: createProver({ now: () => 0 }),
        sponsors: {
          ...pageSponsors(),
          context: async () => {
            steps.push("read")
            return { fpcAddress: address, fpcArtifact, railId: 0, policy }
          },
        },
      },
    },
  } as unknown as SponsoredDeps
  const call = { request: async () => ({ calls: [callTo(address)] }) } as never
  const send = (operationId: string) =>
    sendSponsored(deps, [call], { operationId, sent: async () => {} })

  const both = Promise.all([send("first"), send("second")])
  await vi.waitFor(() => expect(land).toHaveLength(1))
  expect(steps).toEqual(["read", "sent:first"])
  land[0]!()
  await vi.waitFor(() => expect(land).toHaveLength(2))
  expect(steps).toEqual(["read", "sent:first", "read", "sent:second"])
  land[1]!()
  await both
})
