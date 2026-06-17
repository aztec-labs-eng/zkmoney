---
title: Onboarding V3 Flow Implementation Plan
---

# Onboarding V3 Flow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this
> plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Per Theo's standing
> preference, NO git commits — leave all changes in the working tree.

**Goal:** Replace the current 4-step onboarding (splash → verify → claimTag → welcome) with the new
6-screen Figma flow: a welcome screen showing a pre-generated random usertag → passkey creation +
automatic tag claim with a progress bottom sheet → a 3-slide auto-advancing tutorial carousel →
home.

**Architecture:** Two new SwiftUI screens hosted via Expo Modules (`NativeOnboardingV3Welcome`,
`NativeOnboardingV3Tutorial`) following the existing 5-file pattern. React (`app/onboarding.tsx`)
owns all orchestration: random tag generation, `createAccount` (WebAuthn passkey), attestation,
tag-claim retry loop, and step/phase state pushed to SwiftUI as props. Existing V1/V2 onboarding
modules are left in place (cleanup is a follow-up); only `app/onboarding.tsx` is rewired.

**Tech Stack:** SwiftUI + Expo Modules (native UI), React Native + Expo Router (orchestration),
Vitest (TS unit tests), existing shared components (`PurpleBlueGradientBackground`,
`PrimaryGradientButton`, `AppTheme`, `.scaledSen` fonts).

---

## Figma → implementation mapping

| Figma node   | What it is                                          | Implementation             |
| ------------ | --------------------------------------------------- | --------------------------- |
| `6987:10917` | Welcome: title, lock hero, tag pill, "Let's go"     | Welcome view, phase `idle`  |
| `6987:11037` | Dimmed + "Claim your account" sheet + passkey sheet | phase `creatingAccount`     |
| `6986:10565` | Dimmed + "You're almost in" sheet (✓ + spinner)     | phase `preparingWallet`     |
| `7006:11992` | Tutorial 1: "The first private spending account"    | Tutorial view, slide 0      |
| `7006:12034` | Tutorial 2: "You own and control your assets"       | slide 1                     |
| `7006:12068` | Tutorial 3: "Get your first funds in"               | slide 2 ("Get started!")    |

The iOS passkey save sheet in `6987:11037` is system UI triggered by `createAccount` — we only
build the dark progress sheet behind it.

Key behavioral specs from Theo:

- The usertag is **generated randomly in-app** (legible, e.g. `two-words`) since the
  reserved-outside-the-app flow doesn't exist yet. Shown on the welcome screen as
  `@<tag>.zk.money`.
- "Let's go" creates the passkey account (same machinery as today: `createAccount` +
  attestation + `recordPasskeyIdentityMapping`), then **claims the generated tag** via the
  existing `useOnboardingTagRegistration` hook (which already records the wallet identity tag
  and the passkey identity mapping).
- Tutorial: each indicator **auto-fills in 5s** then advances. Swiping navigates
  previous/next. Tapping an indicator jumps to that slide. **Any manual navigation
  permanently disables auto-advance.** "Get started" on the last slide → home
  (`router.replace("/(tabs)")`).

## Decisions & open questions (review these)

1. **Swipe direction (confirmed by Theo).** Standard iOS paging semantics: finger drags LEFT →
   next slide, finger drags RIGHT → previous slide (previous slide conceptually sits to the
   left).
2. **"I already have an account — Log in"** is rendered per design and emits an `onLogin`
   event, but no login flow exists yet — React logs a warning and does nothing. Easy to wire
   later.
