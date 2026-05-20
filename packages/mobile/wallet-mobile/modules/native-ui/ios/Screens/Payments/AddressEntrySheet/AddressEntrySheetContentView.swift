import SwiftUI
import UIKit

// MARK: - Wrapper view (scrim + bottom sheet, mirrors AddFundsSheetWrapperView)

struct AddressEntrySheetWrapperView: View {
    @ObservedObject var viewModel: AddressEntrySheetViewModel
    var onDismiss: (() -> Void)?
    var onSubmit: ((String, String) -> Void)?

    @State private var scrimOpacity: Double = 0
    @State private var sheetOffset: CGFloat = UIScreen.main.bounds.height
    @State private var dragOffset: CGFloat = 0
    @State private var pendingDismissWork: DispatchWorkItem?

    var body: some View {
        ZStack {
            Color.black
                .opacity(scrimOpacity)
                .onTapGesture { animateDismiss() }

            VStack {
                Spacer()

                AddressEntrySheetContentView(
                    viewModel: viewModel,
                    onSubmit: { address, alias in
                        onSubmit?(address, alias)
                        animateDismiss()
                    },
                    onCancel: {
                        animateDismiss()
                    }
                )
                .offset(y: sheetOffset + max(dragOffset, 0))
                .gesture(
                    DragGesture()
                        .onChanged { value in
                            if value.translation.height > 0 {
                                dragOffset = value.translation.height
                            }
                        }
                        .onEnded { value in
                            if value.translation.height > 100
                                || value.predictedEndTranslation.height > 200
                            {
                                animateDismiss()
                            } else {
                                withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) {
                                    dragOffset = 0
                                }
                            }
                        }
                )
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(scrimOpacity > 0)
        .onChange(of: viewModel.visible) { newValue in
            if newValue {
                animateIn()
            } else if scrimOpacity > 0 {
                animateDismiss()
            }
        }
    }

    private func animateIn() {
        pendingDismissWork?.cancel()
        pendingDismissWork = nil

        withAnimation(.easeOut(duration: 0.3)) {
            scrimOpacity = 0.85
        }
        withAnimation(.spring(response: 0.45, dampingFraction: 0.92)) {
            sheetOffset = 0
        }
    }

    private func animateDismiss() {
        pendingDismissWork?.cancel()

        // Dismiss the system keyboard *before* the sheet animates out.
        // The inner `focusedField` lives on the content view and isn't
        // reachable from this wrapper, so we ask the system to resign whatever
        // is currently the first responder. This covers scrim taps, drag-down
        // dismissals, and the wrapper-level `onCancel` path — none of which
        // go through the inner Continue button's explicit focus drop.
        UIApplication.shared.sendAction(
            #selector(UIResponder.resignFirstResponder),
            to: nil, from: nil, for: nil
        )

        withAnimation(.easeIn(duration: 0.2)) {
            scrimOpacity = 0
        }
        withAnimation(.spring(response: 0.3, dampingFraction: 0.95)) {
            sheetOffset = UIScreen.main.bounds.height
            dragOffset = 0
        }

        let work = DispatchWorkItem { [self] in
            onDismiss?()
        }
        pendingDismissWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: work)
    }
}

// MARK: - Content

struct AddressEntrySheetContentView: View {
    @ObservedObject var viewModel: AddressEntrySheetViewModel
    var onSubmit: ((String, String) -> Void)?
    var onCancel: (() -> Void)?

    @FocusState private var focusedField: Field?
    @State private var addressError: String?
    @State private var pasteHint: String?

    private enum Field: Hashable {
        case address
        case alias
    }

    private var safeAreaBottom: CGFloat {
        guard let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
              let window = windowScene.windows.first else { return 34 }
        return window.safeAreaInsets.bottom
    }

    private var isValidAddress: Bool {
        validateAddress(viewModel.address) == nil
    }

    private var truncatedFallback: String {
        let a = viewModel.address
        guard a.count >= 10 else { return "L1 address" }
        return "\(a.prefix(6))…\(a.suffix(4))"
    }

