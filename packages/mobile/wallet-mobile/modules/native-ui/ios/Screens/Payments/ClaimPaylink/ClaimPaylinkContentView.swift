import SwiftUI

// MARK: - Claim Paylink Content View

struct ClaimPaylinkContentView: View {
    @ObservedObject var viewModel: ClaimPaylinkViewModel
    var onBack: (() -> Void)?
    var onUrlPasted: ((String) -> Void)?
    var onClaimDirect: (() -> Void)?
    var onClaimCached: (() -> Void)?
    var onClaimWithApple: (() -> Void)?
    var onClaimWithGoogle: (() -> Void)?
    var onCancelClaim: (() -> Void)?
    var onDone: (() -> Void)?
    var onRetry: (() -> Void)?

    @State private var urlText: String = ""
    @FocusState private var isUrlFocused: Bool
    /// Email/ZK links can't be claimed with a single tap (OAuth + proving is
    /// required), so the confirm sheet's "Accept" reveals an Apple/Google
    /// choice for those flavors instead of claiming immediately.
    @State private var showingProviders: Bool = false

    var body: some View {
        // Pattern matching `NewPaymentContentView` / `ContactsView` —
        // gate on `viewModel.visible` with no `ModalContainerView`
        // wrapper so the screen uses the same `AuroraBackground` as the
        // rest of the app instead of the modal's dark + radial-purple
        // stack.
        if !viewModel.visible { return AnyView(EmptyView()) }
        return AnyView(body_)
    }

    private var body_: some View {
        Group {
            switch viewModel.step {
            case "confirm", "error":
                // The parsed confirmation (Close/Accept) and an inline claim
                // error both live in the floating bottom sheet over a dimmed
                // scrim (Home shows through), matching Figma 8155-6506.
                confirmOverlay
            case "claiming", "cleaning-up":
                // Claim in flight: a dedicated loading view mirroring the link-
                // creation proving sheet — the looping zk-proof animation + a
                // gradient Cancel button (spinner + countdown that pauses on the
                // passkey modal). Reuses the send flow's `PaylinkProvingSheet`.
                PaylinkProvingSheet(
                    title: "Claiming...",
                    paused: viewModel.signing,
                    cancelAccessibilityId: "paylink-cancel-during-claiming",
                    onCancel: { onCancelClaim?() }
                )
                .transition(.opacity)
            case "success":
                // One-shot "Money received" checkmark (Figma 8233-8023), reusing
                // the send flow's success sheet; auto-closes the modal when done.
                PaylinkLinkReadySheet(title: "Money received", onFinished: { onDone?() })
                    .transition(.opacity)
            default:
                // `input` — the manual URL-paste screen (full-screen Aurora).
                auroraSteps
            }
        }
        .animation(.easeInOut(duration: 0.25), value: viewModel.step)
        // Clear focus on any step transition. @FocusState lives on the parent
        // view, so a focus value set during the input step persists when the
        // TextField unmounts (confirm / claiming / success / …) and re-applies
        // the moment it re-mounts; this guard keeps the URL keyboard from
        // briefly re-appearing. Also reset the provider reveal whenever we
        // leave the confirm step so a fresh confirm always starts collapsed.
        .onChange(of: viewModel.step) { newStep in
            isUrlFocused = false
            if newStep != "confirm" { showingProviders = false }
        }
    }

