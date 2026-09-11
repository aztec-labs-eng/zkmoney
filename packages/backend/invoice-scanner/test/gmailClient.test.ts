import { describe, expect, it } from "vitest"
import { GmailApiError, HistoryExpiredError } from "../src/gmail/errors.js"
import { gmailHarness, googleError, json } from "./harness/gmail.js"

const b64 = (text: string) => Buffer.from(text, "latin1").toString("base64url")

describe("GmailClient — messages.get", () => {
  it("asks for format=RAW and hands back bytes, not a string", async () => {
    const raw = "Subject: Invoice\r\n\r\n£744.00\r\n"
    const { client, calls } = gmailHarness(() =>
      json({ id: "m1", threadId: "t1", internalDate: "1700000000000", raw: b64(raw) }),
    )

    const message = await client.getRawMessage("m1")

    expect(calls[0]?.params.get("format")).toBe("RAW")
    expect(message.raw).toBeInstanceOf(Uint8Array)
    expect(Buffer.from(message.raw).toString("latin1")).toBe(raw)
    // The pound sign is one byte here and would be two through a UTF-8 round trip.
    expect(message.raw.length).toBe(raw.length)
  })

  it("refuses a response with no raw body rather than verifying nothing", async () => {
    const { client } = gmailHarness(() => json({ id: "m1", threadId: "t1" }))
    await expect(client.getRawMessage("m1")).rejects.toThrow(/no raw body/)
  })
})

describe("GmailClient — quota handling", () => {
  it("retries a 429 and honours Retry-After over its own backoff", async () => {
    const { client, sleeps } = gmailHarness((_call, attempt) =>
      attempt === 1
        ? googleError(429, "rateLimitExceeded", { "retry-after": "7" })
        : json({ messages: [] }),
    )

    await client.listMessages({ query: "invoice" })

    expect(sleeps).toEqual([7_000])
  })

  it("retries a 403 that names a quota reason", async () => {
    const { client, sleeps, calls } = gmailHarness((_call, attempt) =>
      attempt === 1 ? googleError(403, "userRateLimitExceeded") : json({ messages: [] }),
    )

    await client.listMessages({ query: "invoice" })

    expect(calls).toHaveLength(2)
    expect(sleeps).toEqual([1_000])
  })

  it("does not retry a 403 that is a permission failure", async () => {
    const { client, calls } = gmailHarness(() => googleError(403, "insufficientPermissions"))

    await expect(client.listMessages({ query: "invoice" })).rejects.toMatchObject({
      status: 403,
      fatalForTenant: true,
    })
    expect(calls).toHaveLength(1)
  })

  it("backs off exponentially with jitter when the server names no interval", async () => {
    const { client, sleeps } = gmailHarness(() => googleError(429, "rateLimitExceeded"))

    await expect(client.listMessages({ query: "invoice" })).rejects.toBeInstanceOf(GmailApiError)

    // random() is pinned at 0.5, so each delay is its nominal value.
    expect(sleeps).toEqual([1_000, 2_000, 4_000, 8_000])
  })

  it("gives up rather than sitting out a Retry-After longer than a cycle", async () => {
    const { client, sleeps, events } = gmailHarness(() =>
      googleError(429, "rateLimitExceeded", { "retry-after": "600" }),
    )

    await expect(client.listMessages({ query: "invoice" })).rejects.toBeInstanceOf(GmailApiError)

    expect(sleeps).toEqual([])
    expect(events.at(-1)).toMatchObject({ event: "gmail.giveup", status: 429 })
  })

  it("retries a transport failure on the 5xx schedule", async () => {
    const { client, calls } = gmailHarness((_call, attempt) =>
      attempt < 3 ? new Error("ECONNRESET") : json({ messages: [] }),
    )

    await client.listMessages({ query: "invoice" })

    expect(calls).toHaveLength(3)
  })

  it("retries a lapsed token exactly once", async () => {
    const { client, calls, events } = gmailHarness(
      (_call, attempt) => (attempt === 1 ? googleError(401, "authError") : json({ messages: [] })),
      { tokens: ["stale", "fresh"] },
    )

    await client.listMessages({ query: "invoice" })

    expect(calls.map((c) => c.authorization)).toEqual(["Bearer stale", "Bearer fresh"])
    expect(events).toContainEqual(expect.objectContaining({ event: "gmail.reauth" }))
  })

  it("surfaces a second 401 instead of looping on it", async () => {
    const { client, calls } = gmailHarness(() => googleError(401, "authError"))

    await expect(client.listMessages({ query: "invoice" })).rejects.toMatchObject({
      status: 401,
      fatalForTenant: true,
    })
    expect(calls).toHaveLength(2)
  })
})