    var body: some View {
        VStack(spacing: 0) {
            // Drag handle
            Capsule()
                .fill(Color.white.opacity(0.3))
                .frame(width: 36, height: 5)
                .padding(.top, 8)
                .padding(.bottom, 12)

            VStack(alignment: .leading, spacing: 20) {
                // Title
                VStack(alignment: .leading, spacing: 4) {
                    TitleGradientText(
                        text: viewModel.title,
                        font: .system(size: 28, weight: .semibold)
                    )
                    if !viewModel.subtitle.isEmpty {
                        Text(viewModel.subtitle)
                            .font(.appBody)
                            .foregroundColor(AppTheme.secondaryText)
                            .lineLimit(nil)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }

                // Address field
                addressField

                // Alias field
                aliasField

                // Continue button
                Button(action: {
                    if let err = validateAddress(viewModel.address) {
                        addressError = err
                        focusedField = .address
                        return
                    }
                    focusedField = nil
                    onSubmit?(viewModel.address.trimmingCharacters(in: .whitespaces),
                              viewModel.alias.trimmingCharacters(in: .whitespaces))
                }) {
                    Text("Continue")
                        .font(.appSectionHead)
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .frame(height: 52)
                        .background(
                            RoundedRectangle(cornerRadius: 14)
                                .fill(isValidAddress ? AppTheme.purpleCyanGradient : AnyShapeFillLinearGradientDisabled)
                        )
                }
                .buttonStyle(ScaleButtonStyle())
                .disabled(!isValidAddress)
                .opacity(isValidAddress ? 1.0 : 0.45)
                .accessibilityLabel(isValidAddress
                    ? "Continue to amount entry"
                    : "Continue (disabled, enter a valid L1 address first)")
            }
            .padding(.horizontal, 24)
            .padding(.top, 4)
            .padding(.bottom, safeAreaBottom + 24)
        }
        .frame(maxWidth: .infinity)
        .background(Color(hex: "#121212"))
        .clipShape(TopRoundedRectangle(radius: 24))
        .shadow(color: .black.opacity(0.5), radius: 26, x: 0, y: 0)
    }

    // MARK: - Fields

    private var addressField: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("L1 address")
                .font(.appBodySmall)
                .foregroundColor(AppTheme.secondaryText)

            HStack(spacing: 8) {
                TextField("0x…", text: $viewModel.address)
                    .font(.system(size: 15, weight: .regular, design: .monospaced))
                    .foregroundColor(.white)
                    .keyboardType(.asciiCapable)
                    .autocorrectionDisabled(true)
                    .textInputAutocapitalization(.never)
                    .submitLabel(.next)
                    .focused($focusedField, equals: .address)
                    .onSubmit {
                        focusedField = .alias
                    }
                    .onChange(of: viewModel.address) { _ in
                        // Clear stale errors as the user edits.
                        if addressError != nil { addressError = nil }
                        if pasteHint != nil { pasteHint = nil }
                    }
                    .accessibilityLabel("L1 address")

                if !viewModel.address.isEmpty {
                    Button(action: { viewModel.address = "" }) {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundColor(.white.opacity(0.4))
                            .font(.system(size: 16))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear address")
                }

                Button(action: handlePaste) {
                    Text("Paste")
                        .font(.appBodySmall)
                        .foregroundColor(.white)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(
                            RoundedRectangle(cornerRadius: 8).fill(Color.white.opacity(0.1))
                        )
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Paste address from clipboard")
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(Color.white.opacity(0.04))
                    .overlay(
                        RoundedRectangle(cornerRadius: 12)
                            .stroke(addressError != nil
                                ? Color(hex: "#FF6B6B").opacity(0.9)
                                : Color.white.opacity(0.06),
                                    lineWidth: 1)
                    )
            )
            .onChange(of: focusedField) { newValue in
                // Validate on blur (when focus leaves the address field).
                if newValue != .address && !viewModel.address.isEmpty {
                    addressError = validateAddress(viewModel.address)
                }
            }

            if let err = addressError {
                Text(err)
                    .font(.appCaption)
                    .foregroundColor(Color(hex: "#FF6B6B"))
                    .accessibilityLabel("Error: \(err)")
            } else if let hint = pasteHint {
                Text(hint)
                    .font(.appCaption)
                    .foregroundColor(AppTheme.secondaryText)
            }
        }
    }

    private var aliasField: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Alias (optional)")
                .font(.appBodySmall)
                .foregroundColor(AppTheme.secondaryText)

            TextField(
                viewModel.address.isEmpty ? "e.g. Coinbase, Cold wallet" : truncatedFallback,
                text: $viewModel.alias
            )
            .font(.system(size: 15))
            .foregroundColor(.white)
            .autocorrectionDisabled(true)
            .textInputAutocapitalization(.words)
            .submitLabel(.done)
            .focused($focusedField, equals: .alias)
            .onSubmit {
                focusedField = nil
            }
            .onChange(of: viewModel.alias) { newValue in
                if newValue.count > 32 {
                    viewModel.alias = String(newValue.prefix(32))
                }
            }
            .accessibilityLabel("Optional wallet alias")
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(Color.white.opacity(0.04))
                    .overlay(
                        RoundedRectangle(cornerRadius: 12)
                            .stroke(Color.white.opacity(0.06), lineWidth: 1)
                    )
            )

