---
title: Payment Requests UX — Implementation Plan
date: 2026-07-07
spec: ../specs/2026-07-07-payment-requests-ux-design.md
branch: theo/ult-327-payment-requests-79c4
---

# Payment Requests UX Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Surface payment requests everywhere the spec's six Figma frames require — Home hero card,
Pending/Activity rows with action buttons, a request-link review sheet, and sent/declined result
sheets — on top of the already-landed logic layer (ULT-327).

**Architecture:** All send-execution stays in the payments route's existing `usePaymentFlow`; the
new `NativeRequestPay` sheet is a thin native presenter over its state machine. Row/card rendering
reuses the already-built `ActivityListRow` action support by adding an `actions` field to the wire
DTO plus one generic `onTransactionAction` event. In-place declines show a per-tab
`NativeRequestResultSheet` driven by a root React context (refund-provider pattern).

**Tech Stack:** React Native + Expo Modules (SwiftUI screens), TypeScript strict, Vitest,
CocoaPods.

## Global constraints

- Working dir for all commands unless stated: `packages/mobile/wallet-mobile`. Always `pnpm`.
- **Commits (amended 2026-07-07):** each task commits its work on this branch so reviews diff
  commit ranges. Nothing is pushed; the user reviews/squashes before pushing.
- **Execution order (amended):** 1 → 3 → 2 → 4 → 6 → 5 → 7 → 8 → 9. Task 3's TS types must
  precede Task 2's typecheck; Task 6's `useRequestResult` must precede Task 5's shared hook.
- Prettier: double quotes, no semicolons, trailing commas, 2-space indent.
- Copy strings verbatim: "Payment requested", "Review the details below, then tap send.",
  "Money sent!", "Request declined!", "Sending...", "You owe", "Owes you", "Requested via link",
  "Decline", "Send", "Cancel", "Remind", "Share".
- Exact Figma icons only — never SF Symbols for glyphs that appear in the designs (existing
  hand-coded `Shape`s in `modules/native-ui/ios/Shapes/IconShapes.swift` count as exact).
- New `.swift` files ⇒ `pod install` (Task 9) before any app build, and PreviewApp
  `ruby generate.rb`. Avoid Xcode-MCP `RenderPreview` right after adding files (stale-cache wedge —
  verify with `xcodebuild` instead).
- SwiftUI screen convention: ViewModel colocated with ContentView under `ios/Screens/…`, never in
  the Bridge file; ContentViews end with `#Preview` blocks.
- DESIGN.md §3.4 must be updated in the same change set (Task 9).
- Figma file `zs3tOmdrtUhPbpkREm4Mky` — frames: home card `7645-4203`, pending list `7645-4792`,
  activity `7649-5548`, request sheet `7787-4728`, money-sent `8296-9487`, declined `8296-9632`.

---

### Task 1: RequestStorage change emitter + `usePaymentRequests` subscription

**Files:**
- Modify: `src/utils/requestStorage.ts`
- Modify: `src/hooks/usePaymentRequests.ts`
- Test: `test/utils/requestStorage.emitter.test.ts` (new)

**Interfaces:**
- Produces: `subscribeToRequestChanges(listener: () => void): () => void` exported from
  `src/utils/requestStorage.ts`; fires after every successful `write()`. All `usePaymentRequests`
  instances now auto-refresh on any storage write (Tasks 5, 6, 8 rely on this).

- [ ] **Step 1: Write the failing test**

```ts
// test/utils/requestStorage.emitter.test.ts
import { beforeEach, describe, expect, it, vi } from "vitest"

const store = new Map<string, string>()
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (k: string) => store.get(k) ?? null),
    setItem: vi.fn(async (k: string, v: string) => void store.set(k, v)),
  },
}))

import { RequestStorage, subscribeToRequestChanges } from "../../src/utils/requestStorage"

const baseRequest = {
  id: "req-1",
  contactTag: "alice",
  amount: 10,
  asset: "USDC",
  direction: "incoming" as const,
  status: "pending" as const,
  createdAt: 1,
}

describe("request change emitter", () => {
  beforeEach(() => store.clear())

  it("notifies on add / applyStatus / remove, not on reads", async () => {
    const listener = vi.fn()
    const unsubscribe = subscribeToRequestChanges(listener)
    await RequestStorage.add(baseRequest)
    expect(listener).toHaveBeenCalledTimes(1)
    await RequestStorage.list()
    expect(listener).toHaveBeenCalledTimes(1)
    await RequestStorage.applyStatus("req-1", "declined")
    expect(listener).toHaveBeenCalledTimes(2)
    await RequestStorage.remove("req-1")
    expect(listener).toHaveBeenCalledTimes(3)
    unsubscribe()
    await RequestStorage.add({ ...baseRequest, id: "req-2" })
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it("does not notify when a guarded transition is a no-op", async () => {
    await RequestStorage.add({ ...baseRequest, status: "fulfilled" })
    const listener = vi.fn()
    subscribeToRequestChanges(listener)
    await RequestStorage.applyStatus(baseRequest.id, "declined") // fulfilled is terminal
    expect(listener).not.toHaveBeenCalled()
  })
})
```

