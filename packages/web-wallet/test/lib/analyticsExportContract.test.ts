/**
 * The wallet's analytics against zkmoney-api's contract. Every declared event must be exported,
 * every property a call site sends must have an export rule and literal values must fit it, and the
 * paylink bodies the emitters build must pass the ingest route — a mismatch otherwise surfaces only
 * as data that never arrives.
 */
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import ts from "typescript"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { paylinkAmountBucket } from "@obsidion/front-core"
import { testDemo } from "../support/demo"
import {
  SPLIT_PAID_VIA,
  SPLIT_PAY_WAYS,
  SPLIT_PAYERS,
  splitChanged,
  splitCreated,
} from "@obsidion/wallet-features/flows/splits/splitFunnel"
import type { PaymentRequest, Split } from "@obsidion/front-core"
import {
  FORWARDED_EVENTS,
  FORWARDED_PROPS,
  ONBOARDING_EVENT_PROPS,
  sanitizeForwardedProps,
  STORED_ONLY_PROPS,
  WALLET_USAGE_EVENTS,
} from "../../../backend/zkmoney-api/src/routes/events"
import { PAYLINK_AMOUNT_BUCKETS } from "../../../backend/zkmoney-api/src/routes/paylinkEvents"
import { paylinkEventsServer } from "../../../backend/zkmoney-api/test/support/paylinkEventsServer"

vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.test")
// jsdom splits the realm the codec's byte checks need, so the fragment decode is stubbed.
const decodePaylinkInline = vi.fn()
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  decodePaylinkInline: (...args: unknown[]) => decodePaylinkInline(...args),
}))

const { createAnalytics } = await import("../../src/lib/analytics")
const { captureLanding } = await import("../../src/lib/trafficSource")
const { emitLinkOpened } = await import("@obsidion/wallet-features/flows/paylink/sponsoredPaylink")
const analytics = createAnalytics(captureLanding(Date.now()), testDemo())

const SRC = join(__dirname, "../../src/")

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? sources(path) : /\.tsx?$/.test(path) ? [path] : []
  })
}

function walk(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node)
  ts.forEachChild(node, (child) => walk(child, visit))
}

const parse = (path: string) =>
  ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true)

function declaredEvents(union = "AnalyticsEvent"): string[] {
  const source = parse(join(SRC, "lib/analytics.ts"))
  const events: string[] = []
  walk(source, (node) => {
    if (!ts.isTypeAliasDeclaration(node) || node.name.text !== union) return
    walk(node.type, (member) => {
      if (ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal)) {
        events.push(member.literal.text)
      }
    })
  })
  return events
}

interface Sent {
  where: string
  /** Sent through `fireOnboardingEvent`, whose props zkmoney-api projects per event. */
  onboarding: boolean
  event: string
  key: string
  /** The literal strings the value can take, or null when it is computed. */
  strings: string[] | null
  literalKind: "string" | "boolean" | "number" | null
}