describe("GmailClient — listCandidates", () => {
  it("pages on nextPageToken and passes the query through", async () => {
    const pages = [
      { messages: [{ id: "a", threadId: "t" }], nextPageToken: "p2", resultSizeEstimate: 3 },
      { messages: [{ id: "b", threadId: "t" }], nextPageToken: "p3" },
      { messages: [{ id: "c", threadId: "t" }] },
    ]
    const { client, calls } = gmailHarness((_call, attempt) => json(pages[attempt - 1]))

    const result = await client.listCandidates({
      query: "has:attachment",
      maxMessages: 100,
      maxPages: 5,
    })

    expect(result.refs.map((r) => r.id)).toEqual(["a", "b", "c"])
    expect(result.truncated).toBe(false)
    expect(calls[0]?.params.get("q")).toBe("has:attachment")
    expect(calls[1]?.params.get("pageToken")).toBe("p2")
  })

  it("drops a message the mailbox served twice mid-walk", async () => {
    const pages = [
      { messages: [{ id: "a", threadId: "t" }], nextPageToken: "p2" },
      {
        messages: [
          { id: "a", threadId: "t" },
          { id: "b", threadId: "t" },
        ],
      },
    ]
    const { client } = gmailHarness((_call, attempt) => json(pages[attempt - 1]))

    const result = await client.listCandidates({ query: "q", maxMessages: 100, maxPages: 5 })

    expect(result.refs.map((r) => r.id)).toEqual(["a", "b"])
  })

  it("reports truncation when the page bound stops a walk that had more", async () => {
    const { client } = gmailHarness(() =>
      json({ messages: [{ id: "a", threadId: "t" }], nextPageToken: "more" }),
    )

    const result = await client.listCandidates({ query: "q", maxMessages: 100, maxPages: 2 })

    expect(result.truncated).toBe(true)
  })

  it("reports truncation when the message bound is reached", async () => {
    const { client } = gmailHarness(() =>
      json({
        messages: [
          { id: "a", threadId: "t" },
          { id: "b", threadId: "t" },
        ],
        nextPageToken: "more",
      }),
    )

    const result = await client.listCandidates({ query: "q", maxMessages: 2, maxPages: 5 })

    expect(result.truncated).toBe(true)
    expect(result.refs).toHaveLength(2)
  })
})

describe("GmailClient — history.list", () => {
  const message = (id: string, labelIds = ["INBOX"]) => ({ id, threadId: `t-${id}`, labelIds })

  it("asks for the label and the folded history types", async () => {
    const { client, calls } = gmailHarness(() => json({ historyId: "200" }))

    await client.historySince({
      startHistoryId: "100",
      labelId: "INBOX",
      maxPages: 5,
      maxMessages: 50,
    })

    expect(calls[0]?.params.get("startHistoryId")).toBe("100")
    expect(calls[0]?.params.get("labelId")).toBe("INBOX")
    expect(calls[0]?.params.getAll("historyTypes")).toEqual([
      "messageAdded",
      "messageDeleted",
      "labelAdded",
      "labelRemoved",
    ])
  })

  it("folds adds and deletes in order, so a message added then deleted is not fetched", async () => {
    const { client } = gmailHarness(() =>
      json({
        historyId: "300",
        history: [
          { id: "1", messagesAdded: [{ message: message("a") }, { message: message("b") }] },
          { id: "2", messagesDeleted: [{ message: message("a") }] },
        ],
      }),
    )

    const result = await client.historySince({
      startHistoryId: "100",
      labelId: "INBOX",
      maxPages: 5,
      maxMessages: 50,
    })

    expect(result.added.map((m) => m.id)).toEqual(["b"])
    expect(result.historyId).toBe("300")
  })

  it("picks up a message that gained the watched label after it arrived", async () => {
    const { client } = gmailHarness(() =>
      json({
        historyId: "300",
        history: [{ id: "1", labelsAdded: [{ message: message("c"), labelIds: ["INBOX"] }] }],
      }),
    )

    const result = await client.historySince({
      startHistoryId: "100",
      labelId: "INBOX",
      maxPages: 5,
      maxMessages: 50,
    })

    expect(result.added.map((m) => m.id)).toEqual(["c"])
  })

  it("drops a message that lost the watched label inside the window", async () => {
    const { client } = gmailHarness(() =>
      json({
        historyId: "300",
        history: [
          { id: "1", messagesAdded: [{ message: message("d") }] },
          { id: "2", labelsRemoved: [{ message: message("d"), labelIds: ["INBOX"] }] },
        ],
      }),
    )

    const result = await client.historySince({
      startHistoryId: "100",
      labelId: "INBOX",
      maxPages: 5,
      maxMessages: 50,
    })

    expect(result.added).toEqual([])
  })

  it("turns a 404 into an expired cursor, not a generic failure", async () => {
    const { client } = gmailHarness(() => googleError(404, "notFound"))

    await expect(
      client.historySince({ startHistoryId: "1", maxPages: 5, maxMessages: 50 }),
    ).rejects.toBeInstanceOf(HistoryExpiredError)
  })

  it("reports truncation when the page bound stops the walk", async () => {
    const { client } = gmailHarness(() =>
      json({
        historyId: "300",
        nextPageToken: "more",
        history: [{ id: "1", messagesAdded: [{ message: message("a") }] }],
      }),
    )

    const result = await client.historySince({
      startHistoryId: "100",
      maxPages: 1,
      maxMessages: 50,
    })

    expect(result.truncated).toBe(true)
  })
})
