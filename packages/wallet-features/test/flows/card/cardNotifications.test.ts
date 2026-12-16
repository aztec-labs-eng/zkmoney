import { memoryStore, type NotificationEvent } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { cardNotifications } from "../../../src/flows/card/cardNotifications"
import type { CardPart } from "../../../src/flows/card/cardPart"

const NOW_MS = 1_700_000_000_000

/** The task's body: the runtime runs it with no needs. */
const bodyOf = (task: unknown) =>
  (task as { spec: { run(ctx: Record<string, never>): Promise<void> } }).spec

function setup(authStatus: "ready" | "unbound") {
  const recorded: NotificationEvent[] = []
  const asked: number[] = []
  const part = {
    session: {
      auth: memoryStore({ status: authStatus }),
      api: () => ({
        notifications: async (since: number) => {
          asked.push(since)
          return [
            {
              id: "n1",
              at: 1_699_999_900,
              kind: "purchase.declined",
              cardId: "c1",
              data: { merchant: "Cafe" },
            },
          ]
        },
      }),
    },
  } as unknown as CardPart
  const task = cardNotifications({
    card: () => part,
    opened: memoryStore(true),
    notifications: { record: async (e) => void recorded.push(e) },
    now: () => NOW_MS,
  })
  return { task, recorded, asked }
}

describe("card events for the bell", () => {
  it("records each event under its own id, from the last day", async () => {
    const { task, recorded, asked } = setup("ready")
    await bodyOf(task).run({})
    expect(asked).toEqual([NOW_MS / 1000 - 24 * 60 * 60])
    expect(recorded).toEqual([
      {
        id: "card:n1",
        at: 1_699_999_900_000,
        kind: "cardEvent",
        data: { event: "purchase.declined", cardId: "c1", args: { merchant: "Cafe" } },
      },
    ])
  })

  it("asks the Card System nothing while the card auth is not ready", async () => {
    const { task, asked } = setup("unbound")
    await bodyOf(task).run({})
    expect(asked).toEqual([])
  })
})