/** Every property a literal fire call and every name a `useAsyncAction` run sends. */
function callSites(): { props: Sent[]; actions: { where: string; name: string }[] } {
  const props: Sent[] = []
  const actions: { where: string; name: string }[] = []
  for (const path of sources(SRC)) {
    const text = readFileSync(path, "utf8")
    if (!/fireEvent\(|fireOnboardingEvent\(|useAsyncAction\(/.test(text)) continue
    const source = parse(path)
    const consts = new Map<string, ts.Expression>()
    const runners = new Set<string>()
    walk(source, (node) => {
      if (!ts.isVariableDeclaration(node) || !node.initializer) return
      if (ts.isIdentifier(node.name)) consts.set(node.name.text, node.initializer)
      if (
        ts.isCallExpression(node.initializer) &&
        node.initializer.expression.getText(source) === "useAsyncAction" &&
        ts.isObjectBindingPattern(node.name)
      ) {
        for (const binding of node.name.elements) {
          if ((binding.propertyName ?? binding.name).getText(source) === "run") {
            runners.add(binding.name.getText(source))
          }
        }
      }
    })
    const strings = (node: ts.Expression): string[] | null => {
      if (ts.isStringLiteralLike(node)) return [node.text]
      if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) {
        return strings(node.expression)
      }
      if (ts.isConditionalExpression(node)) {
        const a = strings(node.whenTrue)
        const b = strings(node.whenFalse)
        return a && b ? [...a, ...b] : null
      }
      if (ts.isIdentifier(node) && consts.has(node.text)) return strings(consts.get(node.text)!)
      if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression)) {
        const table = consts.get(node.expression.text)
        if (table && ts.isObjectLiteralExpression(table)) {
          const values = table.properties.map((p) =>
            ts.isPropertyAssignment(p) ? strings(p.initializer) : null,
          )
          return values.every(Boolean) ? (values.flat() as string[]) : null
        }
      }
      return null
    }
    const literalKind = (node: ts.Expression): Sent["literalKind"] => {
      if (ts.isStringLiteralLike(node)) return "string"
      if (ts.isNumericLiteral(node)) return "number"
      if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
        return "boolean"
      }
      return null
    }
    const entries = (node: ts.Expression): [string, ts.Expression][] => {
      if (ts.isParenthesizedExpression(node)) return entries(node.expression)
      if (ts.isConditionalExpression(node)) {
        return [...entries(node.whenTrue), ...entries(node.whenFalse)]
      }
      if (!ts.isObjectLiteralExpression(node)) return []
      return node.properties.flatMap((p): [string, ts.Expression][] => {
        if (ts.isPropertyAssignment(p)) return [[p.name.getText(source), p.initializer]]
        if (ts.isShorthandPropertyAssignment(p)) return [[p.name.text, p.name]]
        if (ts.isSpreadAssignment(p)) return entries(p.expression)
        return []
      })
    }
    walk(source, (node) => {
      if (!ts.isCallExpression(node)) return
      const callee = node.expression.getText(source)
      const where = `${path.slice(SRC.length)}:${
        source.getLineAndCharacterOfPosition(node.getStart()).line + 1
      }`
      if (runners.has(callee) && node.arguments[1]) {
        for (const name of strings(node.arguments[1]) ?? []) actions.push({ where, name })
      }
      // A send is a call of the page analytics' member, through whichever path reaches it.
      const fire = ts.isPropertyAccessExpression(node.expression)
        ? node.expression.name.text
        : callee
      const onboarding = fire === "fireOnboardingEvent"
      if ((fire !== "fireEvent" && !onboarding) || !node.arguments[0]) return
      for (const event of strings(node.arguments[0]) ?? []) {
        if (!node.arguments[1]) continue
        for (const [key, value] of entries(node.arguments[1])) {
          props.push({
            where,
            onboarding,
            event,
            key,
            strings: strings(value),
            literalKind: literalKind(value),
          })
        }
      }
    })
  }
  return { props, actions }
}

describe("wallet analytics against the export allowlists", () => {
  it("exports every event the wallet declares", () => {
    const declared = declaredEvents()
    expect(declared.length).toBeGreaterThan(40)
    expect(declared.filter((event) => !FORWARDED_EVENTS.has(event))).toEqual([])
  })

  it("projects every onboarding event, and sends none of them as usage", () => {
    const onboarding = declaredEvents("OnboardingEvent")
    expect(onboarding).not.toEqual([])
    expect(onboarding.filter((event) => !ONBOARDING_EVENT_PROPS.has(event))).toEqual([])
    expect(declaredEvents().filter((event) => ONBOARDING_EVENT_PROPS.has(event))).toEqual([])
  })

  it("gives the country and region to exactly the events the wallet declares", () => {
    expect([...WALLET_USAGE_EVENTS].sort()).toEqual(declaredEvents().sort())
  })

  it("gives every property a call site sends an export rule its literal values fit", () => {
    const { props } = callSites()
    expect(props.length).toBeGreaterThan(50)
    const problems: string[] = []
    for (const sent of props) {
      // Passkey results carry their own vocabulary, projected by the passkey export.
      if (sent.event === "passkey_ceremony") continue
      // Kept in Postgres only, by design.
      if (!sent.onboarding && STORED_ONLY_PROPS.get(sent.event)?.has(sent.key)) continue
      const spec = (sent.onboarding ? ONBOARDING_EVENT_PROPS.get(sent.event) : FORWARDED_PROPS)?.[
        sent.key
      ]
      if (!spec) {
        problems.push(`${sent.where} ${sent.event}.${sent.key}: no export rule`)
        continue
      }
      if (spec.kind === "enum") {
        for (const value of sent.strings ?? []) {
          if (!spec.values.has(value)) {
            problems.push(`${sent.where} ${sent.event}.${sent.key}=${value}: not exported`)
          }
        }
      } else if (
        sent.literalKind &&
        sent.literalKind !== (spec.kind === "bool" ? "boolean" : "number")
      ) {
        problems.push(
          `${sent.where} ${sent.event}.${sent.key}: ${sent.literalKind} for ${spec.kind}`,
        )
      }
    }
    expect(problems).toEqual([])
  })

  it("exports every prop and value the split events send", () => {
    const split: Split = {
      createdAt: 0,
      note: "",
      token: { address: "0x" + "aa".repeat(32), decimals: 6, symbol: "USDC" },
      requester: { tag: "joe" },
      mineAtomic: 5_000_000n,
      shares: [
        { payer: { tag: "ada" }, amountAtomic: 5_000_000n, state: "owed" },
        { payer: { open: true }, amountAtomic: 5_000_000n, state: "owed" },
      ],
      cancelled: false,
    }
    const paid: Split = {
      ...split,
      shares: split.shares.map((s) => ({ ...s, state: "paidOutside" as const })),
    }
    const claimed = (share: number) =>
      ({ split: { index: 0, share }, claimedPaid: { method: 1, at: 0 } } as PaymentRequest)
    const method = { id: 1, kind: "app", app: "revolut", handle: "@joe" } as const
    const events = [
      splitCreated(split),
      ...splitChanged([split], paid, 0, [claimed(0), claimed(1)], [method]),
      ...splitChanged([split], { ...split, cancelled: true }, 0, [], []),
    ]
    expect(events.map((e) => e.name).sort()).toEqual([
      "split_cancelled",
      "split_created",
      "split_settled",
      "split_share_paid",
      "split_share_paid",
    ])
    for (const { name, props } of events) {
      expect(FORWARDED_EVENTS.has(name), name).toBe(true)
      expect(sanitizeForwardedProps(props), name).toEqual(props)
    }
    const values = { paid_via: SPLIT_PAID_VIA, payer: SPLIT_PAYERS, pay_way: SPLIT_PAY_WAYS }
    const missing = Object.entries(values).flatMap(([key, sent]) => {
      const spec = FORWARDED_PROPS[key]
      return sent.filter((v) => spec?.kind !== "enum" || !spec.values.has(v)).map((v) => key + v)
    })
    expect(missing).toEqual([])
  })

  it("exports every named screen action", () => {
    const { actions } = callSites()
    const action = FORWARDED_PROPS.action
    expect(action?.kind).toBe("enum")
    const missing = actions.filter(
      ({ name }) => action?.kind === "enum" && !action.values.has(name),
    )
    expect(missing).toEqual([])
  })
})