- [ ] **Step 2: Run it — must fail** (`subscribeToRequestChanges` doesn't exist)

Run: `pnpm vitest run test/utils/requestStorage.emitter.test.ts`
Expected: FAIL — export not found.

- [ ] **Step 3: Implement the emitter**

In `src/utils/requestStorage.ts`, after the `write` function add:

```ts
// Change listeners — UI hooks subscribe so lists react to XMTP arrivals and
// status flips without polling. Notified after every successful write.
const listeners = new Set<() => void>()

export function subscribeToRequestChanges(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function notifyChanged(): void {
  for (const listener of listeners) listener()
}
```

Then append `notifyChanged()` after each successful mutation (NOT after reads, NOT on the
`applied: false` branch):
- `add`: after `await write(all)`
- `addIfAbsent`: after the `await write(all)` in the inserted branch only
- `applyStatus`: after `await write(all)` (the guarded early-returns stay silent)
- `remove`: after `await write(...)`

(`setStatus` / `setStatusWithTxHash` delegate to `applyStatus` — no change.)

- [ ] **Step 4: Run the test — must pass**

Run: `pnpm vitest run test/utils/requestStorage.emitter.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Subscribe in `usePaymentRequests`**

In `src/hooks/usePaymentRequests.ts`, import `subscribeToRequestChanges` from
`../utils/requestStorage` and add below the initial-load effect:

```ts
useEffect(() => subscribeToRequestChanges(() => void refresh().catch(console.warn)), [refresh])
```

- [ ] **Step 6: Typecheck + full test run**

Run: `pnpm typecheck && pnpm test`
Expected: clean tsc; all vitest suites pass.

---

### Task 2: `transformPaymentRequests` + share-URL re-mint (`src/utils/requestRows.ts`)

**Files:**
- Create: `src/utils/requestRows.ts`
- Test: `test/utils/requestRows.test.ts` (new)

**Interfaces:**
- Consumes: `PaymentRequest` from `src/utils/requestStorage.ts`; `NativeHomeTransactionDTO` from
  `modules/native-ui` (gets its `actions` field in Task 3 — write this task against the extended
  type; Task 3 lands the type change, so run this task's final typecheck AFTER Task 3 or land the
  `index.ts` type edits from Task 3 Step 1 first. Recommended order: do Task 3 Step 1 (TS types)
  before this file's typecheck).
- Produces:
  - `transformPaymentRequests(requests: PaymentRequest[], opts: { now: number }): NativeHomeTransactionDTO[]`
  - `buildRequestShareUrl(request: PaymentRequest, requesterTag: string): string | null`
  - `formatRequestDateLabel(ms: number, now: number): string` (sheet "Today, 14:32" / "27 Feb, 18:00")
  - Action ids on rows: `"decline" | "send" | "cancel" | "remind" | "share"` (Tasks 5/8 switch on
    these exact strings).

- [ ] **Step 1: Write the failing tests**

```ts
// test/utils/requestRows.test.ts
import { describe, expect, it } from "vitest"
import { decodeRequestInline } from "@obsidion/front-core"

import {
  buildRequestShareUrl,
  formatRequestDateLabel,
  transformPaymentRequests,
} from "../../src/utils/requestRows"
import type { PaymentRequest } from "../../src/utils/requestStorage"

const NOW = 1_800_000_000_000

function req(overrides: Partial<PaymentRequest>): PaymentRequest {
  return {
    id: "req-a",
    contactTag: "cyphergirl",
    amount: 50.25,
    asset: "USDC",
    direction: "incoming",
    status: "pending",
    createdAt: NOW - 60_000,
    kind: "contact",
    ...overrides,
  }
}

describe("transformPaymentRequests", () => {
  it("maps a pending incoming contact request to a You-owe row with Decline/Send", () => {
    const [row] = transformPaymentRequests([req({})], { now: NOW })
    expect(row).toMatchObject({
      id: "req-a",
      counterparty: "@cyphergirl",
      amountFormatted: "-$50.25",
      kind: "incomingRequest",
      pending: true,
      phaseLabel: "You owe",
    })
    expect(row.actions).toEqual([
      { id: "decline", title: "Decline", style: "neutral" },
      { id: "send", title: "Send", style: "gradient" },
    ])
    expect(row.avatar?.type).toBe("contact")
  })

  it("maps a pending outgoing contact request to an Owes-you row with Cancel/Remind", () => {
    const [row] = transformPaymentRequests(
      [req({ direction: "outgoing", contactTag: "theo", amount: 250 })],
      { now: NOW },
    )
    expect(row).toMatchObject({
      counterparty: "@theo",
      amountFormatted: "+$250.00",
      kind: "outgoingRequest",
      phaseLabel: "Owes you",
    })
    expect(row.actions?.map((a) => a.id)).toEqual(["cancel", "remind"])
  })

  it("maps a pending outgoing link request to a Requested-via-link row with Cancel/Share", () => {
    const [row] = transformPaymentRequests(
      [req({ direction: "outgoing", kind: "link", contactTag: "", amount: 47.63 })],
      { now: NOW },
    )
    expect(row).toMatchObject({
      counterparty: "Requested via link",
      amountFormatted: "+$47.63",
      kind: "outgoingRequest",
      phaseLabel: "Pending",
    })
    expect(row.avatar).toEqual({ type: "linkGlyph" })
    expect(row.actions).toEqual([
      { id: "cancel", title: "Cancel", style: "neutral" },
      { id: "share", title: "Share", style: "gradient", icon: "share" },
    ])
  })

  it("labels an any-amount link row 'Any amount'", () => {
    const [row] = transformPaymentRequests(
      [req({ direction: "outgoing", kind: "link", contactTag: "", amount: 0, amountAtomic: "0" })],
      { now: NOW },
    )
    expect(row.amountFormatted).toBe("Any amount")
  })

  it("drops non-pending and expired rows", () => {
    const rows = transformPaymentRequests(
      [
        req({ id: "r1", status: "fulfilled" }),
        req({ id: "r2", status: "declined" }),
        req({ id: "r3", status: "cancelled" }),
        req({ id: "r4", expiresAt: NOW - 1 }),
        req({ id: "r5" }),
      ],
      { now: NOW },
    )
    expect(rows.map((r) => r.id)).toEqual(["r5"])
  })
})

describe("buildRequestShareUrl", () => {
  it("re-mints a decodable /request# fragment from a stored link row", () => {
    const stored = req({
      id: "req-link",
      direction: "outgoing",
      kind: "link",
      contactTag: "",
      amount: 12.5,
      amountAtomic: "12500000",
      note: "Pizza dinner",
      expiresAt: NOW + 7 * 86_400_000,
      networkId: "0xrollup",
    })
    const url = buildRequestShareUrl(stored, "honktheg00se")
    expect(url).toMatch(/^https:\/\/paylink\.zk\.money\/request#/)
    const packet = decodeRequestInline(url!.split("#")[1])
    expect(packet.requestId).toBe("req-link")
    expect(packet.requesterTag).toBe("honktheg00se")
    expect(packet.amountAtomic).toBe(12500000n)
    expect(packet.note).toBe("Pizza dinner")
    expect(packet.networkId).toBe("0xrollup")
  })

  it("returns null when networkId is missing", () => {
    expect(buildRequestShareUrl(req({ kind: "link", networkId: undefined }), "x")).toBeNull()
  })
})

describe("formatRequestDateLabel", () => {
  it("uses 'Today, HH:mm' for same-day timestamps", () => {
    expect(formatRequestDateLabel(NOW - 3_600_000, NOW)).toMatch(/^Today, \d{2}:\d{2}$/)
  })
  it("uses 'D MMM, HH:mm' otherwise", () => {
    expect(formatRequestDateLabel(NOW - 3 * 86_400_000, NOW)).toMatch(/^\d{1,2} \w{3}, \d{2}:\d{2}$/)
  })
})
```

- [ ] **Step 2: Run — must fail** (`pnpm vitest run test/utils/requestRows.test.ts` → module not
  found)

- [ ] **Step 3: Implement `src/utils/requestRows.ts`**

```ts
/**
 * Payment-request → feed-row projection shared by the Home pending tab and the
 * Activity list, plus the share-URL re-mint for outgoing link requests (every
 * field the fragment needs is persisted on the row, so no URL is stored).
 */

import { encodeRequestInline } from "@obsidion/front-core"

import type { NativeHomeTransactionDTO } from "../../modules/native-ui"
import { avatarColorsForTag } from "./avatarColors"
import type { PaymentRequest } from "./requestStorage"

function isExpired(request: PaymentRequest, now: number): boolean {
  return request.expiresAt != null && now > request.expiresAt
}

function usd(amount: number, sign: "+" | "-"): string {
  return `${sign}$${amount.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

export function transformPaymentRequests(
  requests: PaymentRequest[],
  opts: { now: number },
): NativeHomeTransactionDTO[] {
  return requests
    .filter((r) => r.status === "pending" && !isExpired(r, opts.now))
    .map((r): NativeHomeTransactionDTO => {
      const base = { id: r.id, timestampMs: r.createdAt, pending: true }
      if (r.direction === "incoming") {
        return {
          ...base,
          counterparty: `@${r.contactTag}`,
          amountFormatted: usd(r.amount, "-"),
          kind: "incomingRequest",
          phaseLabel: "You owe",
          avatar: { type: "contact", name: r.contactTag, colorHex: avatarColorsForTag(r.contactTag) },
          actions: [
            { id: "decline", title: "Decline", style: "neutral" },
            { id: "send", title: "Send", style: "gradient" },
          ],
        }
      }
      if (r.kind === "link") {
        return {
          ...base,
          counterparty: "Requested via link",
          amountFormatted: r.amount > 0 ? usd(r.amount, "+") : "Any amount",
          kind: "outgoingRequest",
          phaseLabel: "Pending",
          avatar: { type: "linkGlyph" },
          actions: [
            { id: "cancel", title: "Cancel", style: "neutral" },
            { id: "share", title: "Share", style: "gradient", icon: "share" },
          ],
        }
      }
      return {
        ...base,
        counterparty: `@${r.contactTag}`,
        amountFormatted: usd(r.amount, "+"),
        kind: "outgoingRequest",
        phaseLabel: "Owes you",
        avatar: { type: "contact", name: r.contactTag, colorHex: avatarColorsForTag(r.contactTag) },
        actions: [
          { id: "cancel", title: "Cancel", style: "neutral" },
          { id: "remind", title: "Remind", style: "gradient" },
        ],
      }
    })
}

/** Rebuild the shareable link for a stored outgoing `kind:"link"` row. */
export function buildRequestShareUrl(request: PaymentRequest, requesterTag: string): string | null {
  if (!request.networkId) return null
  const fragment = encodeRequestInline({
    requestId: request.id,
    requesterTag,
    amountAtomic: BigInt(request.amountAtomic ?? "0"),
    tokenSymbol: request.asset,
    note: request.note,
    expiresAt: request.expiresAt,
    networkId: request.networkId,
  })
  return `https://paylink.zk.money/request#${fragment}`
}

/** "Today, 14:32" for same-day, otherwise "27 Feb, 18:00" — the request-sheet Date row. */
export function formatRequestDateLabel(ms: number, now: number): string {
  const d = new Date(ms)
  const n = new Date(now)
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
  const sameDay =
    d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()
  if (sameDay) return `Today, ${time}`
  const month = d.toLocaleString("en-US", { month: "short" })
  return `${d.getDate()} ${month}, ${time}`
}
```

Note: if `encodeRequestInline`'s input type requires a non-optional `expiresAt`/`note`, match the
exact `RequestInlinePacket` shape from `@obsidion/front-core` (`packages/front-core/src/core/paymentRequest/requestInlineCodec.ts`)
— conditionally spread optional fields rather than passing `undefined`.

- [ ] **Step 4: Run — must pass** (`pnpm vitest run test/utils/requestRows.test.ts`)

If the `actions`/`"outgoingRequest"` types don't exist yet, apply Task 3 Step 1 (pure TS edits to
`modules/native-ui/index.ts`) now — the two tasks share that type.

---

### Task 3: Row-action bridge plumbing (`actions` DTO + `onTransactionAction` event + `outgoingRequest` kind)

**Files:**
- Modify: `modules/native-ui/index.ts` (types + props)
- Modify: `modules/native-ui/ios/Bridge/Shared/NativeHomeTransactionDTO.swift`
- Modify: `modules/native-ui/ios/Components/Shared/TransactionModels.swift`
- Modify: `modules/native-ui/ios/Components/Shared/ActivityListRow.swift`
- Modify: `modules/native-ui/ios/Bridge/Home/NativeHomeModule.swift`, `NativeHomeExpoView.swift`
- Modify: `modules/native-ui/ios/Bridge/Activity/NativeActivityModule.swift`,
  `NativeActivityExpoView.swift`
- Modify: `modules/native-ui/ios/Screens/Activity/ActivityView.swift` (pending filter)
- Modify: `app/activity.tsx` + `app/(tabs)/index.tsx` (exhaustive `kindMap` records gain the new
  key)

**Interfaces:**
- Produces (TS): `NativeTransactionRowActionDTO { id, title, style: "neutral" | "gradient", icon?: "share" }`;
  `NativeHomeTransactionDTO.actions?: NativeTransactionRowActionDTO[]`; kind union +
  `"outgoingRequest"`; `onTransactionAction?: (event: { nativeEvent: { id: string; actionId: string } }) => void`
  on BOTH `NativeHomeViewProps` and `NativeActivityViewProps`.
- Produces (Swift): `NativeHomeTransactionMapper.decode(_ json: String?, onAction: ((String, String) -> Void)?)`;
  `HomeTransactionKind.outgoingRequest`; `TransactionRowAction.icon: String?`.

- [ ] **Step 1: TS types** (`modules/native-ui/index.ts`)

Extend the kind union (line ~7):

```ts
export type HomeTransactionKind =
  | "received"
  | "sent"
  | "deposit"
  | "withdraw"
  | "incomingRequest"
  | "outgoingRequest"
  | "outgoingLink"
```

Above `NativeHomeTransactionDTO` add, then reference from it:

```ts
export interface NativeTransactionRowActionDTO {
  id: string
  title: string
  style: "neutral" | "gradient"
  /** Optional leading glyph on the button — only "share" today. */
  icon?: "share"
}
```

```ts
  /** Row action buttons (payment requests, pending sent-paylinks). Tapping one
   *  fires `onTransactionAction` with this row's `id` + the action's `id`. */
  actions?: NativeTransactionRowActionDTO[]
```

Add to `NativeHomeViewProps` AND `NativeActivityViewProps`:

```ts
  onTransactionAction?: (event: { nativeEvent: { id: string; actionId: string } }) => void
```

- [ ] **Step 2: Fix the exhaustive kind maps**

`app/activity.tsx` (`buildTxDetailDTO`, `kindMap` at ~line 829) and the equivalent map in
`app/(tabs)/index.tsx` (~line 1055) are `Record<HomeTransactionKind, …>` — add
`outgoingRequest: "transferSent",` to each (request rows never open the detail sheet — Task 5
guards the tap — but the Record must stay total).

Run: `pnpm typecheck` — expected: clean (this catches any other exhaustive switch).

- [ ] **Step 3: Swift models**

`TransactionModels.swift`:

```swift
enum HomeTransactionKind: String {
    case received
    case sent
    case deposit
    case withdraw
    case incomingRequest
    case outgoingRequest
    case outgoingLink
}
```

```swift
struct TransactionRowAction {
    enum Style {
        case neutral
        case gradient
    }

    let title: String
    let style: Style
    /// Optional leading glyph — only "share" today.
    var icon: String? = nil
    let onTap: () -> Void
}
```

(`icon` is declared before `onTap`; existing positional initializers
`TransactionRowAction(title:style:onTap:)` keep compiling because `icon` has a default.)

- [ ] **Step 4: Swift DTO + mapper with action sink**

`NativeHomeTransactionDTO.swift`:

```swift
struct NativeTransactionRowActionDTO: Decodable {
    let id: String
    let title: String
    let style: String
    var icon: String? = nil
}
```

Add `var actions: [NativeTransactionRowActionDTO]? = nil` to `NativeHomeTransactionDTO`, then:

```swift
enum NativeHomeTransactionMapper {
    static func toHomeTransaction(
        _ dto: NativeHomeTransactionDTO,
        onAction: ((String, String) -> Void)? = nil
    ) -> HomeTransaction {
        HomeTransaction(
            id: dto.id,
            counterparty: dto.counterparty,
            counterpartyBadge: dto.counterpartyBadge,
            timestamp: Date(timeIntervalSince1970: dto.timestampMs / 1000),
            amount: dto.amountFormatted,
            kind: HomeTransactionKind(rawValue: dto.kind) ?? .received,
            avatar: avatar(from: dto.avatar),
            pending: dto.pending,
            phaseLabel: dto.phaseLabel,
            actions: (dto.actions ?? []).map { action in
                TransactionRowAction(
                    title: action.title,
                    style: action.style == "gradient" ? .gradient : .neutral,
                    icon: action.icon,
                    onTap: { onAction?(dto.id, action.id) }
                )
            },
            legKind: dto.legKind ?? "send",
            canShowCancel: dto.canShowCancel ?? false
        )
    }

    static func decode(_ json: String?, onAction: ((String, String) -> Void)? = nil) -> [HomeTransaction] {
        guard let json, let data = json.data(using: .utf8) else { return [] }
        do {
            let dtos = try JSONDecoder().decode([NativeHomeTransactionDTO].self, from: data)
            return dtos.map { toHomeTransaction($0, onAction: onAction) }
        } catch {
            print("[NativeUI] Failed to decode transactions: \(error)")
            return []
        }
    }
    // avatar(from:) unchanged
}
```

Note `HomeTransaction`'s memberwise init: `actions` sits between `phaseLabel` and `legKind` — the
call above passes it positionally-by-label, which matches the struct's property order.

- [ ] **Step 5: Share glyph on action buttons — exact Figma icon**

Fetch the Share button glyph from frame `7645-4792` (`mcp__figma__get_screenshot` zoomed, or
`get_design_context` on the button node) and compare against the existing
`ShareBoxLineIconShape` / `ShareForwardFillIconShape` in `ios/Shapes/IconShapes.swift`. If one
matches, use it; otherwise trace the exact vector into a new `ShareActionIconShape` in
`IconShapes.swift`. Then in `ActivityListRow.swift` replace `actionButton`'s label:

```swift
    private func actionButton(_ action: TransactionRowAction) -> some View {
        Button(action: action.onTap) {
            HStack(spacing: 8) {
                if action.icon == "share" {
                    ShareBoxLineIconShape() // ← or the shape chosen above
                        .fill(Color.white)
                        .frame(width: 16, height: 16)
                }
                Text(action.title)
                    .font(.appBodySemibold)
                    .foregroundColor(.white)
            }
            .frame(maxWidth: .infinity)
            .frame(height: 38)
            .background(actionBackground(action.style))
        }
        .buttonStyle(ScaleButtonStyle())
    }
```

- [ ] **Step 6: Wire the event through both bridges**

`NativeHomeExpoView.swift`: add `let onTransactionAction = EventDispatcher()`.
`NativeHomeModule.swift`: add `"onTransactionAction"` to `Events(...)`, and change both decode
props:

```swift
            Prop("transactions") { (view, json: String?) in
                let parsed = NativeHomeTransactionMapper.decode(json, onAction: { [weak view] id, actionId in
                    view?.onTransactionAction(["id": id, "actionId": actionId])
                })
                DispatchQueue.main.async { view.viewModel.transactions = parsed }
            }

            Prop("pendingTransactions") { (view, json: String?) in
                let parsed = NativeHomeTransactionMapper.decode(json, onAction: { [weak view] id, actionId in
                    view?.onTransactionAction(["id": id, "actionId": actionId])
                })
                DispatchQueue.main.async { view.viewModel.pendingTransactions = parsed }
            }
```

Same pattern in `NativeActivityExpoView.swift` (new dispatcher) + `NativeActivityModule.swift`
(`Events` + the `transactions` Prop decode).

- [ ] **Step 7: Activity pending filter includes the new kind**

In `ActivityView.swift`'s `matchesFilter`, extend the `.pending` case that currently special-cases
`.incomingRequest` to also match `.outgoingRequest` (read the function and mirror the existing
clause).

- [ ] **Step 8: Build-verify the native module**

Run: `xcodebuild -workspace ios/walletmobile.xcworkspace -scheme NativeUI -sdk iphonesimulator build 2>&1 | tail -5`
Expected: `BUILD SUCCEEDED`. Then `pnpm typecheck` — clean.

---

### Task 4: Home latest-request card (SwiftUI + bridge props)

**Files:**
- Create: `modules/native-ui/ios/Screens/Home/HomeRequestCard.swift`
- Modify: `modules/native-ui/ios/Screens/Home/HomeGetStartedView.swift`
- Modify: `modules/native-ui/ios/Components/Shared/ActivityListRow.swift` (un-`private`
  `StatusBadgeView` so the card reuses the gold badge)
- Modify: `modules/native-ui/ios/Bridge/Home/NativeHomeModule.swift`, `NativeHomeExpoView.swift`
- Modify: `modules/native-ui/index.ts`

**Interfaces:**
- Consumes: `StatusBadgeView(label: "You owe", style: .request)`, `GradientInitialAvatar`,
  `AppTheme`, `ScaleButtonStyle`, `TimestampDisplay.rowLabel(for:)`.
- Produces (TS): `NativeHomeViewProps.latestRequest?: string | null` (JSON
  `{ id, tag, timestampMs, amountFormatted, avatarColorHex: [string, string] }`) and
  `onRequestCardAction?: (event: { nativeEvent: { id: string; action: "send" | "decline" } }) => void`.

- [ ] **Step 1: TS props** — in `modules/native-ui/index.ts` add to `NativeHomeViewProps`:

```ts
  /** JSON `{id, tag, timestampMs, amountFormatted, avatarColorHex}` for the newest pending
   *  incoming payment request, or null/undefined to hide the card (frame 7645-4203). */
  latestRequest?: string | null
  onRequestCardAction?: (event: { nativeEvent: { id: string; action: "send" | "decline" } }) => void
```

- [ ] **Step 2: Make `StatusBadgeView` reusable** — in `ActivityListRow.swift` change
  `private struct StatusBadgeView` to `struct StatusBadgeView`, and move
  `enum StatusBadgeStyle` usage as-is (it's an extension of `ActivityListRow`; keep the reference
  `ActivityListRow.StatusBadgeStyle` from the card, no restructuring).

- [ ] **Step 3: Create `HomeRequestCard.swift`**

Match frame `7645-4203`: gradient-bordered card, 44pt contact avatar, `@tag` + row-style
timestamp, right column signed amount + gold "You owe" badge, Decline/Send buttons. Fetch the
frame screenshot for spacing sanity, then:

```swift
import SwiftUI

struct HomeRequestCardModel: Equatable {
    let id: String
    let tag: String
    let timestamp: Date
    let amount: String
    let avatarColors: [Color]

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id && lhs.amount == rhs.amount }
}

/// Home hero card for the newest pending incoming payment request
/// (Figma 7645-4203). Decline is immediate; Send opens the request sheet.
struct HomeRequestCard: View {
    let model: HomeRequestCardModel
    var onDecline: () -> Void
    var onSend: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            HStack(spacing: 8) {
                GradientInitialAvatar(name: model.tag, colors: model.avatarColors, size: 44)
                    .frame(width: 44, height: 44)

                VStack(alignment: .leading, spacing: 4) {
                    Text("@\(model.tag)")
                        .font(.appCardTitleMedium)
                        .foregroundColor(AppTheme.primaryText)
                    Text(TimestampDisplay.rowLabel(for: model.timestamp))
                        .font(.appCaption)
                        .foregroundColor(AppTheme.secondaryText)
                }

                Spacer(minLength: 12)

                VStack(alignment: .trailing, spacing: 4) {
                    Text(model.amount)
                        .font(.appCardTitleMedium)
                        .foregroundColor(AppTheme.primaryText)
                    StatusBadgeView(label: "You owe", style: .request)
                }
            }

            HStack(spacing: 12) {
                actionButton("Decline", gradient: false, action: onDecline)
                actionButton("Send", gradient: true, action: onSend)
            }
        }
        .padding(16)
        .background(
            RoundedRectangle(cornerRadius: 16)
                .fill(Color.white.opacity(0.05))
                .overlay(
                    RoundedRectangle(cornerRadius: 16)
                        .strokeBorder(AppTheme.purpleCyanGradient, lineWidth: 1.5)
                )
        )
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Payment request from @\(model.tag) for \(model.amount)")
    }

    private func actionButton(_ title: String, gradient: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.appBodySemibold)
                .foregroundColor(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 38)
                .background(
                    Group {
                        if gradient {
                            Capsule().fill(AppTheme.purpleCyanGradient)
                        } else {
                            Capsule()
                                .fill(Color.white.opacity(0.1))
                                .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
                        }
                    }
                )
        }
        .buttonStyle(ScaleButtonStyle())
    }
}

