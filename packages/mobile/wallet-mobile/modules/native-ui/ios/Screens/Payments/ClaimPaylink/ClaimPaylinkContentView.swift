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
    var onDone: (() -> Void)?
    var onRetry: (() -> Void)?

    @State private var urlText: String = ""
    @FocusState private var isUrlFocused: Bool

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            VStack(spacing: 0) {
                ScreenNavBar(title: "Claim Payment Link", onLeading: {
                    animateOut()
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                        onBack?()
                    }
                })
                .padding(.horizontal, 16)

                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 20) {
                        switch viewModel.step {
                        case "claiming":
                            claimingStep
                        case "success":
                            successStep
                        case "error":
                            errorStep
                        default:
                            inputStep
                        }
                    }
                    .padding(.horizontal, 24)
                    .padding(.top, 24)
                    .padding(.bottom, 48)
                }
            }
        }
    }

    // MARK: - Input Step

    private var inputStep: some View {
        VStack(alignment: .leading, spacing: 20) {
            // URL input field
            VStack(alignment: .leading, spacing: 8) {
                Text("Payment link")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(AppTheme.secondaryText)

                HStack(spacing: 8) {
                    Image(systemName: "link")
                        .font(.system(size: 14))
                        .foregroundColor(AppTheme.secondaryText)

                    TextField("Paste payment link here", text: $urlText)
                        .font(.system(size: 14, weight: .medium))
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

                    if !urlText.isEmpty {
                        Button(action: { urlText = "" }) {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 14))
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
                    .font(.system(size: 13))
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
                                .font(.system(size: 16, weight: .medium))
                            Text("Claim as \(viewModel.cachedEmail)")
                                .font(.system(size: 16, weight: .semibold))
                                .lineLimit(1)
                                .minimumScaleFactor(0.7)
                        }
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .frame(height: 52)
                        .background(
                            LinearGradient(
                                colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
                                startPoint: .leading,
                                endPoint: .trailing
                            )
                        )
                        .clipShape(RoundedRectangle(cornerRadius: 14))
                    }
                    .buttonStyle(ScaleButtonStyle())
                } else if viewModel.parsedType == "Direct" {
                    // Direct paylink — single claim button, no authentication
                    Button(action: { onClaimDirect?() }) {
                        HStack(spacing: 8) {
                            Image(systemName: "arrow.down.circle.fill")
                                .font(.system(size: 16, weight: .medium))
                            Text("Claim")
                                .font(.system(size: 16, weight: .semibold))
                        }
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .frame(height: 52)
                        .background(
                            LinearGradient(
                                colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
                                startPoint: .leading,
                                endPoint: .trailing
                            )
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
                                    .font(.system(size: 16, weight: .medium))
                                Text("Claim with Apple")
                                    .font(.system(size: 16, weight: .semibold))
                            }
                            .foregroundColor(.white)
                            .frame(maxWidth: .infinity)
                            .frame(height: 52)
                            .background(
                                LinearGradient(
                                    colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
                                    startPoint: .leading,
                                    endPoint: .trailing
                                )
                            )
                            .clipShape(RoundedRectangle(cornerRadius: 14))
                        }
                        .buttonStyle(ScaleButtonStyle())

                        // Google Sign-In (secondary)
                        Button(action: { onClaimWithGoogle?() }) {
                            HStack(spacing: 8) {
                                Image(systemName: "globe")
                                    .font(.system(size: 14, weight: .medium))
                                Text("Claim with Google")
                                    .font(.system(size: 14, weight: .medium))
                            }
                            .foregroundColor(AppTheme.secondaryText)
                            .frame(maxWidth: .infinity)
                            .frame(height: 44)
                            .background(Color.white.opacity(0.05))
                            .clipShape(RoundedRectangle(cornerRadius: 12))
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
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(AppTheme.secondaryText)
                Spacer()
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 14))
                    .foregroundColor(.green)
            }

            HStack(spacing: 16) {
                // Amount
                VStack(alignment: .leading, spacing: 4) {
                    Text("Amount")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                    Text("\(viewModel.parsedAmount) USDC")
                        .font(.system(size: 20, weight: .bold))
                        .foregroundColor(.white)
                }

                Spacer()

                // Type
                VStack(alignment: .trailing, spacing: 4) {
                    Text("Type")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                    Text(viewModel.parsedType)
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(.white)
                }
            }
        }
        .padding(16)
        .background(Color.white.opacity(0.05))
        .clipShape(RoundedRectangle(cornerRadius: 12))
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
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundColor(.white)

                    Text("\(viewModel.provingElapsed)s elapsed")
                        .font(.system(size: 13))
                        .foregroundColor(AppTheme.secondaryText)
                } else {
                    Text(viewModel.parsedType == "Direct" ? "Claiming..." : "Signing in...")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundColor(.white)
                }
            }

            if !viewModel.parsedAmount.isEmpty {
                Text("Claiming \(viewModel.parsedAmount) USDC")
                    .font(.system(size: 14))
                    .foregroundColor(AppTheme.secondaryText)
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
                    .font(.system(size: 24, weight: .bold))
                    .foregroundColor(.white)

                if !viewModel.parsedAmount.isEmpty {
                    Text("\(viewModel.parsedAmount) USDC")
                        .font(.system(size: 18, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                }
            }

            Button(action: { onDone?() }) {
                Text("Done")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 52)
                    .background(
                        LinearGradient(
                            colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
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
                    .font(.system(size: 20, weight: .bold))
                    .foregroundColor(.white)

                Text(viewModel.errorMessage)
                    .font(.system(size: 14))
                    .foregroundColor(AppTheme.secondaryText)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 16)
            }

            Button(action: { onRetry?() }) {
                Text("Retry")
                    .font(.system(size: 16, weight: .semibold))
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