    /// The manual URL-paste entry (`input` step) over the full-screen Aurora.
    /// All post-parse steps (`confirm` / `claiming` / `success` / `error`) now
    /// render as the floating bottom sheet in `body_`, so this is input-only.
    private var auroraSteps: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 20) {
                    inputStep
                }
                .padding(.horizontal, 24)
                .padding(.top, 100)
                .padding(.bottom, 48)
            }
            .scrollDismissesKeyboardCompat(.immediately)

            ScreenNavBar(
                title: "Claim Payment Link",
                onLeading: {
                    isUrlFocused = false
                    onBack?()
                }
            )
            .padding(.horizontal, 16)
            .background(alignment: .top) {
                AuroraTopBarBackdrop(maskFadeStart: 0.5)
                    .ignoresSafeArea(edges: .top)
                    .allowsHitTesting(false)
            }
        }
    }

    // MARK: - Input Step

    private var inputStep: some View {
        VStack(alignment: .leading, spacing: 20) {
            // URL input field
            VStack(alignment: .leading, spacing: 8) {
                Text("Payment link")
                    .font(.appCaptionMedium)
                    .foregroundColor(AppTheme.secondaryText)

                HStack(spacing: 8) {
                    Image(systemName: "link")
                        .font(.appBody)
                        .foregroundColor(AppTheme.secondaryText)

                    // Overlay-style placeholder (same trick as the search bar
                    // on `NewPaymentContentView`) so the placeholder renders
                    // legibly in our dark color scheme — the system
                    // `TextField` placeholder is otherwise nearly invisible.
                    ZStack(alignment: .leading) {
                        if urlText.isEmpty {
                            Text("Paste payment link here")
                                .font(.appBodyMedium)
                                .foregroundColor(AppTheme.secondaryText)
                        }
                        TextField("", text: $urlText)
                            .font(.appBodyMedium)
                            .foregroundColor(.white)
                            .focused($isUrlFocused)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                            .onChange(of: urlText) { newValue in
                                var trimmed = newValue.trimmingCharacters(in: .whitespacesAndNewlines)
                                // Fix iOS auto-prepending https:// to pasted URLs
                                while trimmed.hasPrefix("https://https://") {
                                    trimmed = String(trimmed.dropFirst("https://".count))
                                }
                                // Auto-add https:// if user pastes without it
                                if trimmed.hasPrefix("paylink.") {
                                    trimmed = "https://" + trimmed
                                }
                                // Update text field if we normalized
                                if trimmed != newValue {
                                    urlText = trimmed
                                    return // onChange will fire again with corrected value
                                }
                                if trimmed.hasPrefix("https://") && trimmed.count > 30 {
                                    onUrlPasted?(trimmed)
                                }
                            }
                    }

                    if !urlText.isEmpty {
                        Button(action: { urlText = "" }) {
                            Image(systemName: "xmark.circle.fill")
                                .font(.appBody)
                                .foregroundColor(.white.opacity(0.5))
                        }
                    }
                }
                .padding(.horizontal, 16)
                .frame(height: 44)
                .modifier(LiquidGlassCapsuleModifier(
                    fallbackColor: Color.white.opacity(0.03),
                    shadowColor: .black.opacity(0.1),
                    shadowRadius: 5.5
                ))
            }

            // Parse error
            if !viewModel.errorMessage.isEmpty && viewModel.parsedAmount.isEmpty {
                Text(viewModel.errorMessage)
                    .font(.appBodySmall)
                    .foregroundColor(.red.opacity(0.9))
                    .padding(.horizontal, 4)
            }
        }
    }

    // MARK: - Confirm Step (Figma 8155-6506)

    /// Floating bottom-sheet confirmation shown once a link is parsed (deeplink
    /// or manual paste). The dimmed scrim lets Home show through; the card
    /// carries the amount, "Sent from", date + Pending status, and the
    /// Close / Accept actions.
    private var confirmOverlay: some View {
        ZStack {
            Color.black.opacity(0.6)
                .ignoresSafeArea()
                .onTapGesture { onBack?() }

            VStack(spacing: 0) {
                Spacer(minLength: 0)
                SheetSurface(showsHandle: false) {
                    confirmContent
                        .padding(24)
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 24)
            }
        }
        .colorScheme(.dark)
    }

    private var confirmContent: some View {
        VStack(spacing: 16) {
            confirmHeader

            if viewModel.step == "error" {
                // A claim that failed mid-prove — surface it inline in the sheet
                // (Retry / Close) instead of a full-screen error page.
                claimErrorBody
            } else if !viewModel.errorMessage.isEmpty {
                // A deeplink whose parse failed (bad/expired link, backend
                // miss) surfaces the error inline rather than dumping the user
                // back to the URL-paste field they never used.
                confirmErrorBody
            } else if viewModel.parsedAmount.isEmpty {
                // Deeplink shell while the link parses (fetch + decrypt).
                confirmLoadingBody
            } else {
                confirmReadyBody
            }
        }
    }

    private var confirmReadyBody: some View {
        VStack(spacing: 16) {
            VStack(spacing: 12) {
                goldStatusPill("Owes you")
                Text("$\(viewModel.parsedAmount)")
                    .font(.scaledSen(50, weight: .semibold))
                    .foregroundColor(AppTheme.primaryText)

                // Title + subtitle (Figma 8296-8419 / 8296-8607). The subtitle
                // adapts to the step: the initial Close/Accept state frames it
                // as accepting money; once Accept reveals the provider choice for
                // email/ZK links, it frames it as identity verification.
                VStack(spacing: 8) {
                    Text("Claim your payment")
                        .font(.scaledSen(24, weight: .bold))
                        .foregroundColor(AppTheme.primaryText)
                        .multilineTextAlignment(.center)
                    Text(
                        showingProviders
                            ? "Verify your identity to receive funds securely to your account."
                            : "Accept to receive money in your account"
                    )
                    .font(.scaledSen(15))
                    .foregroundColor(AppTheme.secondaryText)
                    .multilineTextAlignment(.center)
                    .lineSpacing(3)
                    .frame(maxWidth: .infinity)
                }
            }

            sentFromCard
            if !viewModel.parsedMemo.isEmpty {
                memoCard
            }
            detailsCard

            if showingProviders {
                providerSection
            } else {
                confirmButtonRow
            }
        }
    }

    private var confirmLoadingBody: some View {
        VStack(spacing: 16) {
            ProgressView()
                .progressViewStyle(CircularProgressViewStyle(tint: .white))
                .scaleEffect(1.3)
            Text("Loading payment link…")
                .font(.scaledSen(14))
                .foregroundColor(AppTheme.secondaryText)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 40)
    }

    private var confirmErrorBody: some View {
        VStack(spacing: 16) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 40))
                .foregroundColor(.orange)
            Text(viewModel.errorMessage)
                .font(.scaledSen(14))
                .foregroundColor(AppTheme.secondaryText)
                .multilineTextAlignment(.center)
            Button(action: { onBack?() }) {
                Text("Close")
                    .font(.scaledSen(18, weight: .semibold))
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 56)
                    .background(
                        Capsule()
                            .fill(Color.white.opacity(0.1))
                            .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
                    )
            }
            .buttonStyle(ScaleButtonStyle())
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
    }

    private var confirmHeader: some View {
        HStack {
            GlassCircleButton(
                action: {
                    if showingProviders { showingProviders = false } else { onBack?() }
                },
                accessibilityLabel: "Back"
            ) {
                BackArrowShape()
                    .fill(Color.white)
                    .frame(width: 13, height: 11.25)
            }
            Spacer()
        }
        .frame(height: 40)
    }

    /// Gold "Owes you" pill — the incoming-value badge from the activity row,
    /// matching Figma's `verifier_wrapper` (gold@3% capsule + clock glyph).
    private func goldStatusPill(_ text: String) -> some View {
        HStack(spacing: 4) {
            Text(text)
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

    private var memoCard: some View {
        HStack(alignment: .top, spacing: 8) {
            Text("Note")
                .font(.scaledSen(14, weight: .bold))
                .foregroundColor(AppTheme.primaryText)
            Spacer(minLength: 8)
            Text(viewModel.parsedMemo)
                .font(.scaledSen(14, weight: .medium))
                .foregroundColor(AppTheme.primaryText)
                .multilineTextAlignment(.trailing)
                .lineLimit(3)
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(AppTheme.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 16))
    }

    private var sentFromCard: some View {
        HStack(spacing: 8) {
            Text("Sent from")
                .font(.scaledSen(14, weight: .bold))
                .foregroundColor(AppTheme.primaryText)
            Spacer(minLength: 8)
            Text(viewModel.counterparty.isEmpty ? "Someone" : viewModel.counterparty)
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
            if !viewModel.parsedEmail.isEmpty {
                HStack(spacing: 8) {
                    Text("To")
                        .font(.scaledSen(14))
                        .foregroundColor(AppTheme.secondaryText)
                    Spacer(minLength: 8)
                    Text(viewModel.parsedEmail)
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Rectangle().fill(Color.white.opacity(0.1)).frame(height: 1)
            }
            HStack(spacing: 8) {
                Text("Date")
                    .font(.scaledSen(14))
                    .foregroundColor(AppTheme.secondaryText)
                Spacer(minLength: 8)
                Text(dateText)
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.primaryText)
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

    private var dateText: String {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm"
        return "Today, \(formatter.string(from: Date()))"
    }

    /// Close (glass) + Accept (gradient). The leading button reads "Close" (you
    /// don't *decline* a paylink, you just ignore it) and simply dismisses the
    /// sheet via `onBack` — closing a link isn't remembered, so opening the same
    /// deeplink again re-presents it. Accept routes by flavor: direct / cached →
    /// claim immediately; email/ZK → reveal the Apple/Google choice.
    private var confirmButtonRow: some View {
        HStack(spacing: 12) {
            Button(action: { onBack?() }) {
                Text("Close")
                    .font(.scaledSen(18, weight: .semibold))
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 56)
                    .background(
                        Capsule()
                            .fill(Color.white.opacity(0.1))
                            .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
                    )
            }
            .buttonStyle(ScaleButtonStyle())

            Button(action: handleAccept) {
                Text("Accept")
                    .font(.scaledSen(18, weight: .semibold))
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 56)
                    .background(Capsule().fill(AppTheme.purpleCyanGradient))
            }
            .buttonStyle(ScaleButtonStyle())
        }
    }

    private func handleAccept() {
        if viewModel.hasCachedProof && !viewModel.cachedEmail.isEmpty {
            onClaimCached?()
        } else if viewModel.parsedType == "Direct" {
            onClaimDirect?()
        } else {
            // Email/ZK links need OAuth + proving — reveal the provider choice.
            showingProviders = true
        }
    }

    /// Apple/Google choice for email/ZK links, revealed when Accept is tapped
    /// (Figma 8296-8607). Both are gradient capsules: Google on top (with the
    /// multicolor Google mark), an "or" divider, then Apple (system mark).
    private var providerSection: some View {
        VStack(spacing: 10) {
            Button(action: { onClaimWithGoogle?() }) {
                HStack(spacing: 8) {
                    Image("google-logo", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 20, height: 20)
                    Text("Claim with Google")
                        .font(.scaledSen(18, weight: .semibold))
                }
                .foregroundColor(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 56)
                .background(Capsule().fill(AppTheme.purpleCyanGradient))
                .overlay(Capsule().strokeBorder(Color(hex: "#2A2A2A"), lineWidth: 1))
            }
            .buttonStyle(ScaleButtonStyle())
            
            HStack(spacing: 24) {
                Rectangle().fill(Color(hex: "#2A2A2A")).frame(height: 1)
                Text("or")
                    .font(.scaledSen(14, weight: .medium))
                    .foregroundColor(AppTheme.secondaryText)
                Rectangle().fill(Color(hex: "#2A2A2A")).frame(height: 1)
            }
            
            Button(action: { onClaimWithApple?() }) {
                HStack(spacing: 8) {
                    Image(systemName: "apple.logo")
                        .font(.scaledSen(18, weight: .semibold))
                    Text("Claim with Apple")
                        .font(.scaledSen(18, weight: .semibold))
                }
                .foregroundColor(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 56)
                .background(Capsule().fill(AppTheme.purpleCyanGradient))
                .overlay(Capsule().strokeBorder(Color(hex: "#2A2A2A"), lineWidth: 1))
            }
            .buttonStyle(ScaleButtonStyle())
        }
        .padding(.top, 22)
    }

    // MARK: - Claim-error body

    /// Inline claim-failure body for the `error` step: the message plus Retry
    /// (gradient) / Close (glass), so a failed claim stays in this floating sheet
    /// instead of a full-screen error page.
    private var claimErrorBody: some View {
        VStack(spacing: 16) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 40))
                .foregroundColor(.orange)
            Text(viewModel.errorMessage.isEmpty ? "Claim failed" : viewModel.errorMessage)
                .font(.scaledSen(14))
                .foregroundColor(AppTheme.secondaryText)
                .multilineTextAlignment(.center)
            HStack(spacing: 12) {
                Button(action: { onBack?() }) {
                    Text("Close")
                        .font(.scaledSen(18, weight: .semibold))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .frame(height: 56)
                        .background(
                            Capsule()
                                .fill(Color.white.opacity(0.1))
                                .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
                        )
                }
                .buttonStyle(ScaleButtonStyle())

                Button(action: { onRetry?() }) {
                    Text("Retry")
                        .font(.scaledSen(18, weight: .semibold))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .frame(height: 56)
                        .background(Capsule().fill(AppTheme.purpleCyanGradient))
                }
                .buttonStyle(ScaleButtonStyle())
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
    }
}

// MARK: - Preview

#Preview("Input — Empty") {
    let vm = ClaimPaylinkViewModel()
    vm.visible = true
    vm.step = "input"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ClaimPaylinkContentView(
            viewModel: vm,
            onBack: { print("back") },
            onUrlPasted: { url in print("url_\(url)") },
            onClaimDirect: { print("claim_direct") },
            onClaimCached: { print("claim_cached") },
            onClaimWithApple: { print("claim_apple") },
            onClaimWithGoogle: { print("claim_google") },
            onDone: { print("done") },
            onRetry: { print("retry") }
        )
    }
}