#Preview("Home request card") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        HomeRequestCard(
            model: HomeRequestCardModel(
                id: "req-1",
                tag: "cyphergirl",
                timestamp: Date(),
                amount: "-$50.25",
                avatarColors: [Color(hex: "#7C5CFF"), Color(hex: "#37B6FF")]
            ),
            onDecline: { print("decline") },
            onSend: { print("send") }
        )
        .padding(24)
    }
}
```

- [ ] **Step 4: Mount in `HomeGetStartedView`**

Add stored props:

```swift
    var latestRequest: HomeRequestCardModel? = nil
    var onRequestCardAction: ((String, String) -> Void)? = nil
```

Insert between the invite-card block and the funded/unfunded card switch (i.e. right before the
`if userHasFunded {` line):

```swift
                    if let latestRequest {
                        HomeRequestCard(
                            model: latestRequest,
                            onDecline: { onRequestCardAction?(latestRequest.id, "decline") },
                            onSend: { onRequestCardAction?(latestRequest.id, "send") }
                        )
                        .padding(.bottom, 32)
                    }
```

- [ ] **Step 5: Bridge**

`NativeHomeExpoView.swift`: `HomeViewModel` gains `@Published var latestRequest: HomeRequestCardModel? = nil`;
`NativeHomeContentView` gains `var onRequestCardAction: (String, String) -> Void` and passes
`latestRequest: viewModel.latestRequest, onRequestCardAction: onRequestCardAction` into
`HomeGetStartedView`; the ExpoView gains `let onRequestCardAction = EventDispatcher()` and passes
`onRequestCardAction: { [weak self] id, action in self?.onRequestCardAction(["id": id, "action": action]) }`.

`NativeHomeModule.swift`: add `"onRequestCardAction"` to `Events(...)` and:

```swift
            Prop("latestRequest") { (view, json: String?) in
                struct CardDTO: Decodable {
                    let id: String
                    let tag: String
                    let timestampMs: Double
                    let amountFormatted: String
                    let avatarColorHex: [String]
                }
                var model: HomeRequestCardModel? = nil
                if let json, let data = json.data(using: .utf8),
                   let dto = try? JSONDecoder().decode(CardDTO.self, from: data) {
                    model = HomeRequestCardModel(
                        id: dto.id,
                        tag: dto.tag,
                        timestamp: Date(timeIntervalSince1970: dto.timestampMs / 1000),
                        amount: dto.amountFormatted,
                        avatarColors: dto.avatarColorHex.map { Color(hex: $0) }
                    )
                }
                let resolved = model
                DispatchQueue.main.async { view.viewModel.latestRequest = resolved }
            }
```

(`import SwiftUI` in the module file if not present, for `Color`.)

- [ ] **Step 6: Build-verify**

Run: `xcodebuild -workspace ios/walletmobile.xcworkspace -scheme NativeUI -sdk iphonesimulator build 2>&1 | tail -5`
Expected: `BUILD SUCCEEDED`.

---

### Task 5: RN wiring — card + rows + action handlers on Home and Activity

**Files:**
- Create: `src/hooks/useDeclineRequest.ts`
- Create: `src/hooks/useRequestRowActions.ts` (amended 2026-07-07: shared hook instead of
  duplicating the handler pair in both pages)
- Modify: `app/(tabs)/index.tsx`
- Modify: `app/activity.tsx`

**Interfaces:**
- Consumes: Task 2 exports; Task 1 subscription (feeds auto-refresh); Task 3 `onTransactionAction`;
  Task 4 `latestRequest`/`onRequestCardAction`; Task 6 `useRequestResult` (runs BEFORE this task
  in the amended order); `useRefundFlow().startRefund(url, amount)`;
  `RequestDelivery.announce(request)`; `RequestStorage`.
- Produces: `useDeclineRequest(): (id: string) => Promise<void>` (local flip + XMTP signal, never
  throws) — Task 6 attaches the result sheet to its call sites; Task 8 reuses the hook.
- Send actions navigate: `router.navigate({ pathname: "/(tabs)/payments", params: { openRequestId: id } })`
  (param handled in Task 8 — until then the payments page ignores it; acceptable mid-plan state).

- [ ] **Step 1: Create `src/hooks/useDeclineRequest.ts`**

```ts
/**
 * Decline an incoming payment request from any surface: flip the local row,
 * then best-effort signal the requester over XMTP so their outgoing row shows
 * "Declined". Mirrors PaymentLandingScreen's decline; extracted so Home /
 * Activity / the request sheet share one implementation.
 */

import { useCallback, useMemo } from "react"
import { RequestBroadcaster, TagService, useAztecContext } from "@obsidion/front-core"

import { XmtpClientManager } from "../backend/xmtp/XmtpClientManager"
import { createXmtpSenderAdapter } from "../backend/xmtp/XmtpSenderAdapter"
import { ENS_GATEWAY_URL } from "../config"
import { RequestStorage } from "../utils/requestStorage"

export function useDeclineRequest() {
  const { rollupAddress } = useAztecContext()
  const tagService = useMemo(() => new TagService(ENS_GATEWAY_URL), [])
  const broadcaster = useMemo(
    () => new RequestBroadcaster(createXmtpSenderAdapter(XmtpClientManager.getInstance())),
    [],
  )

  return useCallback(
    async (id: string) => {
      const target = await RequestStorage.findById(id)
      await RequestStorage.setStatus(id, "declined")
      if (!target?.contactTag) return
      try {
        const resolved = await tagService.resolveL2(target.contactTag, rollupAddress ?? "")
        if ("retired" in resolved) return
        await broadcaster.signalDeclined({
          recipientXmtpAddress: resolved.xmtpAddress,
          requestId: id,
          networkId: rollupAddress ?? "",
        })
      } catch (err) {
        console.warn("[requests] request-declined signal failed", err)
      }
    },
    [tagService, broadcaster, rollupAddress],
  )
}
```

Check the exact import names against `src/components/PaymentLandingScreen.tsx` lines 110-130
(`TagService`, `RequestBroadcaster`, `createXmtpSenderAdapter`, `XmtpClientManager`, and where
`ENS_GATEWAY_URL` comes from) and mirror them exactly.

- [ ] **Step 2: Home (`app/(tabs)/index.tsx`)**

Imports: `usePaymentRequests` (`../../src/hooks/usePaymentRequests`), `useDeclineRequest`,
`transformPaymentRequests`, `buildRequestShareUrl` (`../../src/utils/requestRows`),
`RequestStorage`, `RequestDelivery` (`../../src/utils/requestStorage`), `Share` from
`react-native`.

Inside `HomeWithAccount`, after the existing feed memos:

```ts
  const paymentRequests = usePaymentRequests()
  const declineRequest = useDeclineRequest()

  const requestRows = useMemo(
    () => transformPaymentRequests(paymentRequests.requests, { now: Date.now() }),
    [paymentRequests.requests, terminalFlashTick],
  )
```

Change `pendingTransactionsJson` to merge request rows first:

```ts
  const pendingTransactionsJson = useMemo(
    () =>
      JSON.stringify(
        [...requestRows, ...homeFeedSplit.pending].sort((a, b) => b.timestampMs - a.timestampMs),
      ),
    [requestRows, homeFeedSplit],
  )
```

Latest-request card payload (newest pending, non-expired incoming):

```ts
  const latestRequestJson = useMemo(() => {
    const now = Date.now()
    const newest = paymentRequests.requests
      .filter(
        (r) =>
          r.direction === "incoming" &&
          r.status === "pending" &&
          (r.expiresAt == null || r.expiresAt > now),
      )
      .sort((a, b) => b.createdAt - a.createdAt)[0]
    if (!newest) return null
    return JSON.stringify({
      id: newest.id,
      tag: newest.contactTag,
      timestampMs: newest.createdAt,
      // No digit grouping — matches the feed-row formatters (requestRows.usd, txDetail.formatCurrency).
      amountFormatted: `-$${newest.amount.toFixed(2)}`,
      avatarColorHex: avatarColorsForTag(newest.contactTag),
    })
  }, [paymentRequests.requests])
```

Actions dispatch through the shared hook (amended). First create
`src/hooks/useRequestRowActions.ts`:

```ts
/**
 * Shared row/card action dispatcher for payment-request and sent-paylink rows
 * (Home pending tab + Activity). Switches on the action ids emitted by
 * transformPaymentRequests / transformTransactions.
 */

import { useCallback } from "react"
import { Share } from "react-native"
import { useRouter } from "expo-router"

import type { NativeHomeTransactionDTO } from "../../modules/native-ui"
import { useRequestResult } from "../requests/RequestResultProvider"
import { buildRequestShareUrl } from "../utils/requestRows"
import { RequestDelivery, RequestStorage } from "../utils/requestStorage"
import { useDeclineRequest } from "./useDeclineRequest"

interface UseRequestRowActionsArgs {
  /** Bare current-user tag — requester identity for the share re-mint. */
  userTag: string
  /** Row lookup for paylink actions (refund / share-link). */
  findRow: (id: string) => NativeHomeTransactionDTO | undefined
  startRefund: (claimURL: string, amount: string) => void
}

export function useRequestRowActions({ userTag, findRow, startRefund }: UseRequestRowActionsArgs) {
  const router = useRouter()
  const declineRequest = useDeclineRequest()
  const requestResult = useRequestResult()

  const run = useCallback(
    async (id: string, actionId: string) => {
      switch (actionId) {
        case "send":
          router.navigate({ pathname: "/(tabs)/payments", params: { openRequestId: id } })
          return
        case "decline":
          await declineRequest(id)
          requestResult.show("Request declined!", "declined")
          return
        case "cancel":
          await RequestStorage.setStatus(id, "cancelled")
          return
        case "remind": {
          const target = await RequestStorage.findById(id)
          if (target) void RequestDelivery.announce(target)
          return
        }
        case "share": {
          const target = await RequestStorage.findById(id)
          const url = target ? buildRequestShareUrl(target, userTag) : null
          if (url) await Share.share({ message: url })
          return
        }
        case "refund": {
          const row = findRow(id)
          if (row?.paylink?.claimURL) startRefund(row.paylink.claimURL, row.amountFormatted ?? "")
          return
        }
        case "share-link": {
          const row = findRow(id)
          if (row?.paylink?.claimURL) await Share.share({ message: row.paylink.claimURL })
          return
        }
      }
    },
    [router, declineRequest, requestResult, userTag, findRow, startRefund],
  )

  const onTransactionAction = useCallback(
    (event: { nativeEvent: { id: string; actionId: string } }) =>
      void run(event.nativeEvent.id, event.nativeEvent.actionId).catch((err) =>
        console.warn("[requests] row action failed", err),
      ),
    [run],
  )

  const onRequestCardAction = useCallback(
    (event: { nativeEvent: { id: string; action: "send" | "decline" } }) =>
      void run(event.nativeEvent.id, event.nativeEvent.action).catch((err) =>
        console.warn("[requests] card action failed", err),
      ),
    [run],
  )

  return { onTransactionAction, onRequestCardAction }
}
```

Then consume it in Home:

```ts
  const findFeedRow = useCallback(
    (id: string) => mergedTransactions.find((t) => t.id === id),
    [mergedTransactions],
  )
  const { onTransactionAction, onRequestCardAction } = useRequestRowActions({
    userTag: userTag ?? "",
    findRow: findFeedRow,
    startRefund,
  })
```

Guard the row-tap handler: at the top of `handleHomeTransactionTap`, before the DTO lookup:

```ts
      if (paymentRequests.findById(id)) return // request rows act via their buttons only
```

Pass to `<NativeHomeView …>`: `latestRequest={latestRequestJson}`,
`onRequestCardAction={onRequestCardAction}`, `onTransactionAction={onTransactionAction}`.

Check what `userTag` is called in this file (it exists — used for `userHandle`); use that exact
variable for the share re-mint.

- [ ] **Step 3: Activity (`app/activity.tsx`)**

Same imports (paths relative to `app/`: `../src/hooks/...`, `../src/utils/requestRows`). In
`ActivityTab`:

- `const paymentRequests = usePaymentRequests()`, `const declineRequest = useDeclineRequest()`.
- Current-user tag for share re-mint: reuse the identity source PaymentLandingScreen uses
  (`useCurrentWalletIdentity`, `normalizeTag`) — `const currentUserTag = useCurrentWalletIdentity().tag ?? ""`
  (verify the hook's exact return shape at its definition and mirror the landing screen's
  `currentUserTag` derivation).
- Prepend rows in `mergedTransactions`:

```ts
    return [
      ...transformPaymentRequests(paymentRequests.requests, { now }),
      ...transformTransactions(transactions, resolveTag, { ... }),  // existing
      ...
    ]
```

(add `paymentRequests.requests` to the memo deps.)
- Consume the shared hook exactly as in Step 2 (with `currentUserTag` in place of `userTag` and
  the activity page's `mergedTransactions` behind `findFeedRow`), pass
  `onTransactionAction={onTransactionAction}` to `<NativeActivityView …>`.
- Guard `handleTransactionTap` identically: `if (paymentRequests.findById(id)) return`.

- [ ] **Step 4: Sent-paylink row actions (`transformTransactions` in `app/activity.tsx`)**

In the returned DTO literal (after `paylink: paylinkDetail ?? undefined,`) add:

```ts
      // Row actions (frame 7645-4792). Share is always available on a sent
      // paylink; Cancel (refund) only once the escrow is reclaimable — the
      // contract only lets the creator reclaim an EXPIRED link (see the
      // buildTxDetailDTO note re: cancelReclaim).
      actions: paylinkDetail
        ? [
            ...(paylinkDetail.expirationStatus === "Expired"
              ? [{ id: "refund", title: "Cancel", style: "neutral" as const }]
              : []),
            ...(paylinkDetail.expirationStatus === "Awaiting claim" ||
            paylinkDetail.expirationStatus === "Expired"
              ? [{ id: "share-link", title: "Share", style: "gradient" as const, icon: "share" as const }]
              : []),
          ]
        : undefined,
```

**Spec deviation (record in DESIGN.md + spec, Task 9):** frame 2 shows Cancel on every pending
sent-paylink; the escrow contract only allows reclaim after expiry, so Cancel appears only on
expired links.

- [ ] **Step 5: Verify**

Run: `pnpm typecheck && pnpm test`
Expected: clean; existing `test/tabs/activityTransforms.test.ts` still passes (transform changes
are additive).

---

### Task 6: Result sheet — `RequestDeclinedSheet`, `NativeRequestResultSheet` module, provider, per-tab overlays

**Files:**
- Create: `modules/native-ui/ios/Screens/Payments/RequestResult/RequestResultSheetContentView.swift`
- Create: `modules/native-ui/ios/Screens/Payments/RequestResult/RequestResultSheetViewModel.swift`
- Create: `modules/native-ui/ios/Bridge/Payments/RequestResult/NativeRequestResultSheetModule.swift`
- Create: `modules/native-ui/ios/Bridge/Payments/RequestResult/NativeRequestResultSheetExpoView.swift`
- Create: `src/requests/RequestResultProvider.tsx`
- Modify: `modules/native-ui/index.ts`, `modules/native-ui/expo-module.config.json`
- Modify: `app/_layout.tsx`, `app/(tabs)/index.tsx`, `app/activity.tsx`

**Interfaces:**
- Produces (Swift): `RequestResultCard(title: String, variant: RequestResultVariant, onFinished: () -> Void)`
  with `enum RequestResultVariant: String { case sent, declined }` — Task 7's sheet reuses it.
- Produces (TS): `NativeRequestResultSheetView` (props `visible: boolean`, `title: string`,
  `variant: "sent" | "declined"`, event `onFinished`); `RequestResultProvider` +
  `useRequestResult(): { active: { title: string; variant: "sent" | "declined" } | null, show(title, variant): void, dismiss(): void }`.

- [ ] **Step 1: SwiftUI — `RequestResultSheetContentView.swift`**

The `.sent` variant is literally `PaylinkLinkReadySheet` (the Figma tile IS the success Lottie's
baked-in card). The `.declined` variant mirrors `PaylinkAnimationSheet`'s chrome
(`SendFundsLinkContentView.swift:444`) with a drawn X tile. Before writing the X, fetch frame
`8296-9632` (`get_screenshot`, zoomed on the tile) to match stroke weight/size.

```swift
import SwiftUI

enum RequestResultVariant: String {
    case sent
    case declined
}

/// One-shot result celebration for payment requests: "Money sent!" (success
/// Lottie) or "Request declined!" (drawn X tile). Auto-fires `onFinished`.
struct RequestResultCard: View {
    let title: String
    let variant: RequestResultVariant
    var onFinished: () -> Void

    var body: some View {
        switch variant {
        case .sent:
            PaylinkLinkReadySheet(title: title, onFinished: onFinished)
        case .declined:
            RequestDeclinedSheet(title: title, onFinished: onFinished)
        }
    }
}

/// Declined celebration (Figma 8296-9632): PaylinkAnimationSheet chrome with a
/// gradient-circle X tile instead of a Lottie. Auto-dismisses after 2.8s.
struct RequestDeclinedSheet: View {
    let title: String
    var onFinished: () -> Void

    @State private var drawn = false
    @State private var didFinish = false

    private func finishOnce() {
        guard !didFinish else { return }
        didFinish = true
        onFinished()
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            Color(hex: "#030303")
                .opacity(0.75)
                .ignoresSafeArea()

            VStack(spacing: 16) {
                TitleGradientText(
                    text: title,
                    font: .scaledSen(24, weight: .semibold, relativeTo: .title2)
                )
                .frame(height: 40)

                ZStack {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(Color.white.opacity(0.1))
                    Circle()
                        .fill(AppTheme.purpleCyanGradient)
                        .frame(width: 96, height: 96)
                    DeclineCrossShape()
                        .trim(from: 0, to: drawn ? 1 : 0)
                        .stroke(Color.white, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                        .frame(width: 34, height: 34)
                        .animation(.easeOut(duration: 0.4).delay(0.15), value: drawn)
                }
                .frame(width: 160, height: 164)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .padding(24)
            .frame(maxWidth: .infinity)
            .overlay(alignment: .top) {
                SheetDragHandle(opacity: 0.3)
                    .padding(.top, 8)
            }
            .background(
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .fill(AppTheme.sheetSurface)
            )
            .padding(.horizontal, 24)
            .padding(.bottom, 24)
            .colorScheme(.dark)
            .transition(.move(edge: .bottom))
        }
        .onAppear {
            drawn = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.8) { finishOnce() }
        }
    }
}

/// The X — two crossing strokes, drawn corner-to-corner.
struct DeclineCrossShape: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: rect.minX, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        p.move(to: CGPoint(x: rect.maxX, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        return p
    }
}

struct RequestResultSheetContentView: View {
    @ObservedObject var viewModel: RequestResultSheetViewModel
    var onFinished: () -> Void

    var body: some View {
        Group {
            if viewModel.visible {
                RequestResultCard(
                    title: viewModel.title,
                    variant: RequestResultVariant(rawValue: viewModel.variant) ?? .sent,
                    onFinished: onFinished
                )
            }
        }
        .animation(.easeInOut(duration: 0.25), value: viewModel.visible)
    }
}

#Preview("Declined") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        RequestDeclinedSheet(title: "Request declined!", onFinished: { print("done") })
    }
}
```

`RequestResultSheetViewModel.swift`:

```swift
import SwiftUI

