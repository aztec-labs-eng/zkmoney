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
    var onDecline: (() -> Void)?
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
            if viewModel.step == "confirm" {
                // The deeplink/parsed confirmation is a floating bottom sheet
                // over a dimmed scrim (Home shows through), matching Figma
                // 8155-6506 — NOT the full-screen Aurora the other steps use.
                confirmOverlay
            } else {
                auroraSteps
            }
        }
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

    private var auroraSteps: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 20) {
                    switch viewModel.step {
                    case "claiming":
                        claimingStep
                    case "cleaning-up":
                        cleaningUpStep
                    case "success":
                        successStep
                    case "error":
                        errorStep
                    default:
                        inputStep
                    }
                }
                .padding(.horizontal, 24)
                .padding(.top, 100)
                .padding(.bottom, 48)
            }
            .scrollDismissesKeyboardCompat(.immediately)

            // U5 cancel-refactor: suppress the back arrow during the
            // `"cleaning-up"` step so a confused second tap can't
            // double-fire (the hook latches anyway, but hiding the
            // affordance keeps user intent crisp).
            ScreenNavBar(
                title: "Claim Payment Link",
                onLeading: viewModel.step == "cleaning-up"
                    ? nil
                    : {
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
                                if trimmed.hasPrefix("claim.zk.money") || trimmed.hasPrefix("claim.") {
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
    /// Decline / Accept actions.
    private var confirmOverlay: some View {
        ZStack {
            Color.black.opacity(0.6)
                .ignoresSafeArea()
                .onTapGesture { onBack?() }

            VStack(spacing: 0) {
                Spacer(minLength: 0)
                SheetSurface {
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

            if !viewModel.errorMessage.isEmpty {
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
            }

            sentFromCard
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

    /// Decline (glass) + Accept (gradient). Accept routes by flavor: direct /
    /// cached → claim immediately; email/ZK → reveal the Apple/Google choice.
    private var confirmButtonRow: some View {
        HStack(spacing: 12) {
            Button(action: { onDecline?() }) {
                Text("Decline")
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

    /// Apple/Google choice for email/ZK links, revealed when Accept is tapped.
    /// Not in the Figma (which only shows the direct case); follows the
    /// existing claim screen's Apple-primary / Google-secondary treatment.
    private var providerSection: some View {
        VStack(spacing: 12) {
            Button(action: { onClaimWithApple?() }) {
                HStack(spacing: 8) {
                    Image(systemName: "apple.logo")
                        .font(.scaledSen(16, weight: .semibold))
                    Text("Continue with Apple")
                        .font(.scaledSen(18, weight: .semibold))
                }
                .foregroundColor(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 56)
                .background(Capsule().fill(AppTheme.purpleCyanGradient))
            }
            .buttonStyle(ScaleButtonStyle())

            Button(action: { onClaimWithGoogle?() }) {
                Text("Continue with Google")
                    .font(.scaledSen(16, weight: .medium))
                    .foregroundColor(AppTheme.secondaryText)
                    .frame(maxWidth: .infinity)
                    .frame(height: 52)
                    .background(
                        Capsule()
                            .fill(Color.white.opacity(0.05))
                            .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
                    )
            }
            .buttonStyle(ScaleButtonStyle())
        }
    }

    // MARK: - Claiming Step

    private var claimingStep: some View {
        VStack(spacing: 24) {
            Spacer().frame(height: 60)

            ProgressView()
                .progressViewStyle(CircularProgressViewStyle(tint: .white))
                .scaleEffect(1.5)

            VStack(spacing: 8) {
                if !viewModel.provingStage.isEmpty {
                    Text(viewModel.provingStage.capitalized)
                        .font(.appCardTitle)
                        .foregroundColor(.white)

                    Text("\(viewModel.provingElapsed)s elapsed")
                        .font(.appBodySmall)
                        .foregroundColor(AppTheme.secondaryText)
                } else {
                    Text(viewModel.parsedType == "Direct" ? "Claiming..." : "Signing in...")
                        .font(.appCardTitle)
                        .foregroundColor(.white)
                }
            }

            if !viewModel.parsedAmount.isEmpty {
                Text("Claiming \(viewModel.parsedAmount) USDC")
                    .font(.appBody)
                    .foregroundColor(AppTheme.secondaryText)
            }

            Spacer()

            // Dedicated Cancel affordance during proving. Routes through
            // the same ids-first cancel path as the ScreenNavBar back arrow
            // — the user just gets a clearer, more discoverable button
            // (parity with the refund Cancel button in `refundingView`).
            Button(action: { onCancelClaim?() }) {
                Text("Cancel")
                    .font(.appCardTitle)
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 52)
                    .background(Color.white.opacity(0.12))
                    .clipShape(RoundedRectangle(cornerRadius: 14))
            }
            .buttonStyle(ScaleButtonStyle())
            .padding(.horizontal, 16)
            .padding(.bottom, 32)
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: - Cleaning Up Step

    /// Rendered while the cancel orchestrator drains the aborted prove and
    /// the storage writeback resolves. Mirrors the `claimingStep` shell
    /// (spinner + elapsed text) but replaces the waiting copy with
    /// "Cancelling..." and suppresses the claim-amount sub-text — the
    /// claim isn't going through, so showing the amount as if it were
    /// would be misleading.
    private var cleaningUpStep: some View {
        VStack(spacing: 24) {
            Spacer().frame(height: 60)

            ProgressView()
                .progressViewStyle(CircularProgressViewStyle(tint: .white))
                .scaleEffect(1.5)

            VStack(spacing: 8) {
                Text("Cancelling...")
                    .font(.appCardTitle)
                    .foregroundColor(.white)

                if viewModel.provingElapsed > 0 {
                    Text("\(viewModel.provingElapsed)s elapsed")
                        .font(.appBodySmall)
                        .foregroundColor(AppTheme.secondaryText)
                }
            }

            Spacer()
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: - Success Step

    private var successStep: some View {
        VStack(spacing: 24) {
            Spacer().frame(height: 60)

            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 56))
                .foregroundColor(.green)

            VStack(spacing: 8) {
                Text("Claimed!")
                    .font(.appTitleMedium)
                    .foregroundColor(.white)

                if !viewModel.parsedAmount.isEmpty {
                    Text("\(viewModel.parsedAmount) USDC")
                        .font(.appSectionHeadMedium)
                        .foregroundColor(AppTheme.secondaryText)
                }
            }

            Button(action: { onDone?() }) {
                Text("Done")
                    .font(.appCardTitle)
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 52)
                    .background(
                        AppTheme.purpleCyanGradient
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 14))
            }
            .buttonStyle(ScaleButtonStyle())
            .padding(.top, 16)

            Spacer()
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: - Error Step

    private var errorStep: some View {
        VStack(spacing: 24) {
            Spacer().frame(height: 60)

            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 48))
                .foregroundColor(.orange)

            VStack(spacing: 8) {
                Text("Claim Failed")
                    .font(.appTitleSmall)
                    .foregroundColor(.white)

                Text(viewModel.errorMessage)
                    .font(.appBody)
                    .foregroundColor(AppTheme.secondaryText)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 16)
            }

            Button(action: { onRetry?() }) {
                Text("Retry")
                    .font(.appCardTitle)
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 52)
                    .background(Color.white.opacity(0.1))
                    .clipShape(RoundedRectangle(cornerRadius: 14))
            }
            .buttonStyle(ScaleButtonStyle())
            .padding(.top, 8)

            Spacer()
        }
        .frame(maxWidth: .infinity)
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
            onDecline: { print("decline") },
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
            onDecline: { print("decline") },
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