#Preview("Confirm — Direct") {
    let vm = ClaimPaylinkViewModel()
    vm.visible = true
    vm.step = "confirm"
    vm.parsedAmount = "50.25"
    vm.parsedMemo = "for the tickets"
    vm.parsedType = "Direct"
    vm.counterparty = "@cyphergirl"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ClaimPaylinkContentView(
            viewModel: vm,
            onBack: { print("back") },
            onUrlPasted: { url in print("url_\(url)") },
            onClaimDirect: { print("claim_direct") },
            onClaimCached: { print("claim_cached") },
            onClaimWithApple: { print("claim_apple") },
            onClaimWithGoogle: { print("claim_google") },
            onDone: { print("done") },
            onRetry: { print("retry") }
        )
    }
}

#Preview("Confirm — Email") {
    let vm = ClaimPaylinkViewModel()
    vm.visible = true
    vm.step = "confirm"
    vm.parsedAmount = "120.00"
    vm.parsedType = "Email"
    vm.parsedEmail = "alice@example.com"
    vm.counterparty = "Someone"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ClaimPaylinkContentView(
            viewModel: vm,
            onBack: { print("back") },
            onUrlPasted: { url in print("url_\(url)") },
            onClaimDirect: { print("claim_direct") },
            onClaimCached: { print("claim_cached") },
            onClaimWithApple: { print("claim_apple") },
            onClaimWithGoogle: { print("claim_google") },
            onDone: { print("done") },
            onRetry: { print("retry") }
        )
    }
}