3. **Tag-claim failure policy (BLOCKING — confirmed by Theo).** If the random tag is taken,
   retry up to 5 fresh random tags (same as today's "maybe later" path). If claiming still
   fails (error or all attempts taken), onboarding does NOT proceed: the progress sheet
   dismisses, an error banner shows, and "Let's go" retries. Since the account already exists
   at that point, the retry skips passkey creation (account kept in a ref) and goes straight
   back to the tag claim. The displayed tag may differ from the finally claimed one in rare
   races; the tag is not displayed again after the welcome screen.
4. **Last slide auto-fill** completes its 5s fill and stays (does NOT auto-exit to home);
   only the "Get started!" button leaves the tutorial.
5. **Old onboarding code** (`NativeOnboardingView` splash/claimTag, `NativeOnboardingV2Verify`,
   `NativeOnboardingV2Welcome`, `StoryOnboardingView`) becomes unused but is NOT deleted in
   this change to keep the diff reviewable. Cleanup is a follow-up.

## File structure

```
wallet-mobile/
  modules/native-ui/
    ios/Assets.xcassets/onboarding-v3-lock.imageset/        (new — 3D padlock hero)
    ios/Screens/OnboardingV3/Welcome/
      OnboardingV3WelcomeViewModel.swift                    (new)
      OnboardingV3WelcomeContentView.swift                  (new)
    ios/Screens/OnboardingV3/Tutorial/
      OnboardingV3TutorialViewModel.swift                   (new)
      OnboardingV3TutorialContentView.swift                 (new)
    ios/Bridge/OnboardingV3/
      NativeOnboardingV3WelcomeModule.swift                 (new)
      NativeOnboardingV3WelcomeExpoView.swift               (new)
      NativeOnboardingV3TutorialModule.swift                (new)
      NativeOnboardingV3TutorialExpoView.swift              (new)
    expo-module.config.json                                 (modify — register 2 modules)
    index.ts                                                (modify — props + exports)
    PreviewApp/                                             (regenerate via ruby generate.rb)
  src/onboarding/claimRandomTag.ts                          (new — pure retry helper)
  test/onboarding/claimRandomTag.test.ts                    (new — Vitest)
  app/onboarding.tsx                                        (rewrite)
```

---

### Task 1: Download the lock hero asset

**Files:**
- Create: `packages/mobile/wallet-mobile/modules/native-ui/ios/Assets.xcassets/onboarding-v3-lock.imageset/{Contents.json,onboarding-v3-lock.png}`

- [ ] **Step 1: Download the padlock render from the Figma MCP asset CDN** (URLs valid ~7 days
  from 2026-06-10; if expired, re-run `get_design_context` on node `6987:10917` to mint a new
  URL for the node named "ChatGPT Image Jun 9, 2026…"):

```bash
cd packages/mobile/wallet-mobile/modules/native-ui/ios/Assets.xcassets
mkdir -p onboarding-v3-lock.imageset
curl -sL -o onboarding-v3-lock.imageset/onboarding-v3-lock.png \
  "https://www.figma.com/api/mcp/asset/accb1707-4c02-4c79-ace2-cf962a868816"
file onboarding-v3-lock.imageset/onboarding-v3-lock.png   # expect: PNG image data
```

- [ ] **Step 2: Write `Contents.json`** (single universal scale, matching how other hero
  imagesets in this catalog are declared):

```json
{
  "images": [
    {
      "filename": "onboarding-v3-lock.png",
      "idiom": "universal"
    }
  ],
  "info": {
    "author": "xcode",
    "version": 1
  }
}
```

---

### Task 2: Welcome screen SwiftUI (ViewModel + ContentView + progress sheet)

**Files:**
- Create: `modules/native-ui/ios/Screens/OnboardingV3/Welcome/OnboardingV3WelcomeViewModel.swift`
- Create: `modules/native-ui/ios/Screens/OnboardingV3/Welcome/OnboardingV3WelcomeContentView.swift`

Per repo convention the ViewModel is colocated with the ContentView (NOT in the ExpoView file)
and must not import `ExpoModulesCore`, so the PreviewApp can compile it.

- [ ] **Step 1: Write `OnboardingV3WelcomeViewModel.swift`**

```swift
import SwiftUI

/// Phase of the account-creation flow, pushed from React as a string prop.
enum OnboardingV3Phase: String {
    /// Base welcome screen, "Let's go" enabled.
    case idle
    /// Passkey creation in flight (iOS system sheet is up) — show the
    /// "Claim your account" progress sheet behind it.
    case creatingAccount
    /// Account created; tag claim / profile prep in flight — show the
    /// "You're almost in" progress sheet.
    case preparingWallet
}

final class OnboardingV3WelcomeViewModel: ObservableObject {
    @Published var usertag: String = ""
    @Published var phase: OnboardingV3Phase = .idle
    @Published var errorMessage: String = ""
}
```

- [ ] **Step 2: Write `OnboardingV3WelcomeContentView.swift`**

Layout (Figma 6987:10917): `PurpleBlueGradientBackground`, centered "zk.money" top nav, then
eyebrow "Private Beta" + 48pt uppercase Sen-Bold gradient title, lock hero (268pt), caption
"Start using private payments", capsule tag pill (`@tag` white-gradient + `.zk.money`
secondary), gradient "Let's go →" button, "I already have an account **Log in**" footer.
When `phase != .idle`: 75%-black dim overlay + dark `#212121` bottom sheet with a 64pt
gradient key-icon circle, title, and two step rows (`rgba(255,255,255,0.05)` fill, radius 12).
Step row states: done (green `#56E79D` text + `checkmark.seal.fill`), active (white text +
spinner), pending (50%-white text, chevron).

```swift
import SwiftUI

struct OnboardingV3WelcomeContentView: View {
    @ObservedObject var viewModel: OnboardingV3WelcomeViewModel
    var onLetsGo: (() -> Void)?
    var onLogin: (() -> Void)?

    private let titleGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    var body: some View {
        ZStack(alignment: .top) {
            PurpleBlueGradientBackground()

            VStack(spacing: 32) {
                Text("zk.money")
                    .font(.scaledSen(24, weight: .regular, relativeTo: .title2))
                    .tracking(-0.6)
                    .foregroundStyle(titleGradient)
                    .padding(.top, 13)

                Spacer(minLength: 0)

                VStack(spacing: 24) {
                    VStack(spacing: 10) {
                        Text("Private Beta")
                            .font(.scaledSen(14, weight: .regular, relativeTo: .footnote))
                            .foregroundColor(AppTheme.secondaryText)

                        Text("YOU'RE ONE OF THE FIRST USERS!")
                            .font(.scaledSen(48, weight: .bold, relativeTo: .largeTitle))
                            .tracking(-1.2)
                            .foregroundStyle(titleGradient)
                            .multilineTextAlignment(.center)
                            .lineSpacing(0)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    VStack(spacing: 12) {
                        Image("onboarding-v3-lock", bundle: NativeUIBundle.bundle)
                            .resizable()
                            .aspectRatio(contentMode: .fit)
                            .frame(width: 268)

                        VStack(spacing: 12) {
                            Text("Start using private payments")
                                .font(.scaledSen(14, weight: .regular, relativeTo: .footnote))
                                .foregroundColor(AppTheme.secondaryText)

                            tagPill
                        }
                    }
                }

                Spacer(minLength: 0)

                VStack(spacing: 24) {
                    PrimaryGradientButton(
                        title: "Let's go",
                        trailingIcon: "arrow.right",
                        isLoading: viewModel.phase != .idle
                    ) { onLetsGo?() }

                    Button(action: { onLogin?() }) {
                        HStack(spacing: 4) {
                            Text("I already have an account")
                                .font(.scaledSen(12, weight: .regular, relativeTo: .caption))
                                .foregroundColor(AppTheme.secondaryText)
                            Text("Log in")
                                .font(.scaledSen(12, weight: .bold, relativeTo: .caption))
                                .foregroundColor(Color(hex: "#FDFDFD"))
                        }
                        .padding(.vertical, 4)
                    }
                }
                .frame(width: 354)
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 32)

            if viewModel.phase != .idle {
                Color.black.opacity(0.75)
                    .ignoresSafeArea()
                    .transition(.opacity)

                VStack {
                    Spacer()
                    OnboardingV3ProgressSheet(phase: viewModel.phase)
                        .padding(.horizontal, 24)
                        .padding(.bottom, 32)
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            if !viewModel.errorMessage.isEmpty && viewModel.phase == .idle {
                VStack {
                    Spacer()
                    Text(viewModel.errorMessage)
                        .font(.scaledSen(14, weight: .regular, relativeTo: .footnote))
                        .foregroundColor(Color(hex: "#FF8080"))
                        .multilineTextAlignment(.center)
                        .padding(12)
                        .frame(maxWidth: .infinity)
                        .background(Color(red: 1, green: 0.25, blue: 0.25).opacity(0.15))
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                        .padding(.horizontal, 24)
                        .padding(.bottom, 140)
                }
            }
        }
        .animation(.easeInOut(duration: 0.25), value: viewModel.phase)
        .colorScheme(.dark)
    }

    private var tagPill: some View {
        HStack(spacing: 0) {
            Text("@\(viewModel.usertag)")
                .font(.scaledSen(18, weight: .medium, relativeTo: .body))
                .tracking(0.3)
                .foregroundStyle(titleGradient)
            Text(".zk.money")
                .font(.scaledSen(18, weight: .medium, relativeTo: .body))
                .tracking(0.3)
                .foregroundColor(AppTheme.secondaryText)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 2)
        .background(Color(hex: "#FDFDFD").opacity(0.03))
        .clipShape(Capsule())
        .shadow(color: Color.black.opacity(0.1), radius: 5.45, x: 0, y: 0)
    }
}

// MARK: - Progress bottom sheet

private struct OnboardingV3ProgressSheet: View {
    let phase: OnboardingV3Phase

    private enum RowState {
        case pending
        case active
        case done
    }

    private var title: String {
        phase == .creatingAccount ? "Claim your account" : "You're almost in"
    }

    private var rows: [(label: String, state: RowState)] {
        switch phase {
        case .creatingAccount:
            return [("Create account", .active), ("Loading your profile", .pending)]
        default:
            return [("Account created", .done), ("Preparing your wallet", .active)]
        }
    }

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
                    Image(systemName: "key.fill")
                        .font(.system(size: 26, weight: .medium))
                        .rotationEffect(.degrees(-45))
                        .foregroundColor(.white)
                }

                Text(title)
                    .font(.scaledSen(24, weight: .bold, relativeTo: .title2))
                    .tracking(0.3)
                    .foregroundColor(.white)
                    .multilineTextAlignment(.center)
            }

            VStack(spacing: 8) {
                ForEach(rows.indices, id: \.self) { i in
                    row(label: rows[i].label, state: rows[i].state)
                }
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(Color(hex: "#212121"))
        .clipShape(RoundedRectangle(cornerRadius: 24))
        .shadow(color: Color.black.opacity(0.25), radius: 50, x: 0, y: 4)
    }

    private func row(label: String, state: RowState) -> some View {
        HStack {
            Text(label)
                .font(.scaledSen(16, weight: .medium, relativeTo: .body))
                .foregroundColor(state == .done ? Color(hex: "#56E79D") : Color.white.opacity(state == .pending ? 0.5 : 1))

            Spacer(minLength: 0)

            switch state {
            case .done:
                Image(systemName: "checkmark.seal.fill")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(Color(hex: "#56E79D"))
            case .active:
                ProgressView()
                    .progressViewStyle(CircularProgressViewStyle(tint: .white))
                    .scaleEffect(0.8)
            case .pending:
                Image(systemName: "chevron.right")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(Color.white.opacity(0.4))
            }
        }
        .padding(12)
        .frame(minHeight: 48)
        .background(Color.white.opacity(0.05))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }
}

// MARK: - Previews

#Preview("Idle") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onLetsGo: { print("lets_go") },
        onLogin: { print("login") }
    )
}

#Preview("Creating account") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.phase = .creatingAccount
    return OnboardingV3WelcomeContentView(viewModel: vm)
}

#Preview("Preparing wallet") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.phase = .preparingWallet
    return OnboardingV3WelcomeContentView(viewModel: vm)
}

#Preview("Error") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.errorMessage = "Account creation failed"
    return OnboardingV3WelcomeContentView(viewModel: vm)
}
```

---

### Task 3: Tutorial carousel SwiftUI (ViewModel + ContentView)

**Files:**
- Create: `modules/native-ui/ios/Screens/OnboardingV3/Tutorial/OnboardingV3TutorialViewModel.swift`
- Create: `modules/native-ui/ios/Screens/OnboardingV3/Tutorial/OnboardingV3TutorialContentView.swift`

Behavior contract:
- 3 slides, copy below, all using the same lock hero and `PurpleBlueGradientBackground`.
- Active indicator pill fills left→right over 5.0s; on completion auto-advance (except on the
  last slide, where the fill completes and stays).
- Drag left (≥40pt) → next; drag right → previous. Tap any pill → jump to that slide. Any of
  these sets `autoAdvanceEnabled = false` permanently; the active pill then renders fully
  filled.
- Slides 0–1: "Next →" button + "Skip" link (Skip fires `onComplete`). Slide 2: single
  "Get started!" button (no arrow, no Skip) firing `onComplete`.

- [ ] **Step 1: Write `OnboardingV3TutorialViewModel.swift`** (nothing is pushed from React
  yet, but the 5-file pattern keeps a VM per screen):

```swift
import SwiftUI

final class OnboardingV3TutorialViewModel: ObservableObject {}
```

- [ ] **Step 2: Write `OnboardingV3TutorialContentView.swift`**

```swift
import SwiftUI

private struct OnboardingV3Slide {
    let title: String
    let body: String
}

struct OnboardingV3TutorialContentView: View {
    @ObservedObject var viewModel: OnboardingV3TutorialViewModel
    var onComplete: (() -> Void)?

    @State private var index: Int = 0
    @State private var progress: Double = 0
    @State private var autoAdvanceEnabled: Bool = true

    private let slideDuration: Double = 5.0
    private let timer = Timer.publish(every: 1.0 / 30.0, on: .main, in: .common).autoconnect()

    private let slides: [OnboardingV3Slide] = [
        OnboardingV3Slide(
            title: "The first private\nspending account",
            body: "Only you can see your balance and transactions. Not the blockchain, not anyone."
        ),
        OnboardingV3Slide(
            title: "You own and\ncontrol your assets",
            body: "Full ownership of your funds. No freezes, no limits, no permission needed."
        ),
        OnboardingV3Slide(
            title: "Get your first\nfunds in",
            body: "The fastest way to get started, ask a friend or receive from a wallet you already have."
        ),
    ]

    private var isLast: Bool { index == slides.count - 1 }

    private let titleGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    var body: some View {
        ZStack(alignment: .top) {
            PurpleBlueGradientBackground()

            VStack(spacing: 32) {
                Text("zk.money")
                    .font(.scaledSen(24, weight: .regular, relativeTo: .title2))
                    .tracking(-0.6)
                    .foregroundStyle(titleGradient)
                    .padding(.top, 13)

                Spacer(minLength: 0)

                VStack(spacing: 24) {
                    VStack(spacing: 12) {
                        Image("onboarding-v3-lock", bundle: NativeUIBundle.bundle)
                            .resizable()
                            .aspectRatio(contentMode: .fit)
                            .frame(width: 268)

                        VStack(spacing: 12) {
                            Text(slides[index].title)
                                .font(.scaledSen(38, weight: .semibold, relativeTo: .largeTitle))
                                .tracking(0.3)
                                .foregroundStyle(titleGradient)
                                .multilineTextAlignment(.center)
                                .lineSpacing(2)
                                .fixedSize(horizontal: false, vertical: true)

                            Text(slides[index].body)
                                .font(.scaledSen(18, weight: .regular, relativeTo: .body))
                                .foregroundColor(AppTheme.secondaryText)
                                .multilineTextAlignment(.center)
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(.horizontal, 24)
                        }
                        .id(index)
                        .transition(.opacity)
                    }

                    indicators
                }

                Spacer(minLength: 0)

                VStack(spacing: 24) {
                    PrimaryGradientButton(
                        title: isLast ? "Get started!" : "Next",
                        trailingIcon: isLast ? nil : "arrow.right"
                    ) {
                        if isLast {
                            onComplete?()
                        } else {
                            manualGo(to: index + 1)
                        }
                    }

                    if !isLast {
                        Button(action: { onComplete?() }) {
                            Text("Skip")
                                .font(.scaledSen(12, weight: .regular, relativeTo: .caption))
                                .foregroundColor(Color(hex: "#FDFDFD"))
                                .padding(.vertical, 4)
                        }
                    }
                }
                .frame(width: 354)
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 32)
        }
        .contentShape(Rectangle())
        .gesture(
            DragGesture(minimumDistance: 30)
                .onEnded { value in
                    if value.translation.width < -40 {
                        manualGo(to: index + 1)
                    } else if value.translation.width > 40 {
                        manualGo(to: index - 1)
                    }
                }
        )
        .onReceive(timer) { _ in tick() }
        .animation(.easeInOut(duration: 0.2), value: index)
        .colorScheme(.dark)
    }

    private var indicators: some View {
        HStack(spacing: 16) {
            ForEach(slides.indices, id: \.self) { i in
                IndicatorPill(fill: fillAmount(for: i))
                    .contentShape(Rectangle())
                    .onTapGesture { manualGo(to: i) }
            }
        }
        .frame(width: 168, height: 8)
    }

    private func fillAmount(for i: Int) -> Double {
        if i < index { return 1 }
        if i > index { return 0 }
        return autoAdvanceEnabled ? progress : 1
    }

    private func tick() {
        guard autoAdvanceEnabled else { return }
        progress += (1.0 / 30.0) / slideDuration
        if progress >= 1 {
            if isLast {
                progress = 1
            } else {
                progress = 0
                index += 1
            }
        }
    }

    private func manualGo(to target: Int) {
        autoAdvanceEnabled = false
        progress = 0
        guard target >= 0, target < slides.count, target != index else { return }
        index = target
    }
}

private struct IndicatorPill: View {
    let fill: Double

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Color(hex: "#FDFDFD").opacity(0.25))
                Capsule()
                    .fill(Color(hex: "#FDFDFD"))
                    .frame(width: geo.size.width * max(0, min(1, fill)))
            }
        }
        .frame(height: 8)
    }
}

// MARK: - Previews

#Preview {
    OnboardingV3TutorialContentView(
        viewModel: OnboardingV3TutorialViewModel(),
        onComplete: { print("complete") }
    )
}
```

Note on `manualGo`: it disables auto-advance even when the target is out of range or equal to
the current index (e.g. swiping back on slide 0), matching "once the user started to navigate
manually, auto-progress is disabled".

---

### Task 4: Expo bridge modules (Module + ExpoView × 2)

**Files:**
- Create: `modules/native-ui/ios/Bridge/OnboardingV3/NativeOnboardingV3WelcomeModule.swift`
- Create: `modules/native-ui/ios/Bridge/OnboardingV3/NativeOnboardingV3WelcomeExpoView.swift`
- Create: `modules/native-ui/ios/Bridge/OnboardingV3/NativeOnboardingV3TutorialModule.swift`
- Create: `modules/native-ui/ios/Bridge/OnboardingV3/NativeOnboardingV3TutorialExpoView.swift`
- Modify: `modules/native-ui/expo-module.config.json`

- [ ] **Step 1: `NativeOnboardingV3WelcomeExpoView.swift`** (verbatim V2 hosting pattern):

```swift
import ExpoModulesCore
import SwiftUI

public final class NativeOnboardingV3WelcomeExpoView: ExpoView {
    let viewModel = OnboardingV3WelcomeViewModel()
    private var hostingController: UIHostingController<OnboardingV3WelcomeContentView>?

    let onLetsGo = EventDispatcher()
    let onLogin = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = OnboardingV3WelcomeContentView(
                viewModel: viewModel,
                onLetsGo: { [weak self] in self?.onLetsGo() },
                onLogin: { [weak self] in self?.onLogin() }
            )
            let hc = UIHostingController(rootView: contentView)
            hc.view.backgroundColor = .clear
            hc.view.isUserInteractionEnabled = true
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

- [ ] **Step 2: `NativeOnboardingV3WelcomeModule.swift`**

```swift
import ExpoModulesCore

public class NativeOnboardingV3WelcomeModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeOnboardingV3Welcome")

        View(NativeOnboardingV3WelcomeExpoView.self) {
            Events("onLetsGo", "onLogin")

            Prop("usertag") { (view: NativeOnboardingV3WelcomeExpoView, value: String) in
                view.viewModel.usertag = value
            }

            Prop("phase") { (view: NativeOnboardingV3WelcomeExpoView, value: String) in
                view.viewModel.phase = OnboardingV3Phase(rawValue: value) ?? .idle
            }

            Prop("errorMessage") { (view: NativeOnboardingV3WelcomeExpoView, value: String) in
                view.viewModel.errorMessage = value
            }
        }
    }
}
```

- [ ] **Step 3: `NativeOnboardingV3TutorialExpoView.swift`** — same hosting pattern, VM
  `OnboardingV3TutorialViewModel`, single `EventDispatcher` `onComplete` wired into
  `OnboardingV3TutorialContentView(viewModel:onComplete:)`.

```swift
import ExpoModulesCore
import SwiftUI

