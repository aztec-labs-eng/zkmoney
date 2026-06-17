---
title: Onboarding V3 — Log-in flow (returning users via synced Keychain passkey map)
---

# Onboarding V3 Log-in Flow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wire the "I already have an account — Log in" link on the Onboarding V3 welcome screen
to a real login flow: pick a usertag saved in the iCloud-synced Keychain passkey-identity map,
authenticate with the passkey bound to that usertag, and load the existing account into the
wallet.

**Architecture:** React stays the orchestrator (same pattern as the signup flow shipped in
`2026-06-10-onboarding-v3-flow.md`). The native welcome screen gains two new phases —
`chooseAccount` (account-picker bottom sheet) and `loggingIn` (progress sheet with login
labels). The account load itself reuses the existing import path
`createAccount(isImport=true)` → `authService.recoverPasskey()` →
`getObsidionAccountWallet(secretKey, authProvider, { register: true })`; the only functional
gap is threading a `credentialId` through so the iOS passkey sheet is constrained to the
credential the user picked (via `allowCredentials`).

**Tech Stack:** SwiftUI via Expo Modules (existing `NativeOnboardingV3Welcome` screen), React
Native orchestration in `app/onboarding.tsx`, `@obsidion/sdk` + `@obsidion/front-core`
interface threading, Vitest (jsdom) for the React tests.

---

## Figma → implementation mapping

File `zs3tOmdrtUhPbpkREm4Mky`. Asset URLs in the Figma MCP responses expire ~7 days from
2026-06-10; re-mint with `get_design_context` on the node ids below if needed.

| Node         | Design                                  | Implementation                        |
| ------------ | --------------------------------------- | ------------------------------------- |
| `6987:10650` | Welcome, tag block invisible            | `savedUsertags` prop → `.opacity(0)`  |
| `6987:10671` | "Choose your account" bottom sheet      | `chooseAccount` phase + picker sheet  |
| `6987:10740` | iOS system passkey sheet over picker    | System UI via `recoverPasskey(credId)` |
| `6999:11183` | "You're almost in": found ✓ + preparing | `loggingIn` phase in progress sheet   |