describe("paylink bodies through the ingest route", () => {
  let server: Awaited<ReturnType<typeof paylinkEventsServer>>
  const bodies: string[] = []
  const realFetch = globalThis.fetch

  beforeAll(async () => {
    server = await paylinkEventsServer()
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(String(init.body))
        return new Response(null, { status: 204 })
      }),
    )
    analytics.bindConsent(() => true)
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    analytics.bindConsent(() => false)
    await server.close()
  })

  const post = (body: string) =>
    realFetch(`${server.url}/paylink-events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    })

  it("accepts the link_opened body the /link page and the Home prompt send", async () => {
    decodePaylinkInline.mockReturnValue({
      paylinkType: "0xsomedirecttype",
      secret: { toBuffer: () => new Uint8Array(32).fill(7) },
    })
    bodies.length = 0
    emitLinkOpened({ paylinkEvent: analytics.firePaylinkEvent }, "0x" + "ab".repeat(20), "fragment")
    await vi.waitFor(() => expect(bodies).toHaveLength(1))
    expect(JSON.parse(bodies[0]!)).toMatchObject({ stage: "link_opened", amount_bucket: "unknown" })
    const res = await post(bodies[0]!)
    expect(res.status).toBe(204)
    expect(server.inserts.at(-1)?.slice(1, 4)).toEqual(["link_opened", "direct", "unknown"])
  })

  it("accepts every stage with every amount range the wallet can compute, and unknown", async () => {
    const decimals = 6
    const amounts = [undefined, 0n, 5n, 10n, 50n, 100n, 500n, 1000n].map((whole) =>
      whole === undefined ? undefined : whole * 10n ** BigInt(decimals),
    )
    const buckets = new Set(amounts.map((a) => paylinkAmountBucket(a, decimals)))
    // The route's closed set is exactly what the wallet can emit.
    expect([...buckets].sort()).toEqual([...PAYLINK_AMOUNT_BUCKETS].sort())
    for (const stage of ["created", "link_opened", "claimed", "refunded"] as const) {
      for (const amount_bucket of buckets) {
        bodies.length = 0
        analytics.firePaylinkEvent({
          stage,
          flavor: "direct",
          amount_bucket,
          paylink_ph: "c".repeat(64),
        })
        expect(bodies).toHaveLength(1)
        const res = await post(bodies[0]!)
        expect(res.status, `${stage} ${amount_bucket}`).toBe(204)
      }
    }
  })
})