final class RequestResultSheetViewModel: ObservableObject {
    @Published var visible = false
    @Published var title = ""
    @Published var variant = "sent"
}
```

- [ ] **Step 2: Bridge module + ExpoView**

`NativeRequestResultSheetExpoView.swift` — follow the `NativeActivityExpoView` hosting pattern
exactly (UIHostingController, clear background, four-anchor constraints, `parentViewController`
child attach):

```swift
import ExpoModulesCore
import SwiftUI

public final class NativeRequestResultSheetExpoView: ExpoView {
    private var hostingController: UIHostingController<RequestResultSheetContentView>?
    let viewModel = RequestResultSheetViewModel()

    let onFinished = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = RequestResultSheetContentView(
                viewModel: viewModel,
                onFinished: { [weak self] in self?.onFinished() }
            )
            let hc = UIHostingController(rootView: contentView)
            hc.view.backgroundColor = .clear
            addSubview(hc.view)
            hc.view.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([
                hc.view.topAnchor.constraint(equalTo: topAnchor),
                hc.view.bottomAnchor.constraint(equalTo: bottomAnchor),
                hc.view.leadingAnchor.constraint(equalTo: leadingAnchor),
                hc.view.trailingAnchor.constraint(equalTo: trailingAnchor),
            ])
            hostingController = hc
            if let parentVC = self.parentViewController {
                parentVC.addChild(hc)
                hc.didMove(toParent: parentVC)
            }
        }
    }
}
```

`NativeRequestResultSheetModule.swift`:

```swift
import ExpoModulesCore