Note: the welcome underlays of nodes `6987:10671`/`10740`/`11183` show the tag pill and a
"Claim your account" button — stale frame variants. The spec ("the first screen doesn't state
a usertag") wins: pill hidden whenever saved accounts exist, button label stays "Let's go".

## How login works mechanically (verified against current code)

- `PasskeyIdentityMapStore` (`src/platform/passkey/PasskeyIdentityMapStore.ts`) is the
  iCloud-synced Keychain map `credentialId → { usertag, l2Address, updatedAt }`. It survives
  reinstall and is the source of the account list shown in the picker.
- The MSK lives in a **single, deliberately non-synced** Keychain slot
  (`SecureKeysBridge.swift` `masterSecretQueryBase()` — no `kSecAttrSynchronizable`). It also
  survives reinstall, so the supported login scenario is "same device, app
  reinstalled/storage wiped". On a *different* device `loadMasterSecret()` returns nothing and
  `recoverPasskey` throws "Master secret key not found in keychain" — surfaced as the error
  banner. Full cross-device recovery is a separate workstream, out of scope here.
- `useAccount.createAccount(isImport=true)` (`packages/front-core/src/hooks/useAccount.ts:164`)
  already performs the whole login: `recoverPasskey()` (passkey assertion → pubkey recovery →
  MSK from Keychain) → `getObsidionAccountWallet(secretKey, authProvider, { register: true })`
  (derives the address from the MSK, no stored CompleteAddress needed) → `storeAccount(...)` →
  `setObsidionAccount(...)`. The gap: `MobileAlphaAuthService.recoverPasskey()` calls
  `passkeyAPI.recoverWebauthnCredential()` with **no credentialId**, so the iOS sheet offers
  every credential. `PasskeyAPIMobile.recoverWebauthnCredential(credentialId?)` already accepts
  one — the param just needs threading through sdk → front-core → mobile.

## Decisions (review before implementing)

1. **After login → straight to home** (`router.replace("/(tabs)")`). No tutorial for returning
   users; the Figma login flow ends at the loading sheet.
2. **"Let's go" still runs the signup flow** even when saved accounts exist. The random tag is
   still generated at mount, only its display is hidden per the design.
3. **Address-mismatch guard is blocking.** The MSK slot is single + device-local, so a stale
   credential (created under an older, overwritten MSK) derives a *different* address than the
   map entry's `l2Address`. After login we compare the derived address to the entry; on
   mismatch we show "Couldn't log in to this account on this device" and stay on the welcome
   screen. Without the guard the user would silently land in the wrong (old/empty) account.
4. **Login does NOT re-register the tag or re-run App Attest.** The tag is already registered;
   we only refresh local state (`recordCurrentWalletIdentityTag`,
   `recordPasskeyIdentityMapping`) so the app shows the right identity.
5. **Passkey cancellation returns to the picker silently** (no error banner); any other
   failure returns to `idle` with the error banner. Cancellation is detected by matching
   /cancel/i on the error message (react-native-passkey throws `UserCancelled`).
6. **Picker lists entries with a non-empty usertag only**, most-recently-updated first. If the
   map is empty, the Log in link stays a no-op (console.warn), as today.
7. **Icons:** picker header circle uses SF Symbol `person.fill.checkmark` (closest to the
   remix "user-shared" icon); the done-row icon stays `checkmark.seal.fill` for consistency
   with the signup sheet even though this design frame shows a shield-check.

## File structure

| File (abbreviated)                                  | Change                                  |
| --------------------------------------------------- | --------------------------------------- |
| `sdk/.../alpha/auth/AlphaAuthService.ts`            | `recoverPasskey(credentialId?)`         |
| `front-core/src/hooks/useAccount.ts`                | `createAccount(..., credentialId?)`     |
| `src/platform/passkey/MobileAlphaAuthService.ts`    | accept + forward credentialId           |
| `.../OnboardingV3/Welcome/...ViewModel.swift`       | new phases + `savedUsertags`            |
| `.../OnboardingV3/Welcome/...ContentView.swift`     | hidden tag block, picker, login rows    |
| `.../Bridge/OnboardingV3/...WelcomeModule.swift`    | `savedUsertags` prop, new events        |
| `.../Bridge/OnboardingV3/...WelcomeExpoView.swift`  | wire select / dismiss dispatchers       |
| `modules/native-ui/index.ts`                        | extend phase union, props, event types  |
| `wallet-mobile/app/onboarding.tsx`                  | saved accounts + login orchestration    |
| `wallet-mobile/test/onboarding/onboarding.test.tsx` | new "login flow" describe block         |

No new Swift files → no `ruby generate.rb` needed (picker sheet is a private struct in the
existing ContentView, same as `OnboardingV3ProgressSheet`).

---

### Task 1: Thread `credentialId` through sdk → front-core → mobile

**Files:**
- Modify: `packages/sdk/src/obsidion/alpha/auth/AlphaAuthService.ts:45-54`
- Modify: `packages/front-core/src/hooks/useAccount.ts:149-202`
- Modify: `packages/mobile/wallet-mobile/src/platform/passkey/MobileAlphaAuthService.ts:267-296`

- [ ] **Step 1: sdk interface** — change the `recoverPasskey` doc + signature:

```typescript
  /**
   * Recover an existing passkey and retrieve the MSK.
   * Returns an auth provider, the secret key, and credential metadata.
   *
   * When `credentialId` is provided, implementations MUST constrain the
   * platform authenticator to that credential (WebAuthn `allowCredentials`)
   * so the OS sheet doesn't offer unrelated passkeys.
   */
  recoverPasskey(credentialId?: string): Promise<{
    authProvider: AlphaAuthProvider
    secretKey: Fr
    credentialId: string
    pubkey: string
  }>
```

Adding an optional param keeps every existing implementation assignable
(`TestAlphaAuthService`, web) — no other sdk/front-core implementation changes required.

- [ ] **Step 2: build sdk** — `cd packages/sdk && pnpm build` (chains core → contracts →
      l1-bridge → sdk). Expected: success.

- [ ] **Step 3: front-core `createAccount`** — add a trailing optional param and forward it:

```typescript
  const createAccount = async (
    isImport: boolean,
    _authType: AUTH_TYPE,
    updateStatus: (status: string) => void,
    accountName?: string,
    credentialId?: string,
  ): Promise<ObsidionAccount> => {
```

and in the import branch:

```typescript
      const { authProvider, secretKey, credentialId: recoveredCredentialId, pubkey } =
        await authService.recoverPasskey(credentialId)
```

(rename the destructured binding; `storeAccount` below uses `recoveredCredentialId`).

- [ ] **Step 4: build front-core** — `cd packages/front-core && pnpm build`. Expected: success.

- [ ] **Step 5: mobile auth service** — `MobileAlphaAuthService.recoverPasskey`:

```typescript
  async recoverPasskey(credentialId?: string): Promise<{
    authProvider: AlphaAuthProvider
    secretKey: Fr
    credentialId: string
    pubkey: string
  }> {
    const credential = await this.passkeyAPI.recoverWebauthnCredential(credentialId)
```

(rest of the body unchanged — it already uses `credential.id`).

### Task 2: Swift — phases, saved usertags, picker sheet, login progress rows

**Files:**
- Modify: `modules/native-ui/ios/Screens/OnboardingV3/Welcome/OnboardingV3WelcomeViewModel.swift`
- Modify: `modules/native-ui/ios/Screens/OnboardingV3/Welcome/OnboardingV3WelcomeContentView.swift`

- [ ] **Step 1: ViewModel** — extend the phase enum and add the account list:

```swift
enum OnboardingV3Phase: String {
    case idle
    case chooseAccount
    case creatingAccount
    case preparingWallet
    case loggingIn
}

final class OnboardingV3WelcomeViewModel: ObservableObject {
    @Published var usertag: String = ""
    @Published var savedUsertags: [String] = []
    @Published var phase: OnboardingV3Phase = .idle
    @Published var errorMessage: String = ""
}
```

- [ ] **Step 2: ContentView — hide the tag block when saved accounts exist.** Wrap the
      existing caption + pill `VStack` (lines 51–57) with
      `.opacity(viewModel.savedUsertags.isEmpty ? 1 : 0)` so layout is preserved (matches the
      design's opacity-0 node). Keep `PrimaryGradientButton` `isLoading` as
      `viewModel.phase == .creatingAccount || viewModel.phase == .preparingWallet ||
      viewModel.phase == .loggingIn` (the picker phase must NOT spin the button).

- [ ] **Step 3: ContentView — overlay routing.** Replace the single `phase != .idle` overlay
      block with:

```swift
            if viewModel.phase != .idle {
                Color.black.opacity(0.75)
                    .ignoresSafeArea()
                    .transition(.opacity)
                    .onTapGesture {
                        if viewModel.phase == .chooseAccount { onDismissAccountPicker?() }
                    }

                VStack {
                    Spacer()
                    if viewModel.phase == .chooseAccount {
                        OnboardingV3AccountPickerSheet(
                            usertags: viewModel.savedUsertags,
                            onSelect: { onSelectAccount?($0) }
                        )
                        .padding(.horizontal, 24)
                        .padding(.bottom, 32)
                    } else {
                        OnboardingV3ProgressSheet(phase: viewModel.phase)
                            .padding(.horizontal, 24)
                            .padding(.bottom, 32)
                    }
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
```

with two new closures on the view: `var onSelectAccount: ((String) -> Void)?` and
`var onDismissAccountPicker: (() -> Void)?`.

- [ ] **Step 4: picker sheet** — private struct, same chrome as the progress sheet
      (drag-handle capsule, 64pt `AppTheme.purpleCyanGradient` circle, `#212121` card):

```swift
private struct OnboardingV3AccountPickerSheet: View {
    let usertags: [String]
    let onSelect: (String) -> Void

    private let tagGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    var body: some View {
        VStack(spacing: 24) {
            Capsule()
                .fill(Color.white.opacity(0.3))
                .frame(width: 64, height: 4)

            VStack(spacing: 12) {
                ZStack {
                    Circle()
                        .fill(AppTheme.purpleCyanGradient)
                        .frame(width: 64, height: 64)
                    Image(systemName: "person.fill.checkmark")
                        .font(.system(size: 24, weight: .medium))
                        .foregroundColor(.white)
                }

                Text("Choose your account")
                    .font(.scaledSen(24, weight: .bold, relativeTo: .title2))
                    .tracking(0.3)
                    .foregroundColor(.white)
                    .multilineTextAlignment(.center)
            }

            VStack(spacing: 8) {
                ForEach(usertags, id: \.self) { tag in
                    Button(action: { onSelect(tag) }) {
                        HStack {
                            HStack(spacing: 0) {
                                Text("@\(tag)")
                                    .font(.scaledSen(18, weight: .medium, relativeTo: .body))
                                    .tracking(0.3)
                                    .foregroundStyle(tagGradient)
                                Text(".zk.money")
                                    .font(.scaledSen(18, weight: .medium, relativeTo: .body))
                                    .tracking(0.3)
                                    .foregroundColor(AppTheme.secondaryText)
                            }

                            Spacer(minLength: 0)

                            Image(systemName: "chevron.right")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundColor(Color.white.opacity(0.4))
                        }
                        .padding(12)
                        .frame(minHeight: 48)
                        .background(Color.white.opacity(0.05))
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(Color(hex: "#212121"))
        .clipShape(RoundedRectangle(cornerRadius: 24))
        .shadow(color: Color.black.opacity(0.25), radius: 50, x: 0, y: 4)
    }
}
```

- [ ] **Step 5: login progress rows** — in `OnboardingV3ProgressSheet`, handle `.loggingIn`:

```swift
    private var title: String {
        phase == .creatingAccount ? "Claim your account" : "You're almost in"
    }

    private var rows: [(label: String, state: RowState)] {
        switch phase {
        case .creatingAccount:
            return [("Create account", .active), ("Loading your profile", .pending)]
        case .loggingIn:
            return [("Account found", .done), ("Preparing your wallet", .active)]
        default:
            return [("Account created", .done), ("Preparing your wallet", .active)]
        }
    }
```

- [ ] **Step 6: previews** — add three `#Preview` blocks: "Saved accounts" (idle,
      `savedUsertags = ["honktheg00se", "cyphergirl", "test1"]` — tag pill hidden),
      "Choose account" (`phase = .chooseAccount` with the same list), and
      "Logging in" (`phase = .loggingIn`).

- [ ] **Step 7: compile check** — from
      `packages/mobile/wallet-mobile/modules/native-ui/PreviewApp`:
      `xcodebuild -project PreviewApp.xcodeproj -scheme PreviewApp -destination
      'generic/platform=iOS Simulator' build`. Expected: BUILD SUCCEEDED.

### Task 3: Bridge + TS exports

**Files:**
- Modify: `modules/native-ui/ios/Bridge/OnboardingV3/NativeOnboardingV3WelcomeModule.swift`
- Modify: `modules/native-ui/ios/Bridge/OnboardingV3/NativeOnboardingV3WelcomeExpoView.swift`
- Modify: `modules/native-ui/index.ts`

- [ ] **Step 1: Module** — add the prop and events:

```swift
            Prop("savedUsertags") { (view: NativeOnboardingV3WelcomeExpoView, value: [String]) in
                view.viewModel.savedUsertags = value
            }

            Events("onLetsGo", "onLogin", "onSelectAccount", "onDismissAccountPicker")
```

- [ ] **Step 2: ExpoView** — add the dispatchers and pass closures into the ContentView
      (same pattern as `onLetsGo`):

```swift
    private let onSelectAccount = EventDispatcher()
    private let onDismissAccountPicker = EventDispatcher()
    // in the hosting setup:
    OnboardingV3WelcomeContentView(
        viewModel: viewModel,
        onLetsGo: { [weak self] in self?.onLetsGo() },
        onLogin: { [weak self] in self?.onLogin() },
        onSelectAccount: { [weak self] tag in self?.onSelectAccount(["usertag": tag]) },
        onDismissAccountPicker: { [weak self] in self?.onDismissAccountPicker() }
    )
```

- [ ] **Step 3: index.ts** — extend the types:

```typescript
export type OnboardingV3Phase =
  | "idle"
  | "chooseAccount"
  | "creatingAccount"
  | "preparingWallet"
  | "loggingIn"

export interface NativeOnboardingV3WelcomeViewProps extends ViewProps {
  usertag: string
  savedUsertags?: string[]
  phase: OnboardingV3Phase
  errorMessage?: string
  onLetsGo?: () => void
  onLogin?: () => void
  onSelectAccount?: (event: { nativeEvent: { usertag: string } }) => void
  onDismissAccountPicker?: () => void
}
```

(Fallback component signature needs no change — it spreads props.)

- [ ] **Step 4: re-run the PreviewApp build** (Bridge/ isn't in PreviewApp, so also sanity
      check the module compiles when the full app next builds; SourceKit single-file
      diagnostics on Bridge files are known false positives).

### Task 4: Tests first — login orchestration (TDD)

**Files:**
- Modify: `wallet-mobile/test/onboarding/onboarding.test.tsx`

- [ ] **Step 1: extend the native-ui mock** so the welcome view renders the picker affordances:

```tsx
  NativeOnboardingV3WelcomeView: (props: Record<string, any>) => (
    <div data-testid="onboarding-welcome">
      <span data-testid="welcome-usertag">{props.usertag}</span>
      <span data-testid="welcome-phase">{props.phase}</span>
      {props.errorMessage ? <span data-testid="welcome-error">{props.errorMessage}</span> : null}
      <button data-testid="lets-go" onClick={props.onLetsGo}>lets go</button>
      <button data-testid="login" onClick={props.onLogin}>log in</button>
      {(props.savedUsertags ?? []).map((tag: string) => (
        <button
          key={tag}
          data-testid={`account-${tag}`}
          onClick={() => props.onSelectAccount?.({ nativeEvent: { usertag: tag } })}
        >
          {tag}
        </button>
      ))}
    </div>
  ),
```

- [ ] **Step 2: mock the identity-map store** (module
      `../../src/platform/passkey/PasskeyIdentityMapStore`) with a hoisted, seedable entries
      object:

```typescript
  // in vi.hoisted():
  const identityEntries: Record<
    string,
    { usertag: string; l2Address: string; updatedAt: number }
  > = {}

  // module mock:
  vi.mock("../../src/platform/passkey/PasskeyIdentityMapStore", () => ({
    PasskeyIdentityMapStore: {
      get: () => ({
        entries: async () => ({ ...mocks.identityEntries }),
        upsert: vi.fn(async () => undefined),
        lookup: async (id: string) => mocks.identityEntries[id] ?? null,
      }),
    },
  }))
```

      The existing `recordPasskeyIdentityMapping` mock path
      (`../../src/platform/passkey/passkeyIdentityMapping`) must also be added if onboarding
      imports it directly for login (it already does for signup — keep one shared mock).

- [ ] **Step 3: write the failing tests** (new `describe("OnboardingScreen login flow")`):

      1. **Happy path** — seed two entries (`cred-1` → `honk-goose`/`l2Address` with newer
         `updatedAt`, `cred-2` → `old-tag`/other address). Render, click `login`, assert
         `welcome-phase` becomes `chooseAccount` and both `account-*` buttons render in
         most-recent-first order. Click `account-honk-goose`; assert `createAccount` called
         with `(true, "WEB_AUTHN", expect.any(Function), "Mobile Account", "cred-1")`,
         `recordCurrentWalletIdentityTag` called with `{ l2Address, tag: "honk-goose" }`,
         `routerReplace` called with `"/(tabs)"`, **no** `/register-tag` fetch, and the
         tutorial never rendered.
      2. **Address mismatch is blocking** — seed `cred-1` with an `l2Address` different from
         what the mocked account derives. Click through; assert error banner shown,
         `routerReplace` NOT called, `recordCurrentWalletIdentityTag` NOT called.
      3. **Cancel returns to picker silently** — `createAccount` rejects with
         `new Error("UserCancelled")`; assert phase back to `chooseAccount` and no
         `welcome-error`.
      4. **No saved accounts** — no entries seeded; click `login`; assert phase stays `idle`
         (no picker), `createAccount` not called.
      5. **Tag pill data still flows on signup** — seed entries AND run the existing signup
         path to confirm `savedUsertags` presence doesn't break tag claiming (lets-go still
         registers the generated tag).

- [ ] **Step 4: run** `npx vitest run test/onboarding/onboarding.test.tsx` from
      `packages/mobile/wallet-mobile`. Expected: new tests FAIL (login not implemented),
      existing 3 signup tests still PASS.

### Task 5: React orchestration in `app/onboarding.tsx`

**Files:**
- Modify: `wallet-mobile/app/onboarding.tsx`

- [ ] **Step 1: load saved accounts on mount**

```typescript
interface SavedAccount {
  credentialId: string
  usertag: string
  l2Address: string
}

const [savedAccounts, setSavedAccounts] = useState<SavedAccount[]>([])

useEffect(() => {
  let cancelled = false
  PasskeyIdentityMapStore.get()
    .entries()
    .then((entries) => {
      if (cancelled) return
      const accounts = Object.entries(entries)
        .filter(([, entry]) => entry.usertag)
        .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
        .map(([credentialId, entry]) => ({
          credentialId,
          usertag: entry.usertag,
          l2Address: entry.l2Address,
        }))
      setSavedAccounts(accounts)
    })
    .catch(() => {})
  return () => {
    cancelled = true
  }
}, [])
```

- [ ] **Step 2: `handleLogin`** — replace the console.warn body:

```typescript
const handleLogin = useCallback(() => {
  if (phase !== "idle" || savedAccounts.length === 0) {
    if (savedAccounts.length === 0) {
      console.warn("[Onboarding] log in tapped but no saved accounts in keychain")
    }
    return
  }
  setErrorMessage("")
  setPhase("chooseAccount")
}, [phase, savedAccounts])
```

- [ ] **Step 3: `handleSelectAccount` + `handleDismissAccountPicker`**

```typescript
const handleSelectAccount = useCallback(
  async (event: { nativeEvent: { usertag: string } }) => {
    const selected = savedAccounts.find((a) => a.usertag === event.nativeEvent.usertag)
    if (!selected || phase !== "chooseAccount") return
    setErrorMessage("")
    setPhase("loggingIn")
    try {
      const account = await createAccount(
        true,
        AUTH_TYPE.WEB_AUTHN,
        () => {},
        "Mobile Account",
        selected.credentialId,
      )
      if (!account) throw new Error("Could not log in to this account")

      // The MSK Keychain slot is single + device-local: a credential created
      // under an older, overwritten MSK derives a different address. Block
      // rather than landing the user in the wrong account.
      const derivedAddress = account.getAddress().toString().toLowerCase()
      if (selected.l2Address && derivedAddress !== selected.l2Address) {
        throw new Error("Couldn't log in to this account on this device")
      }

      await recordCurrentWalletIdentityTag({
        l2Address: account.getAddress().toString(),
        tag: selected.usertag,
      })
      await recordPasskeyIdentityMapping({
        l2Address: account.getAddress().toString(),
        usertag: selected.usertag,
      })
      router.replace("/(tabs)")
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not log in"
      if (/cancel/i.test(message)) {
        setPhase("chooseAccount")
        return
      }
      setErrorMessage(message)
      setPhase("idle")
    }
  },
  [savedAccounts, phase, createAccount, router],
)

const handleDismissAccountPicker = useCallback(() => {
  if (phase === "chooseAccount") setPhase("idle")
}, [phase])
```

- [ ] **Step 4: render** — pass the new props:

```tsx
<NativeOnboardingV3WelcomeView
  style={StyleSheet.absoluteFill}
  usertag={usertag}
  savedUsertags={savedAccounts.map((a) => a.usertag)}
  phase={phase}
  errorMessage={errorMessage}
  onLetsGo={handleLetsGo}
  onLogin={handleLogin}
  onSelectAccount={handleSelectAccount}
  onDismissAccountPicker={handleDismissAccountPicker}
/>
```

- [ ] **Step 5: run the tests** — `npx vitest run test/onboarding/` from
      `packages/mobile/wallet-mobile`. Expected: ALL pass (login + signup + claimRandomTag).

### Task 6: Full verification

- [ ] `cd packages/sdk && pnpm build` and `cd packages/front-core && pnpm build` — clean.
- [ ] `cd packages/mobile/wallet-mobile && npx vitest run` — full suite green (was 517 pass /
      2 skipped; expect +5).
- [ ] `cd packages/mobile/wallet-mobile && npx tsc --noEmit` — only the pre-existing
      `coinbaseWalletSdkStorage.ts` TS2322.
- [ ] PreviewApp `xcodebuild ... build` — BUILD SUCCEEDED.
- [ ] `npx prettier --check` on all touched TS files.
- [ ] Do NOT commit — Theo commits himself.

## Implementation deltas (post-implementation, 2026-06-10)

- Implemented as planned; no architectural deviations. The ContentView gained a computed
  `isBusy` helper so the "Let's go" spinner covers `creatingAccount` / `preparingWallet` /
  `loggingIn` but not `chooseAccount` (the plan listed the condition inline).
- `onboarding.tsx` also imports `recordCurrentWalletIdentityTag` directly (signup gets it via
  the registration hook; login calls it itself).
- Tests: the test file mocks `passkeyIdentityMapping` at module level now (it was previously
  unmocked — safe because the real impl never throws, but the login tests assert on it). A
  shared `resetSharedMocks()` was extracted for the two describe blocks.
- Verification: wallet-mobile Vitest 522 passed / 2 skipped (+5); front-core suite green;
  sdk + front-core `pnpm build` green; `tsc --noEmit` only the pre-existing
  `coinbaseWalletSdkStorage.ts` TS2322; PreviewApp `xcodebuild` BUILD SUCCEEDED; prettier
  clean on touched lines (the three pre-existing non-prettier unions in `index.ts` were left
  exactly as they were).

## Implementation deltas (2026-06-11): PRF-derived MSK

Login initially failed on-device: the MSK was a `Fr.random()` stored only in the device-local
Keychain slot, so `recoverPasskey` had nothing to regenerate it from after a reset/reinstall.
Per the intended design, the MSK is now derived from the passkey's **WebAuthn PRF** output
under a fixed salt (`MSK_PRF_SALT` in `src/platform/passkey/mskPrf.ts` — frozen forever; a
different salt silently derives a different wallet):

- `PasskeyAPIMobile` evaluates the PRF at registration (`createNewWebauthnCredential`) and at
  assertion (`sign`/`guessPublicKeys`/`recoverWebauthnCredential`, opt-in flag) and returns
  the decoded `prfOutput`. iOS < 18 ignores the extension (the lib gates on `#available`).
- **PRF is the ONLY MSK origin** (strict invariant, second pass on 2026-06-11): the
  `createPasskey` interface no longer takes a secret at all — it returns the one it derived.
  `useAccount` no longer mints `Fr.random()`. Mobile `createPasskey` THROWS when the
  credential returns no PRF output (iOS < 18 / non-PRF authenticators cannot create
  accounts), and `recoverPasskey` THROWS rather than falling back to the Keychain slot — a
  credential that can't regenerate the MSK must not log in. The Keychain slot is purely a
  local cache of the PRF-derived value. The only remaining random MSK lives inside
  `TestAlphaAuthService` (simulator/E2E K256 mode — no credential exists to derive from).
- `MobileAlphaAuthService.createPasskey` (fresh accounts): MSK = `PRF(credential, salt)`
  reduced into the field. The Keychain write moved AFTER credential creation (an orphan
  passkey is recoverable by logging in, so the old store-first + rollback dance is gone).
  **Signing-key rotation (`recoverSigningKey`) keeps the existing MSK and ignores the new
  credential's PRF** — the account address must not change. Rotation is keyed off a warm MSK
  cache; `recoverSigningKey` guarantees that via its `getSecretKey()` precondition.
- `MobileAlphaAuthService.recoverPasskey` (login): regenerates the MSK from the PRF output and
  reseeds the Keychain slot + in-process cache. This is the actual login fix.
- **Aligned with the `prf-compat` harness** (`~/Documents/Obsidion/lib/prf-compat`):
  (1) the salt fed to the authenticator is the CANONICAL 32-byte input
  `SHA-256(utf8(MSK_PRF_SALT_LABEL))` (prf-compat `canonicalPrfInput`) — WebAuthn-L3 PRF
  inputs SHOULD be 32 bytes and platforms normalize odd sizes inconsistently; (2) we pass the
  canonical bytes raw as `eval.first` (NOT pre-contextualized) — per prf-compat's finding,
  Apple contextualizes internally for iCloud Keychain, so the native output matches what a
  future web surface gets for the same `prf.eval.first`; (3) `createNewWebauthnCredential`
  chains a PRF assertion when create returns no PRF output (prf-compat: create-time PRF is
  authenticator-dependent); (4) PRF results are decoded as standard-base64 strings (Swift
  `Data` JSON encoding — the library's TS types are wrong at runtime).
- Tests: `test/platform/mskPrf.test.ts` (salt pinned to SHA-256 of the label + output
  decoding + derivation), `test/MobileAlphaAuthService.prf.test.ts` (fresh/rotation/login ×
  PRF/no-PRF-throws), cache tests updated for the new ordering + signature, and
  `TestAlphaAuthService` tests for the internally minted MSK. Mobile 537 passed / 2 skipped;
  front-core 671 passed.

## Known limitations / follow-ups (documented, not in scope)

- Accounts created BEFORE the PRF change (random MSK) cannot be logged into via the picker:
  the PRF-derived MSK yields a different address and the mismatch guard blocks. Pre-release
  accounts only; recreate them.
- Cross-device login now rides the passkey's iCloud sync, but `prf-compat` found PRF outputs
  can diverge across devices on some macOS/iOS minors (Apple bug — see
  `docs/account/README.md` "Cross-device MSK sync via passkey PRF"). On a diverging device the
  derived address mismatches and login is blocked rather than landing in a wrong wallet.
- `docs/account/README.md` still describes the MSK as random + device-local and PRF as
  "unproven/future" — needs updating to reflect this implementation.
- App Attest is not re-run on login; if a future tag *update* requires a fresh attest key on
  the reinstalled app, that flow must handle re-attestation itself.

## Implementation deltas — UX feedback round (2026-06-11)

Three issues reported after on-device testing:

- **Single "Let's go" button.** The "I already have an account / Log in" link is gone.
  "Let's go" now branches in React (`handleLetsGo`): saved usertags in the identity map →
  open the "Choose your account" picker; none → passkey-creation flow. This also fixes the
  bug where "Let's go" triggered passkey creation in the login variant of the screen.
  Removed `onLogin` end-to-end (ContentView, ExpoView, Module `Events`, `index.ts` props).
  With saved accounts present, fresh-account creation is unreachable from this screen by
  design.
- **Single passkey prompt on login.** `recoverWebauthnCredential` needed TWO assertions
  (= two Face ID sheets): P-256 signature recovery yields two candidate pubkeys per
  assertion and the intersection of two assertions pinned the real one. Now the identity map
  stores the credential's pubkey (`PasskeyIdentityEntry.pubkey`, lowercase hex x||y, written
  by `recordPasskeyIdentityMapping` from AccountStorage at creation/tag-claim/login), and
  `MobileAlphaAuthService.recoverPasskey` passes it as `expectedPublicKey` —
  `recoverWebauthnCredential` then resolves from ONE assertion by picking the matching
  candidate. Falls back to the old two-assertion intersection when the entry predates the
  field or the stored key matches neither candidate. Cross-device: the pubkey rides the
  iCloud-synced Keychain document, so first login on a second device is also single-prompt.
- Tests: `test/platform/passkeyRecovery.test.ts` (new — assertion-count semantics),
  pubkey normalization/merge in `PasskeyIdentityMapStore.test.ts`, pubkey threading +
  map-failure tolerance in `MobileAlphaAuthService.prf.test.ts`, onboarding login tests
  rewritten around the merged button (picker via "Let's go", dismiss re-arms, never creates
  while saved accounts exist). Mobile suite: 543 passed / 2 skipped.
