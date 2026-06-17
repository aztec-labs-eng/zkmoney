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
        // Clear focus on any step transition. @FocusState lives on the
        // parent view, so a focus value set during the input step
        // persists when the TextField unmounts (claiming / success /
        // etc.) and re-applies the moment the TextField re-mounts —
        // e.g., on Done's resetAll-to-input + visibility-toggle race,
        // the URL keyboard would briefly re-appear without this guard.
        .onChange(of: viewModel.step) { _ in
            isUrlFocused = false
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
                                if trimmed.hasPrefix("paylink.zk.money") || trimmed.hasPrefix("paylink.")
                                    || trimmed.hasPrefix("claim.zk.money") || trimmed.hasPrefix("claim.") {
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

            // Parsed info card (shown when URL is parsed)
            if !viewModel.parsedAmount.isEmpty {
                parsedInfoCard
            }

            // Parse error
            if !viewModel.errorMessage.isEmpty && viewModel.parsedAmount.isEmpty {
                Text(viewModel.errorMessage)
                    .font(.appBodySmall)
                    .foregroundColor(.red.opacity(0.9))
                    .padding(.horizontal, 4)
            }

            // Claim buttons (shown when URL is parsed)
            if !viewModel.parsedAmount.isEmpty {
                if viewModel.hasCachedProof && !viewModel.cachedEmail.isEmpty {
                    // Cached proof available — single claim button, no OAuth needed
                    Button(action: { onClaimCached?() }) {
                        HStack(spacing: 8) {
                            Image(systemName: "bolt.fill")
                                .font(.appCardTitleMedium)
                            Text("Claim as \(viewModel.cachedEmail)")
                                .font(.appCardTitle)
                                .lineLimit(1)
                                .minimumScaleFactor(0.7)
                        }
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .frame(height: 52)
                        .background(
                            AppTheme.purpleCyanGradient
                        )
                        .clipShape(RoundedRectangle(cornerRadius: 14))
                    }
                    .buttonStyle(ScaleButtonStyle())
                } else if viewModel.parsedType == "Direct" {
                    // Direct paylink — single claim button, no authentication
                    Button(action: { onClaimDirect?() }) {
                        HStack(spacing: 8) {
                            Image(systemName: "arrow.down.circle.fill")
                                .font(.appCardTitleMedium)
                            Text("Claim")
                                .font(.appCardTitle)
                        }
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .frame(height: 52)
                        .background(
                            AppTheme.purpleCyanGradient
                        )
                        .clipShape(RoundedRectangle(cornerRadius: 14))
                    }
                    .buttonStyle(ScaleButtonStyle())
                } else {
                    VStack(spacing: 12) {
                        // Apple Sign-In (primary)
                        Button(action: { onClaimWithApple?() }) {
                            HStack(spacing: 8) {
                                Image(systemName: "apple.logo")
                                    .font(.appCardTitleMedium)
                                Text("Claim with Apple")
                                    .font(.appCardTitle)
                            }
                            .foregroundColor(.white)
                            .frame(maxWidth: .infinity)
                            .frame(height: 52)
                            .background(
                                AppTheme.purpleCyanGradient
                            )
                            .clipShape(RoundedRectangle(cornerRadius: 14))
                        }
                        .buttonStyle(ScaleButtonStyle())

                        // Google Sign-In (secondary)
                        Button(action: { onClaimWithGoogle?() }) {
                            HStack(spacing: 8) {
                                Image(systemName: "globe")
                                    .font(.appBodyMedium)
                                Text("Claim with Google")
                                    .font(.appBodyMedium)
                            }
                            .foregroundColor(AppTheme.secondaryText)
                            .frame(maxWidth: .infinity)
                            .frame(height: 44)
                            .cardContainer()
                        }
                        .buttonStyle(ScaleButtonStyle())
                    }
                }
            }
        }
    }

    // MARK: - Parsed Info Card

    private var parsedInfoCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Payment Details")
                    .font(.appCaptionMedium)
                    .foregroundColor(AppTheme.secondaryText)
                Spacer()
                Image(systemName: "checkmark.circle.fill")
                    .font(.appBody)
                    .foregroundColor(.green)
            }

            HStack(spacing: 16) {
                // Amount
                VStack(alignment: .leading, spacing: 4) {
                    Text("Amount")
                        .font(.appMicro)
                        .foregroundColor(AppTheme.secondaryText)
                    Text("\(viewModel.parsedAmount) USDC")
                        .font(.appTitleSmall)
                        .foregroundColor(.white)
                }

                Spacer()

                // Type
                VStack(alignment: .trailing, spacing: 4) {
                    Text("Type")
                        .font(.appMicro)
                        .foregroundColor(AppTheme.secondaryText)
                    Text(viewModel.parsedType)
                        .font(.appBodyMedium)
                        .foregroundColor(.white)
                }
            }
        }
        .padding(16)
        .cardContainer()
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

#Preview("Input — Direct Parsed") {
    let vm = ClaimPaylinkViewModel()
    vm.visible = true
    vm.step = "input"
    vm.parsedAmount = "25.00"
    vm.parsedType = "Direct"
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