public class NativeRequestResultSheetModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeRequestResultSheet")

        View(NativeRequestResultSheetExpoView.self) {
            Events("onFinished")

            Prop("visible") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.visible = value ?? false }
            }
            Prop("title") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.title = value ?? "" }
            }
            Prop("variant") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.variant = value ?? "sent" }
            }
        }
    }
}
```

Register `"NativeRequestResultSheetModule"` in `modules/native-ui/expo-module.config.json`.

- [ ] **Step 3: TS export** — in `modules/native-ui/index.ts` add:

```ts
export interface NativeRequestResultSheetViewProps extends ViewProps {
  visible: boolean
  title: string
  variant: "sent" | "declined"
  onFinished?: () => void
}
```

Then mirror an existing view registration (find the `views` map at ~line 1435 and the `Fallback`
map at ~line 1540): add a `requestResultSheet` entry with
`requireNativeViewManager<NativeRequestResultSheetViewProps>("NativeRequestResultSheet")` and
export `export const NativeRequestResultSheetView = views.requestResultSheet`.

- [ ] **Step 4: `src/requests/RequestResultProvider.tsx`**

```tsx
/**
 * Root-level state for the one-shot request result celebration ("Money sent!"
 * / "Request declined!"). The native sheet is NOT hosted here — per-tab
 * overlays (Home / Activity) read `useRequestResult()` and render
 * `NativeRequestResultSheetView`, following the refund-flow precedent of no
 * root-hosted native modals.
 */