            Text("Shown instead of the truncated address in your activity.")
                .font(.appMicro)
                .foregroundColor(AppTheme.secondaryText.opacity(0.8))
        }
    }

    // MARK: - Paste

    private func handlePaste() {
        let pasteboardString = UIPasteboard.general.string?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

        guard !pasteboardString.isEmpty else {
            pasteHint = "Nothing to paste — clipboard is empty."
            return
        }

        viewModel.address = pasteboardString
        addressError = validateAddress(pasteboardString)
        pasteHint = nil

        // Move focus into the address field so the user sees the paste
        // happened and can immediately edit / continue.
        focusedField = .address
    }

    // MARK: - Validation

    /// Returns nil if the address is structurally valid (0x + 40 hex). The
    /// TypeScript layer runs `viem.isAddress` (EIP-55 checksum) on receive,
    /// so this is a fast structural gate, not the source of truth.
    private func validateAddress(_ input: String) -> String? {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "Enter an L1 address." }
        guard trimmed.hasPrefix("0x") else { return "Must start with 0x." }
        guard trimmed.count == 42 else { return "An L1 address is 42 characters." }
        let hexPart = trimmed.dropFirst(2)
        let isHex = hexPart.allSatisfy { $0.isHexDigit }
        guard isHex else { return "Contains non-hex characters." }
        return nil
    }
}

// Disabled-state fill as a view — expressed via a fixed linear gradient so we
// can reuse the compiler-friendly `AppTheme.purpleCyanGradient` shape above.
private let AnyShapeFillLinearGradientDisabled = LinearGradient(
    colors: [Color.white.opacity(0.12), Color.white.opacity(0.12)],
    startPoint: .leading,
    endPoint: .trailing
)

// MARK: - Preview

#Preview("Empty") {
    let vm = AddressEntrySheetViewModel()
    vm.visible = true
    vm.title = "Withdraw to L1"
    vm.subtitle = "Send your funds to any Ethereum address."
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack {
            Spacer()
            AddressEntrySheetContentView(
                viewModel: vm,
                onSubmit: { addr, alias in print("submit_\(addr)_\(alias)") },
                onCancel: { print("cancel") }
            )
        }
        .ignoresSafeArea()
    }
}

#Preview("Filled") {
    let vm = AddressEntrySheetViewModel()
    vm.visible = true
    vm.title = "Withdraw to L1"
    vm.subtitle = "Send your funds to any Ethereum address."
    vm.address = "0x742d35Cc6634C0532925a3b844Bc9e7595f0bEb0"
    vm.alias = "Cold wallet"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack {
            Spacer()
            AddressEntrySheetContentView(
                viewModel: vm,
                onSubmit: { addr, alias in print("submit_\(addr)_\(alias)") },
                onCancel: { print("cancel") }
            )
        }
        .ignoresSafeArea()
    }
}