#Preview("Claiming") {
    let vm = ClaimPaylinkViewModel()
    vm.visible = true
    vm.step = "claiming"
    vm.parsedAmount = "25.00"
    vm.parsedType = "Direct"
    vm.provingStage = "proving"
    vm.provingElapsed = 12
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ClaimPaylinkContentView(
            viewModel: vm,
            onBack: { print("back") },
            onUrlPasted: { url in print("url_\(url)") },
            onClaimDirect: { print("claim_direct") },
            onClaimCached: { print("claim_cached") },
            onClaimWithApple: { print("claim_apple") },
            onClaimWithGoogle: { print("claim_google") },
            onDone: { print("done") },
            onRetry: { print("retry") }
        )
    }
}

#Preview("Success") {
    let vm = ClaimPaylinkViewModel()
    vm.visible = true
    vm.step = "success"
    vm.parsedAmount = "25.00"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ClaimPaylinkContentView(
            viewModel: vm,
            onBack: { print("back") },
            onUrlPasted: { url in print("url_\(url)") },
            onClaimDirect: { print("claim_direct") },
            onClaimCached: { print("claim_cached") },
            onClaimWithApple: { print("claim_apple") },
            onClaimWithGoogle: { print("claim_google") },
            onDone: { print("done") },
            onRetry: { print("retry") }
        )
    }
}

#Preview("Error") {
    let vm = ClaimPaylinkViewModel()
    vm.visible = true
    vm.step = "error"
    vm.errorMessage = "This paylink has already been claimed."
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ClaimPaylinkContentView(
            viewModel: vm,
            onBack: { print("back") },
            onUrlPasted: { url in print("url_\(url)") },
            onClaimDirect: { print("claim_direct") },
            onClaimCached: { print("claim_cached") },
            onClaimWithApple: { print("claim_apple") },
            onClaimWithGoogle: { print("claim_google") },
            onDone: { print("done") },
            onRetry: { print("retry") }
        )
    }
}