import React, { createContext, useCallback, useContext, useMemo, useState } from "react"

export interface RequestResultState {
  title: string
  variant: "sent" | "declined"
}

interface RequestResultValue {
  active: RequestResultState | null
  show: (title: string, variant: "sent" | "declined") => void
  dismiss: () => void
}

const RequestResultContext = createContext<RequestResultValue | null>(null)

export function RequestResultProvider({ children }: { children: React.ReactNode }) {
  const [active, setActive] = useState<RequestResultState | null>(null)
  const show = useCallback(
    (title: string, variant: "sent" | "declined") => setActive({ title, variant }),
    [],
  )
  const dismiss = useCallback(() => setActive(null), [])
  const value = useMemo(() => ({ active, show, dismiss }), [active, show, dismiss])
  return <RequestResultContext.Provider value={value}>{children}</RequestResultContext.Provider>
}

export function useRequestResult(): RequestResultValue {
  const value = useContext(RequestResultContext)
  if (!value) throw new Error("useRequestResult must be used within RequestResultProvider")
  return value
}
```

Mount in `app/_layout.tsx` directly inside `RefundFlowProvider` (same nesting level pattern).

- [ ] **Step 5: Per-tab overlays + hook into declines**

In `app/(tabs)/index.tsx` and `app/activity.tsx`:

```tsx
const requestResult = useRequestResult()
```

Render as the LAST absolute-fill overlay before the closing `</View>` in each page:

```tsx
      {requestResult.active && (
        <NativeRequestResultSheetView
          style={[StyleSheet.absoluteFill, { zIndex: 40 }]}
          visible
          title={requestResult.active.title}
          variant={requestResult.active.variant}
          onFinished={requestResult.dismiss}
        />
      )}
```

The decline → `requestResult.show("Request declined!", "declined")` call lives in Task 5's shared
`useRequestRowActions` hook (amended order: this task runs BEFORE Task 5, so only the overlays
land here; they render nothing until Task 5 wires the decline path).

- [ ] **Step 6: Verify**

Run: `xcodebuild -workspace ios/walletmobile.xcworkspace -scheme NativeUI -sdk iphonesimulator build 2>&1 | tail -5`
then `pnpm typecheck`.
Expected: `BUILD SUCCEEDED`; tsc clean.

---

### Task 7: `NativeRequestPay` sheet (frame 4 + sending/success/declined/error steps)

**Files:**
- Create: `modules/native-ui/ios/Screens/Payments/RequestPay/RequestPayViewModel.swift`
- Create: `modules/native-ui/ios/Screens/Payments/RequestPay/RequestPayContentView.swift`
- Create: `modules/native-ui/ios/Bridge/Payments/RequestPay/NativeRequestPayModule.swift`
- Create: `modules/native-ui/ios/Bridge/Payments/RequestPay/NativeRequestPayExpoView.swift`
- Modify: `modules/native-ui/index.ts`, `modules/native-ui/expo-module.config.json`

**Interfaces:**
- Consumes: `PaylinkProvingSheet(title:paused:cancelAccessibilityId:onCancel:)`,
  `PaylinkLinkReadySheet(title:onFinished:)`, `RequestResultCard`/`RequestDeclinedSheet` (Task 6),
  `SheetSurface`, `GlassCircleButton`, `BackArrowShape`, `ClockIconShape`, `ScaleButtonStyle`,
  `AppTheme`.
- Produces (TS): `NativeRequestPayView` with props `visible: boolean`,
  `step: "review" | "sending" | "success" | "declined" | "error"`, `requesterTag: string` (bare),
  `amountLabel: string` ("$50.25"), `dateLabel: string`, `note: string` ("" hides the row),
  `expiryLabel: string` ("" hides the row), `errorMessage: string`, `signing: boolean`; events
  `onBack`, `onSendTap`, `onDeclineTap`, `onCancelSending`, `onRetry`, `onFinished`.

- [ ] **Step 1: ViewModel**

```swift
import SwiftUI

final class RequestPayViewModel: ObservableObject {
    @Published var visible = false
    /// review | sending | success | declined | error
    @Published var step = "review"
    @Published var requesterTag = ""
    @Published var amountLabel = ""
    @Published var dateLabel = ""
    @Published var note = ""
    @Published var expiryLabel = ""
    @Published var errorMessage = ""
    /// Pauses the proving-sheet countdown while the passkey modal is up.
    @Published var signing = false
}
```

- [ ] **Step 2: ContentView**

Mirror `ClaimPaylinkContentView`'s step switch + confirm overlay (structure verified at
`ClaimPaylinkContentView.swift:190-470`); before styling, fetch frame `7787-4728` with
`get_screenshot` for spacing checks.

```swift
import SwiftUI

/// Payment-request review sheet (Figma 7787-4728) + the follow-on
/// sending/success/declined/error steps. The unified accept surface for
/// intercepted request links and stored incoming requests; send execution is
/// driven by the React side (usePaymentFlow) — this view only renders steps.
struct RequestPayContentView: View {
    @ObservedObject var viewModel: RequestPayViewModel
    var onBack: () -> Void
    var onSendTap: () -> Void
    var onDeclineTap: () -> Void
    var onCancelSending: () -> Void
    var onRetry: () -> Void
    var onFinished: () -> Void

    var body: some View {
        Group {
            if viewModel.visible {
                switch viewModel.step {
                case "sending":
                    PaylinkProvingSheet(
                        title: "Sending...",
                        paused: viewModel.signing,
                        cancelAccessibilityId: "request-pay-cancel-during-sending",
                        onCancel: onCancelSending
                    )
                    .transition(.opacity)
                case "success":
                    PaylinkLinkReadySheet(title: "Money sent!", onFinished: onFinished)
                        .transition(.opacity)
                case "declined":
                    RequestDeclinedSheet(title: "Request declined!", onFinished: onFinished)
                        .transition(.opacity)
                default: // review | error
                    reviewOverlay
                }
            }
        }
        .animation(.easeInOut(duration: 0.25), value: viewModel.step)
        .animation(.easeInOut(duration: 0.25), value: viewModel.visible)
    }

    private var reviewOverlay: some View {
        ZStack {
            Color.black.opacity(0.6)
                .ignoresSafeArea()
                .onTapGesture { onBack() }

            VStack(spacing: 0) {
                Spacer(minLength: 0)
                SheetSurface {
                    Group {
                        if viewModel.step == "error" {
                            errorBody
                        } else {
                            reviewBody
                        }
                    }
                    .padding(24)
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 24)
            }
        }
        .colorScheme(.dark)
    }

    private var reviewBody: some View {
        VStack(spacing: 16) {
            header

            VStack(spacing: 12) {
                youOwePill
                Text(viewModel.amountLabel)
                    .font(.scaledSen(50, weight: .semibold))
                    .foregroundColor(AppTheme.primaryText)

                VStack(spacing: 8) {
                    Text("Payment requested")
                        .font(.scaledSen(24, weight: .bold))
                        .foregroundColor(AppTheme.primaryText)
                        .multilineTextAlignment(.center)
                    Text("Review the details below, then tap send.")
                        .font(.scaledSen(15))
                        .foregroundColor(AppTheme.secondaryText)
                        .multilineTextAlignment(.center)
                        .lineSpacing(3)
                        .frame(maxWidth: .infinity)
                }
            }

            requestFromCard
            detailsCard
            buttonRow
        }
    }

    private var errorBody: some View {
        VStack(spacing: 16) {
            header
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 40))
                .foregroundColor(.orange)
            Text(viewModel.errorMessage.isEmpty ? "Something went wrong." : viewModel.errorMessage)
                .font(.scaledSen(14))
                .foregroundColor(AppTheme.secondaryText)
                .multilineTextAlignment(.center)
            HStack(spacing: 12) {
                capsuleButton("Close", gradient: false, action: onBack)
                capsuleButton("Retry", gradient: true, action: onRetry)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
    }

    private var header: some View {
        HStack {
            GlassCircleButton(action: onBack, accessibilityLabel: "Back") {
                BackArrowShape()
                    .fill(Color.white)
                    .frame(width: 13, height: 11.25)
            }
            Spacer()
        }
        .frame(height: 40)
    }