public final class NativeOnboardingV3TutorialExpoView: ExpoView {
    let viewModel = OnboardingV3TutorialViewModel()
    private var hostingController: UIHostingController<OnboardingV3TutorialContentView>?

    let onComplete = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = OnboardingV3TutorialContentView(
                viewModel: viewModel,
                onComplete: { [weak self] in self?.onComplete() }
            )
            let hc = UIHostingController(rootView: contentView)
            hc.view.backgroundColor = .clear
            hc.view.isUserInteractionEnabled = true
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

- [ ] **Step 4: `NativeOnboardingV3TutorialModule.swift`**

```swift
import ExpoModulesCore

public class NativeOnboardingV3TutorialModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeOnboardingV3Tutorial")

        View(NativeOnboardingV3TutorialExpoView.self) {
            Events("onComplete")
        }
    }
}
```

- [ ] **Step 5: Register both modules in `expo-module.config.json`** — add
  `"NativeOnboardingV3WelcomeModule"` and `"NativeOnboardingV3TutorialModule"` to the
  `ios.modules` array (next to the existing `NativeOnboardingV2*Module` entries).

---

### Task 5: TS exports in `modules/native-ui/index.ts`

**Files:**
- Modify: `modules/native-ui/index.ts` (three places: props interfaces near the existing
  `NativeOnboardingV2*` interfaces ~line 571; the `requireNativeViewManager` block ~line 1241;
  the `Fallback` block ~line 1312; the named exports ~line 1350)

- [ ] **Step 1: Props interfaces**

```typescript
// ─── NativeOnboardingV3WelcomeView ──────────────────────────────────────────

export type OnboardingV3Phase = "idle" | "creatingAccount" | "preparingWallet"

export interface NativeOnboardingV3WelcomeViewProps extends ViewProps {
  /** Tag without leading `@`; rendered as `@<usertag>.zk.money`. */
  usertag: string
  phase: OnboardingV3Phase
  errorMessage?: string
  onLetsGo?: () => void
  onLogin?: () => void
}

// ─── NativeOnboardingV3TutorialView ─────────────────────────────────────────

export interface NativeOnboardingV3TutorialViewProps extends ViewProps {
  /** Fired by "Get started!" on the last slide AND by "Skip". */
  onComplete?: () => void
}
```

- [ ] **Step 2: View managers** (inside the try block with the others):

```typescript
      onboardingV3Welcome: requireNativeViewManager<NativeOnboardingV3WelcomeViewProps>(
        "NativeOnboardingV3Welcome",
      ) as React.ComponentType<NativeOnboardingV3WelcomeViewProps>,
      onboardingV3Tutorial: requireNativeViewManager<NativeOnboardingV3TutorialViewProps>(
        "NativeOnboardingV3Tutorial",
      ) as React.ComponentType<NativeOnboardingV3TutorialViewProps>,
```

- [ ] **Step 3: Fallbacks** (in the catch/fallback object):

```typescript
    onboardingV3Welcome: Fallback as React.ComponentType<NativeOnboardingV3WelcomeViewProps>,
    onboardingV3Tutorial: Fallback as React.ComponentType<NativeOnboardingV3TutorialViewProps>,
```

- [ ] **Step 4: Named exports**

```typescript
export const NativeOnboardingV3WelcomeView = views.onboardingV3Welcome
export const NativeOnboardingV3TutorialView = views.onboardingV3Tutorial
```

---

### Task 6: `claimRandomTag` helper (TDD)

**Files:**
- Create: `src/onboarding/claimRandomTag.ts`
- Test: `test/onboarding/claimRandomTag.test.ts`

Pure, injectable retry loop so the orchestration in `onboarding.tsx` stays thin and the logic
is unit-testable (the register function and tag generator are injected; no JSI/native deps).

- [ ] **Step 1: Write the failing tests**

```typescript
import { describe, it, expect, vi } from "vitest"
import { claimRandomTag } from "../../src/onboarding/claimRandomTag"

describe("claimRandomTag", () => {
  it("claims the preferred tag when available", async () => {
    const register = vi.fn(async (tag: string) => ({ status: "registered" as const, tag }))
    const result = await claimRandomTag({
      preferredTag: "honk-goose",
      register,
      generateTag: () => "fresh-one",
    })
    expect(result).toEqual({ status: "registered", tag: "honk-goose" })
    expect(register).toHaveBeenCalledTimes(1)
    expect(register).toHaveBeenCalledWith("honk-goose")
  })

  it("falls back to freshly generated tags when the preferred one is taken", async () => {
    const register = vi
      .fn()
      .mockResolvedValueOnce({ status: "taken" })
      .mockResolvedValueOnce({ status: "taken" })
      .mockResolvedValueOnce({ status: "registered", tag: "third-try" })
    const generateTag = vi
      .fn()
      .mockReturnValueOnce("second-try")
      .mockReturnValueOnce("third-try")
    const result = await claimRandomTag({ preferredTag: "first-try", register, generateTag })
    expect(result).toEqual({ status: "registered", tag: "third-try" })
    expect(register).toHaveBeenNthCalledWith(2, "second-try")
    expect(register).toHaveBeenNthCalledWith(3, "third-try")
  })

  it("gives up after maxAttempts taken tags", async () => {
    const register = vi.fn(async () => ({ status: "taken" as const }))
    const result = await claimRandomTag({
      preferredTag: "a-b",
      register,
      generateTag: () => "c-d",
      maxAttempts: 3,
    })
    expect(result).toEqual({ status: "exhausted" })
    expect(register).toHaveBeenCalledTimes(3)
  })

  it("propagates register errors to the caller", async () => {
    const register = vi.fn(async () => {
      throw new Error("network down")
    })
    await expect(
      claimRandomTag({ preferredTag: "a-b", register, generateTag: () => "c-d" }),
    ).rejects.toThrow("network down")
  })
})
```

- [ ] **Step 2: Run to verify failure**

Run: `cd packages/mobile/wallet-mobile && pnpm vitest run test/onboarding/claimRandomTag.test.ts`
Expected: FAIL — cannot resolve `../../src/onboarding/claimRandomTag`.

- [ ] **Step 3: Implement `src/onboarding/claimRandomTag.ts`**

```typescript
import type { OnboardingTagRegistrationResult } from "../hooks/useOnboardingTagRegistration"

export type ClaimRandomTagResult =
  | { status: "registered"; tag: string }
  | { status: "exhausted" }

interface ClaimRandomTagArgs {
  /** The tag already shown to the user on the welcome screen — tried first. */
  preferredTag: string
  register: (tag: string) => Promise<OnboardingTagRegistrationResult>
  /** Produces a fresh random tag for retries after a "taken" result. */
  generateTag: () => string
  maxAttempts?: number
}

/**
 * Claims `preferredTag` if still available, otherwise retries with freshly
 * generated random tags. Returns `exhausted` only when every attempt came
 * back "taken"; registration errors propagate to the caller.
 */
export async function claimRandomTag({
  preferredTag,
  register,
  generateTag,
  maxAttempts = 5,
}: ClaimRandomTagArgs): Promise<ClaimRandomTagResult> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const tag = attempt === 0 ? preferredTag : generateTag()
    const result = await register(tag)
    if (result.status === "registered") {
      return result
    }
  }
  return { status: "exhausted" }
}
```

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm vitest run test/onboarding/claimRandomTag.test.ts`
Expected: 4 passed.

---

### Task 7: Rewire `app/onboarding.tsx`

**Files:**
- Modify (rewrite): `app/onboarding.tsx`

The account-creation plumbing (createAccount → attestation → `recordPasskeyIdentityMapping` →
tag claim via `useOnboardingTagRegistration`, which itself records the wallet-identity tag and
updates the passkey identity map) is preserved exactly — only the UI flow around it changes.

- [ ] **Step 1: Rewrite the screen**

```tsx
import React, { useCallback, useRef, useState } from "react"
import { View, StyleSheet } from "react-native"
import { useRouter } from "expo-router"
import { useAccountContext } from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import {
  NativeOnboardingV3TutorialView,
  NativeOnboardingV3WelcomeView,
  OnboardingV3Phase,
} from "../modules/native-ui"
import { ENS_GATEWAY_URL } from "../src/config"
import { TagAttestService } from "../src/platform/TagAttestService"
import { recordPasskeyIdentityMapping } from "../src/platform/passkey/passkeyIdentityMapping"
import { generate } from "random-words"
import { useOnboardingTagRegistration } from "../src/hooks/useOnboardingTagRegistration"
import { claimRandomTag } from "../src/onboarding/claimRandomTag"

const STEPS = ["welcome", "tutorial"] as const
type Step = (typeof STEPS)[number]

function generateRandomTag(): string {
  const words = generate({ exactly: 2, minLength: 3, maxLength: 6 }) as string[]
  return words.join("-")
}

export default function OnboardingScreen() {
  const router = useRouter()
  const { createAccount } = useAccountContext()
  const registerAvailableTag = useOnboardingTagRegistration()
  const [step, setStep] = useState<Step>("welcome")
  const [phase, setPhase] = useState<OnboardingV3Phase>("idle")
  const [errorMessage, setErrorMessage] = useState("")
  const [usertag] = useState(generateRandomTag)
  // Survives a failed tag claim so retrying "Let's go" skips passkey creation.
  const accountRef = useRef<Awaited<ReturnType<typeof createAccount>>>(undefined)

  const handleLetsGo = useCallback(async () => {
    if (phase !== "idle") return
    setErrorMessage("")
    try {
      let account = accountRef.current
      if (!account) {
        setPhase("creatingAccount")
        account = await createAccount(false, AUTH_TYPE.WEB_AUTHN, () => {}, "Mobile Account")
        if (!account) {
          setPhase("idle")
          return
        }
        accountRef.current = account

        setPhase("preparingWallet")
        try {
          const taggingPubKey = account
            .getCompleteAddress()
            .publicKeys.masterTaggingPublicKey.toString()
          const tagAttestService = new TagAttestService()
          await tagAttestService.attestForAccount(
            account.getAddress().toString(),
            taggingPubKey,
            ENS_GATEWAY_URL,
          )
        } catch (err) {
          console.warn("[TagAttest] attestation failed:", err)
        }
        await recordPasskeyIdentityMapping({ l2Address: account.getAddress().toString() })
      } else {
        setPhase("preparingWallet")
      }

      // Claim the tag shown on the welcome screen (fresh random tags on "taken").
      // Blocking: onboarding doesn't proceed without a claimed tag.
      const result = await claimRandomTag({
        preferredTag: usertag,
        register: registerAvailableTag,
        generateTag: generateRandomTag,
      })
      if (result.status === "exhausted") {
        throw new Error("Could not find an available tag")
      }

      setStep("tutorial")
    } catch (err) {
      const fallback = accountRef.current ? "Could not claim your tag" : "Account creation failed"
      setErrorMessage(err instanceof Error ? err.message : fallback)
      setPhase("idle")
    }
  }, [phase, createAccount, registerAvailableTag, usertag])

  const handleLogin = useCallback(() => {
    // No login flow exists yet — see plan "Decisions & open questions" #2.
    console.warn("[Onboarding] log in tapped — flow not implemented")
  }, [])

  const handleComplete = useCallback(() => {
    router.replace("/(tabs)")
  }, [router])

  return (
    <View style={{ flex: 1 }}>
      {step === "welcome" && (
        <NativeOnboardingV3WelcomeView
          style={StyleSheet.absoluteFill}
          usertag={usertag}
          phase={phase}
          errorMessage={errorMessage}
          onLetsGo={handleLetsGo}
          onLogin={handleLogin}
        />
      )}

      {step === "tutorial" && (
        <NativeOnboardingV3TutorialView
          style={StyleSheet.absoluteFill}
          onComplete={handleComplete}
        />
      )}
    </View>
  )
}
```

Notes:
- `createAccount`'s status-string callback is now a no-op — the new design shows fixed step
  labels instead of streaming status text.
- The `creatingAccount` phase keeps the progress sheet visible behind the iOS passkey system
  sheet (matching Figma `6987:11037`); `preparingWallet` covers attestation + identity-map +
  tag claim (Figma `6986:10565`).
- The welcome screen's `phase` prop returning to `"idle"` re-enables the button after errors.

- [ ] **Step 2: Typecheck the app**

Run: `cd packages/mobile/wallet-mobile && npx tsc --noEmit -p tsconfig.json 2>&1 | grep -v coinbaseWalletSdkStorage`
Expected: no NEW errors (`coinbaseWalletSdkStorage.ts` TS2322 is pre-existing on this branch).

---

### Task 8: Verification

- [ ] **Step 1: Regenerate the PreviewApp project** (new `.swift` files under vendored folders):

```bash
cd packages/mobile/wallet-mobile/modules/native-ui/PreviewApp
ruby generate.rb
```

- [ ] **Step 2: Swift typecheck / preview render.** If Xcode is running with
  `PreviewApp.xcodeproj` open and the `xcrun mcpbridge` MCP is registered: `BuildProject`, then
  `RenderPreview` on `PreviewApp/NativeUI/Screens/OnboardingV3WelcomeContentView.swift`
  (preview indices 0–3) and `.../OnboardingV3TutorialContentView.swift`, and visually compare
  against the Figma screenshots. Otherwise fall back to a standalone typecheck of the four new
  Screens files together with `ios/Theme/*.swift` and the referenced
  `ios/Components/**/*.swift` via
  `xcrun --sdk iphonesimulator swiftc -typecheck -target arm64-apple-ios15.1-simulator <files>`
  (Bridge files can't be typechecked standalone — they import `ExpoModulesCore` and are
  validated by the app build instead).

- [ ] **Step 3: Full Vitest suite**

Run: `cd packages/mobile/wallet-mobile && pnpm vitest run`
Expected: previous 512 passed | 2 skipped, plus the 4 new `claimRandomTag` tests, 0 failures.

- [ ] **Step 4: On-device smoke test (Theo).** `pnpm ios` (or `npx expo run:ios --device`):
  fresh install → welcome screen shows a random `@tag.zk.money` → "Let's go" → passkey sheet
  over "Claim your account" → "You're almost in" with spinner → tutorial auto-advances every
  5s → swipe/tap-indicator navigation kills auto-advance → "Get started!" lands on home →
  profile shows the claimed tag.

---

## Implementation deltas (post-execution)

All tasks executed 2026-06-10; everything above landed as written except:

- **Stale-closure fix in `useOnboardingTagRegistration`.** In the new flow, account creation and
  tag claim happen inside ONE callback invocation, so the registration hook's closure still saw
  `obsidionAccount === undefined` from the pre-creation render (the old flow dodged this because
  the claim happened on a later render). Fixed by adding an optional `accountOverride` second
  parameter to the hook's returned callback; `onboarding.tsx` passes the freshly created account
  explicitly.
- **`test/onboarding/onboarding.test.tsx` rewritten** (the old version tested the
  splash → verify → claimTag flow): 3 tests covering (1) full pipeline — passkey account +
  attestation + xmtp + stealth keys + gateway register payload for the pre-generated tag, then
  "Get started" → `/(tabs)`; (2) retry with fresh random tags when the displayed tag is taken;
  (3) blocking tag exhaustion — error surfaces, tutorial unreachable, and a later retry claims a
  freed tag WITHOUT a second `createAccount` call.
- Final verification: 517 Vitest tests pass (2 skipped, 0 failed), `tsc --noEmit` shows only the
  pre-existing `coinbaseWalletSdkStorage` error, and the PreviewApp builds clean with the four
  new SwiftUI files (`xcodebuild … PreviewApp` BUILD SUCCEEDED). Xcode wasn't running, so
  previews weren't rendered via MCP — open `PreviewApp.xcodeproj` to eyeball the new screens.