    /// Gold "You owe" pill — same treatment as the claim sheet's "Owes you".
    private var youOwePill: some View {
        HStack(spacing: 4) {
            Text("You owe")
                .font(.appMicro)
                .foregroundColor(AppTheme.accentGold)
            ClockIconShape()
                .fill(AppTheme.accentGold, style: FillStyle(eoFill: true))
                .frame(width: 12, height: 12)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 2)
        .background(Capsule().fill(AppTheme.accentGold.opacity(0.03)))
        .shadow(color: .black.opacity(0.1), radius: 5)
    }

    private var requestFromCard: some View {
        HStack(spacing: 8) {
            Text("Request from")
                .font(.scaledSen(14, weight: .bold))
                .foregroundColor(AppTheme.primaryText)
            Spacer(minLength: 8)
            Text("@\(viewModel.requesterTag)")
                .font(.scaledSen(14, weight: .medium))
                .foregroundColor(AppTheme.primaryText)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(AppTheme.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(AppTheme.purpleCyanGradient, lineWidth: 1.5)
        )
    }

    private var detailsCard: some View {
        VStack(spacing: 20) {
            detailRow("Date", viewModel.dateLabel)
            detailRow("Amount", viewModel.amountLabel)
            if !viewModel.note.isEmpty {
                detailRow("Note", viewModel.note)
            }
            if !viewModel.expiryLabel.isEmpty {
                detailRow("Expiry duration", viewModel.expiryLabel)
            }
            Rectangle().fill(Color.white.opacity(0.1)).frame(height: 1)
            HStack(spacing: 8) {
                Text("Status")
                    .font(.scaledSen(14))
                    .foregroundColor(AppTheme.secondaryText)
                Spacer(minLength: 8)
                HStack(spacing: 6) {
                    Circle().fill(AppTheme.accentGold).frame(width: 8, height: 8)
                    Text("Pending")
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.accentGold)
                }
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(AppTheme.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
        )
    }

    private func detailRow(_ label: String, _ value: String) -> some View {
        HStack(spacing: 8) {
            Text(label)
                .font(.scaledSen(14))
                .foregroundColor(AppTheme.secondaryText)
            Spacer(minLength: 8)
            Text(value)
                .font(.scaledSen(14, weight: .semibold))
                .foregroundColor(AppTheme.primaryText)
                .lineLimit(2)
                .multilineTextAlignment(.trailing)
        }
    }

    private var buttonRow: some View {
        HStack(spacing: 12) {
            capsuleButton("Decline", gradient: false, action: onDeclineTap)
            capsuleButton("Send", gradient: true, action: onSendTap)
        }
    }

    private func capsuleButton(_ title: String, gradient: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.scaledSen(18, weight: .semibold))
                .foregroundColor(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 56)
                .background(
                    Group {
                        if gradient {
                            Capsule().fill(AppTheme.purpleCyanGradient)
                        } else {
                            Capsule()
                                .fill(Color.white.opacity(0.1))
                                .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
                        }
                    }
                )
        }
        .buttonStyle(ScaleButtonStyle())
    }
}

#Preview("Review — full details") {
    let vm = RequestPayViewModel()
    vm.visible = true
    vm.step = "review"
    vm.requesterTag = "cyphergirl"
    vm.amountLabel = "$50.25"
    vm.dateLabel = "Today, 14:32"
    vm.note = "Pizza dinner"
    vm.expiryLabel = "7 days"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        RequestPayContentView(
            viewModel: vm,
            onBack: { print("back") },
            onSendTap: { print("send") },
            onDeclineTap: { print("decline") },
            onCancelSending: { print("cancel") },
            onRetry: { print("retry") },
            onFinished: { print("finished") }
        )
    }
}

#Preview("Review — minimal") {
    let vm = RequestPayViewModel()
    vm.visible = true
    vm.step = "review"
    vm.requesterTag = "theo"
    vm.amountLabel = "$10.00"
    vm.dateLabel = "27 Feb, 18:00"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        RequestPayContentView(
            viewModel: vm,
            onBack: {}, onSendTap: {}, onDeclineTap: {},
            onCancelSending: {}, onRetry: {}, onFinished: {}
        )
    }
}
```

Check `SheetSurface`'s actual init (used in `ClaimPaylinkContentView.swift:203`) and match it.

- [ ] **Step 3: Bridge**

`NativeRequestPayExpoView.swift` — same hosting pattern as Task 6 Step 2, with dispatchers
`onBack, onSendTap, onDeclineTap, onCancelSending, onRetry, onFinished` wired into
`RequestPayContentView`'s closures.

`NativeRequestPayModule.swift`:

```swift
import ExpoModulesCore

public class NativeRequestPayModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeRequestPay")

        View(NativeRequestPayExpoView.self) {
            Events("onBack", "onSendTap", "onDeclineTap", "onCancelSending", "onRetry", "onFinished")

            Prop("visible") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.visible = value ?? false }
            }
            Prop("step") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.step = value ?? "review" }
            }
            Prop("requesterTag") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.requesterTag = value ?? "" }
            }
            Prop("amountLabel") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.amountLabel = value ?? "" }
            }
            Prop("dateLabel") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.dateLabel = value ?? "" }
            }
            Prop("note") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.note = value ?? "" }
            }
            Prop("expiryLabel") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.expiryLabel = value ?? "" }
            }
            Prop("errorMessage") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.errorMessage = value ?? "" }
            }
            Prop("signing") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.signing = value ?? false }
            }
        }
    }
}
```

Register `"NativeRequestPayModule"` in `expo-module.config.json`.

- [ ] **Step 4: TS view export** — `NativeRequestPayViewProps` (shape from Interfaces above) +
  `views.requestPay` registration + `export const NativeRequestPayView = views.requestPay`,
  mirroring Task 6 Step 3.

- [ ] **Step 5: Build-verify**

Run: `xcodebuild -workspace ios/walletmobile.xcworkspace -scheme NativeUI -sdk iphonesimulator build 2>&1 | tail -5`
Expected: `BUILD SUCCEEDED`.

---

### Task 8: Payments-route integration — `openRequestId`, link-intercept rework, dismissal

**Files:**
- Modify: `src/components/PaymentLandingScreen.tsx`
- Modify: `src/components/PaymentRequestClaimMount.tsx` (comment only — route target unchanged)

**Interfaces:**
- Consumes: `NativeRequestPayView` (Task 7), `useDeclineRequest` (Task 5),
  `formatRequestDateLabel` (Task 2), `paymentFlow.amountFlowProps`
  (`step/errorMessage/signing/onConfirmTap/onCancelConfirm/onRetry/onDone/onRequestLocalCancel`),
  `paymentFlow.startConfirm`, `useRequestResult` is NOT used here (the sheet renders its own
  steps).
- Produces: payments route handles `?openRequestId=<id>` (Task 5's Send actions) and reworked
  `?openRequest=<fragment>` (fixed-amount links open the sheet; any-amount links keep today's
  amount-entry path).

- [ ] **Step 1: State + step mapping**

Add to `PaymentLandingScreen` (near the other page-owned UI state):

```ts
  interface ActiveRequestPay {
    requestId: string
    requesterTag: string
    contact: SelectedContact
    amount: string
    amountLabel: string
    dateLabel: string
    note?: string
    expiryLabel?: string
    /** "declined" overrides the flow-derived step; null follows usePaymentFlow. */
    localStep: "declined" | null
    /** Where the decline signal goes: a stored row (id flip + signal) or a link packet (signal only). */
    source: "stored" | "link"
  }
```

(hoist the interface to module scope, above the component)

```ts
  const [activeRequestPay, setActiveRequestPay] = useState<ActiveRequestPay | null>(null)
  const activeRequestPayRef = useRef<ActiveRequestPay | null>(null)
  useEffect(() => {
    activeRequestPayRef.current = activeRequestPay
  }, [activeRequestPay])

  const requestPayStep = useMemo(() => {
    if (!activeRequestPay) return "review"
    if (activeRequestPay.localStep) return activeRequestPay.localStep
    switch (paymentFlow.amountFlowProps.step) {
      case "sending":
        return "sending"
      case "handed-off":
      case "success":
        return "success"
      case "failed":
        return "error"
      default:
        return "review" // confirm | amount
    }
  }, [activeRequestPay, paymentFlow.amountFlowProps.step])
```

- [ ] **Step 2: Exit + re-arm plumbing**

```ts
  const exitRequestPay = useCallback(() => {
    setActiveRequestPay(null)
    router.setParams({ openRequest: undefined, openRequestId: undefined })
    if (router.canGoBack()) router.back()
  }, [router])
  const exitRequestPayRef = useRef(exitRequestPay)
  useEffect(() => {
    exitRequestPayRef.current = exitRequestPay
  }, [exitRequestPay])

  // Cancel-during-sending lands flowStep back on "amount"; re-arm the confirm
  // (and its lazy prepare) so a second Send works from the same review sheet.
  useEffect(() => {
    if (!activeRequestPay || activeRequestPay.localStep) return
    if (paymentFlow.amountFlowProps.step !== "amount") return
    paymentFlow.startConfirm({
      mode: "send",
      contact: activeRequestPay.contact,
      amount: activeRequestPay.amount,
      fulfillsRequestId: activeRequestPay.requestId,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRequestPay, paymentFlow.amountFlowProps.step])
```

Modify `onSendComplete` (line ~562) to route request-pay completions home instead of opening the
contact chat:

```ts
  const onSendComplete = useCallback(() => {
    if (activeRequestPayRef.current) {
      exitRequestPayRef.current()
      return
    }
    setAmountFlowVisible(false)
    setContactDetailVisible(true)
  }, [setAmountFlowVisible, setContactDetailVisible])
```

- [ ] **Step 3: Rework the `openRequestParam` effect (fixed-amount branch only)**

In the existing effect (lines ~735-784), replace the fixed-amount branch so it opens the sheet
instead of the amount-flow overlay; keep the decode/expiry Alerts and the any-amount branch
exactly as they are:

```ts
    const usd = Number(packet.amountAtomic) / 1_000_000
    if (packet.amountAtomic > 0n && Number.isFinite(usd)) {
      const amountLabel = `$${usd.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`
      paymentFlow.startConfirm({
        mode: "send",
        contact,
        amount: String(usd),
        fulfillsRequestId: packet.requestId,
      })
      setActiveRequestPay({
        requestId: packet.requestId,
        requesterTag: packet.requesterTag,
        contact,
        amount: String(usd),
        amountLabel,
        dateLabel: formatRequestDateLabel(Date.now(), Date.now()),
        note: packet.note || undefined,
        expiryLabel: packet.expiresAt
          ? `${Math.max(1, Math.ceil((packet.expiresAt - Date.now()) / 86_400_000))} days`
          : undefined,
        localStep: null,
        source: "link",
      })
      setContactDetailVisible(false)
      router.setParams({ openRequest: undefined })
      return
    }
    // any-amount branch unchanged: startAmount + setAmountFlowVisible(true)
```

(The existing trailing `setContactDetailVisible(false)` / `setAmountFlowVisible(true)` /
`router.setParams` lines stay for the any-amount fall-through only.)

- [ ] **Step 4: `openRequestId` effect (stored requests)**

Add `openRequestId?: string` to the `useLocalSearchParams` generic and:

```ts
  const openRequestIdParam = searchParams.openRequestId
  const handledOpenRequestIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (!openRequestIdParam) {
      handledOpenRequestIdRef.current = null
      return
    }
    if (handledOpenRequestIdRef.current === openRequestIdParam) return
    handledOpenRequestIdRef.current = openRequestIdParam

    void (async () => {
      const row = await RequestStorage.findById(openRequestIdParam)
      const expired = row?.expiresAt != null && Date.now() > row.expiresAt
      if (!row || row.direction !== "incoming" || row.status !== "pending" || expired) {
        // Row raced to fulfilled/declined elsewhere — drop the param silently.
        router.setParams({ openRequestId: undefined })
        return
      }
      const contact: SelectedContact = {
        id: row.contactTag,
        name: row.contactTag,
        tag: row.contactTag,
        addressKind: "aztec-l2",
      }
      setSelectedContact(contact)
      const amountLabel = `$${row.amount.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`
      paymentFlow.startConfirm({
        mode: "send",
        contact,
        amount: String(row.amount),
        fulfillsRequestId: row.id,
      })
      setActiveRequestPay({
        requestId: row.id,
        requesterTag: row.contactTag,
        contact,
        amount: String(row.amount),
        amountLabel,
        dateLabel: formatRequestDateLabel(row.createdAt, Date.now()),
        note: row.note,
        expiryLabel: row.expiresAt
          ? `${Math.max(1, Math.ceil((row.expiresAt - Date.now()) / 86_400_000))} days`
          : undefined,
        localStep: null,
        source: "stored",
      })
      setContactDetailVisible(false)
      router.setParams({ openRequestId: undefined })
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequestIdParam])
```

- [ ] **Step 5: Sheet handlers + render**

```ts
  const declineRequest = useDeclineRequest()

  const handleRequestPayBack = useCallback(() => {
    if (requestPayStep !== "review" && requestPayStep !== "error") return
    paymentFlow.amountFlowProps.onCancelConfirm()
    exitRequestPay()
  }, [requestPayStep, paymentFlow.amountFlowProps, exitRequestPay])

  const handleRequestPayDecline = useCallback(() => {
    const active = activeRequestPayRef.current
    if (!active) return
    paymentFlow.amountFlowProps.onCancelConfirm()
    if (active.source === "stored") {
      void declineRequest(active.requestId)
    } else {
      // Link packet — no local row; resolve the requester and signal directly.
      void (async () => {
        try {
          const resolved = await tagService.resolveL2(active.requesterTag, rollupAddress ?? "")
          if ("retired" in resolved) return
          await requestBroadcaster.signalDeclined({
            recipientXmtpAddress: resolved.xmtpAddress,
            requestId: active.requestId,
            networkId: rollupAddress ?? "",
          })
        } catch (err) {
          console.warn("[payments] link request-declined signal failed", err)
        }
      })()
    }
    setActiveRequestPay((prev) => (prev ? { ...prev, localStep: "declined" } : prev))
  }, [paymentFlow.amountFlowProps, declineRequest, tagService, rollupAddress, requestBroadcaster])

  const handleRequestPayFinished = useCallback(() => {
    if (activeRequestPayRef.current?.localStep === "declined") {
      exitRequestPay()
      return
    }
    // Success: onDone runs the refresh housekeeping, then onSendComplete's
    // request-pay branch (Step 2) exits the sheet.
    void paymentFlow.amountFlowProps.onDone()
  }, [exitRequestPay, paymentFlow.amountFlowProps])
```

Render right after `<NativeContactAmountFlowView …/>`:

```tsx
      <NativeRequestPayView
        style={[StyleSheet.absoluteFill, { zIndex: 3 }]}
        pointerEvents={activeRequestPay ? "auto" : "none"}
        visible={!!activeRequestPay}
        step={requestPayStep}
        requesterTag={activeRequestPay?.requesterTag ?? ""}
        amountLabel={activeRequestPay?.amountLabel ?? ""}
        dateLabel={activeRequestPay?.dateLabel ?? ""}
        note={activeRequestPay?.note ?? ""}
        expiryLabel={activeRequestPay?.expiryLabel ?? ""}
        errorMessage={paymentFlow.amountFlowProps.errorMessage}
        signing={paymentFlow.amountFlowProps.signing}
        onBack={handleRequestPayBack}
        onSendTap={paymentFlow.amountFlowProps.onConfirmTap}
        onDeclineTap={handleRequestPayDecline}
        onCancelSending={paymentFlow.amountFlowProps.onRequestLocalCancel}
        onRetry={paymentFlow.amountFlowProps.onRetry}
        onFinished={handleRequestPayFinished}
      />
```

- [ ] **Step 6: Tab bar + overlay bookkeeping**

Find the two overlay-visibility conditions near lines 305/317 (the `amountFlowVisible || …`
chains driving `setTabBarHidden` and related gating) and add `|| activeRequestPay !== null` to
each.

- [ ] **Step 7: Refactor `handleDeclineRequest` to the shared hook**

Replace its body's resolve+signal block with `await declineRequest(id)` (keep the
`paymentRequests.decline(event)` local-refresh call OR drop it — `declineRequest` already flips
storage and the Task 1 emitter refreshes the list; prefer the single path:
`await declineRequest(event.nativeEvent.id)` only).

- [ ] **Step 8: Update the stale comment in `PaymentRequestClaimMount.tsx`**

Its header says the request link "reuses the Send flow" — reword to: routes to
`/(tabs)/payments?openRequest=<fragment>`, where fixed-amount requests open the RequestPay review
sheet and any-amount requests open the amount-entry flow.

- [ ] **Step 9: Verify**

Run: `pnpm typecheck && pnpm test`
Expected: clean. Then manual smoke (device/simulator with Metro):
- cold + warm open of a `…/request#<fragment>` link → review sheet (frame 4)
- Send → "Sending..." proving sheet → "Money sent!" → back to origin
- Decline (sheet, Home card, pending row, activity row) → "Request declined!"
- Home card appears when an XMTP request arrives; disappears after decline/pay

---

### Task 9: Build closure — pod install, PreviewApp, DESIGN.md, spec addendum

**Files:**
- Modify: `DESIGN.md` (§3.4)
- Modify: `docs/superpowers/specs/2026-07-07-payment-requests-ux-design.md`
- Generated: `ios/Podfile.lock`, `modules/native-ui/PreviewApp/PreviewApp.xcodeproj/project.pbxproj`

- [ ] **Step 1: Pods + PreviewApp regeneration** (new `.swift` files landed in Tasks 4, 6, 7)

Run:
```bash
cd packages/mobile/wallet-mobile/ios && pod install
cd ../modules/native-ui/PreviewApp && ruby generate.rb
xcodebuild -project PreviewApp.xcodeproj -scheme PreviewApp -sdk iphonesimulator build 2>&1 | tail -5
```
Expected: pod install completes; PreviewApp `BUILD SUCCEEDED` (compiles the new Screens files —
Bridge is excluded by design).

- [ ] **Step 2: Full gate**

```bash
cd packages/mobile/wallet-mobile
pnpm typecheck && pnpm test
xcodebuild -workspace ios/walletmobile.xcworkspace -scheme NativeUI -sdk iphonesimulator build 2>&1 | tail -5
```
Expected: all clean / `BUILD SUCCEEDED`.

- [ ] **Step 3: DESIGN.md §3.4**

Extend the payment-requests paragraph (added by ULT-327) with the UX layer: Home latest-request
card; request rows with action buttons in the Home Pending tab + Activity (generic
`onTransactionAction` bridge event + `actions` DTO field); the `NativeRequestPay` review sheet as
the unified accept surface (`?openRequest` fixed-amount links + new `?openRequestId` stored
requests) driven by `usePaymentFlow`; immediate declines with the per-tab
`NativeRequestResultSheet` (root `RequestResultProvider`, refund-provider pattern);
`RequestStorage` change emitter; share re-mint via `encodeRequestInline`. Note the deliberate
deviation: sent-paylink row Cancel only on expired (reclaimable) links.

- [ ] **Step 4: Spec addendum**

In the spec's §3, annotate decision 3 with the same expiry-gated Cancel deviation and its reason
(escrow reclaim only after expiry).

- [ ] **Step 5: Leave everything uncommitted** — summarize the change set for the user (files +
  verification results). The user commits.

---

## Self-review notes

- Spec coverage: §1→Task 7+8, §2→Task 4+5, §3→Task 2+3+5, §4→Task 5+6+8, §5→Task 1, §6→Tasks
  2/5/8 (guards + alerts), §7→tests in Tasks 1/2 + previews in 4/6/7 + smoke in Task 8.
- Known risks called out inline: `encodeRequestInline` input optionality (Task 2 note),
  `SheetSurface` init shape (Task 7), share glyph exactness (Task 3 Step 5), `useCurrentWalletIdentity`
  shape in activity (Task 5 Step 3).
- Deliberate deviation from frame 2 (expiry-gated paylink Cancel) is recorded in Tasks 5/9.
