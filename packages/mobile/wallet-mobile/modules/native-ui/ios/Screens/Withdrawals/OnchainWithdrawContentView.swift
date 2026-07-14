import SwiftUI
import UIKit

struct OnchainWithdrawRecentWallet: Identifiable, Equatable {
    let id: String
    let address: String
    /// L1 wallet provider slug ("rainbow", "manual", "unknown", …) — the row's edit identity.
    let provider: String
    let alias: String
    let imageUrl: String?
    let provenance: String
}

// MARK: - Onchain Withdraw — recipient picker + address form
//
// `.recent`: an intro "Paste or type an address" card → `.form`, the recent
// NAMED wallets list (tap → straight to amount), an "or" divider, and a
// "Connect your mobile wallet" card → the wallet picker (emitted via
// onConnectWallet).
//
// `.form`: "Paste or type an address" — a "Wallet name" field + an "Address"
// field (QR + paste affordances) + Back / Continue. NO amount (amount moves to
// the dedicated WithdrawFunds amount step) and NO network/eta rows. Continue →
// onSubmit(address, alias, provenance).
//
// `.edit`: the same form surface reached from a recent row's pencil (the
// 16pt edit-line trailing each row), prefilled and retitled "Edit wallet" with
// a Save CTA. Save → onEditWallet, back to `.recent`; it never advances to the
// amount step.
//
// Remove: each row also trails a 16pt delete-bin. Tapping it floats a
// "Remove {name}?" confirm sheet (name + address read-only); Remove →
// onDeleteWallet + a transient "Address removed successfully" card. The row
// disappears when React tombstones the contact and refreshes `recentWallets`.
struct OnchainWithdrawContentView: View {
    @ObservedObject var viewModel: OnchainWithdrawViewModel
    var onBack: (() -> Void)?
    /// (address, alias/walletName, provenance) — amount is collected on the
    /// next (WithdrawFunds) screen.
    var onSubmit: ((String, String, String) -> Void)?
    /// (originalAddress, provider, provenance, newAddress, newAlias) — Save on
    /// the per-row edit form. React rewrites the saved contact and refreshes
    /// `recentWallets`.
    var onEditWallet: ((String, String, String, String, String) -> Void)?
    /// (address, provider) — Remove on the per-row confirm sheet. React
    /// tombstones the saved contact and refreshes `recentWallets`.
    var onDeleteWallet: ((String, String) -> Void)?
    /// "Connect your mobile wallet" card tap → opens the wallet picker.
    var onConnectWallet: (() -> Void)?

    @State private var mode: Mode = .recent
    @State private var addressText: String = ""
    @State private var aliasText: String = ""
    @State private var provenance: String = "saved-recipient"
    /// The row being edited while in `.edit` — carries the original identity
    /// (provider + address) the save event targets.
    @State private var editingWallet: OnchainWithdrawRecentWallet?
    /// The row whose "Remove {name}?" sheet is up; `lastDeleteTarget` keeps the
    /// card painted through the slide-out after it clears.
    @State private var deleteTarget: OnchainWithdrawRecentWallet?
    @State private var lastDeleteTarget: OnchainWithdrawRecentWallet?
    @State private var showRemovedToast = false
    @FocusState private var focusedField: Field?

    private enum Mode {
        case recent
        case form
        case edit
    }

    private enum Field: Hashable {
        case address
        case alias
    }

    private var canSubmit: Bool {
        validateAddress(addressText) == nil
    }

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            ZStack {
                AuroraBackground()

                VStack(spacing: 0) {
                    ScreenNavBar(
                        title: navTitle,
                        onLeading: { handleLeading(animateOut: animateOut) },
                        trailing: { helpButton }
                    )
                    .padding(.horizontal, 16)

                    Group {
                        switch mode {
                        case .recent:
                            // `.recent` ("Send to an Ethereum address") and the
                            // form surfaces ("Paste or type an address" / "Edit
                            // wallet") are faces of one native view; the mode
                            // flip is wrapped in `withAnimation` (see
                            // `startNewWallet` / `startEdit` / `handleLeading`
                            // / `applyFormPrefill`). These paired
                            // horizontal-slide transitions turn that flip into a
                            // nav-style push — recent exits/enters from the
                            // leading edge, form from the trailing edge —
                            // instead of the default fade + resize, matching the
                            // push between the flow's other overlays.
                            recentView
                                .transition(.move(edge: .leading).combined(with: .opacity))
                        case .form, .edit:
                            formView(animateOut: animateOut)
                                .transition(.move(edge: .trailing).combined(with: .opacity))
                        }
                    }
                    .padding(.horizontal, 24)
                    .padding(.top, 32)
                    .padding(.bottom, 24)
                }
            }
            .contentShape(Rectangle())
            .onTapGesture { focusedField = nil }
            .floatingSheet(
                isPresented: Binding(
                    get: { deleteTarget != nil },
                    set: { if !$0 { deleteTarget = nil } }
                )
            ) {
                if let wallet = lastDeleteTarget {
                    RemoveWalletConfirmSheet(
                        wallet: wallet,
                        onCancel: { deleteTarget = nil },
                        onRemove: { confirmRemove(wallet) }
                    )
                }
            }
            .floatingSheet(isPresented: $showRemovedToast) {
                WalletRemovedToast()
            }
            .onAppear {
                // Fallback for being presented already-visible (the
                // `.onChange(visible)` below only fires on a false→true
                // transition): land in `.form` when startMode requests it.
                if viewModel.visible, viewModel.startMode == "form", mode == .recent {
                    applyFormPrefill(
                        address: viewModel.prefillAddress,
                        alias: viewModel.prefillAlias,
                        provenance: viewModel.prefillProvenance
                    )
                }
            }
        }
        .onChange(of: viewModel.visible) { visible in
            if visible {
                if viewModel.startMode == "form" {
                    // Chat-bubble entry (address + alias prefilled) or
                    // connect-mobile-wallet entry (alias = wallet name, empty
                    // address for the user to paste) → land directly in `.form`.
                    applyFormPrefill(
                        address: viewModel.prefillAddress,
                        alias: viewModel.prefillAlias,
                        provenance: viewModel.prefillProvenance
                    )
                } else {
                    resetToRecent()
                }
            }
        }
        .onChange(of: viewModel.startMode) { newMode in
            // The connect-mobile-wallet path keeps this screen mounted under the
            // picker and flips `startMode` recent → form (with `prefillAlias` =
            // the chosen wallet name) once the picker dismisses. Apply the form
            // prefill on that transition (the `.onChange(visible)` above won't
            // fire because `visible` never toggled).
            guard viewModel.visible, newMode == "form" else { return }
            applyFormPrefill(
                address: viewModel.prefillAddress,
                alias: viewModel.prefillAlias,
                provenance: viewModel.prefillProvenance
            )
        }
    }

    private var navTitle: String {
        switch mode {
        case .recent: return "Send to an\nEthereum address"
        case .form: return "Paste or type\nan address"
        case .edit: return "Edit wallet"
        }
    }

    private var helpButton: some View {
        GlassCircleButton(action: {}, accessibilityLabel: "Onchain withdrawal help") {
            Image("icon-question-line", bundle: NativeUIBundle.bundle)
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: 24, height: 24)
                .foregroundColor(.white)
        }
    }

    // MARK: - Recent / picker

    private var recentView: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(spacing: 16) {
                methodCard(
                    icon: AnyView(
                        Image("icon-eth-line", bundle: NativeUIBundle.bundle)
                            .renderingMode(.template).resizable().scaledToFit()
                            .frame(width: 24, height: 24).foregroundColor(.white)
                    ),
                    title: "Paste or type an address",
                    subtitle: "From clipboard, QR code, or type manually",
                    action: startNewWallet
                )

                if !viewModel.recentWallets.isEmpty {
                    recentWalletsCard
                }

                orDivider

                methodCard(
                    icon: AnyView(
                        Image("icon-mobile-download-line", bundle: NativeUIBundle.bundle)
                            .renderingMode(.template).resizable().scaledToFit()
                            .frame(width: 24, height: 24).foregroundColor(.white)
                    ),
                    title: "Connect your mobile wallet",
                    subtitle: "Use WalletConnect, Rainbow, or MetaMask",
                    action: { onConnectWallet?() }
                )
            }
        }
    }

    private func methodCard(
        icon: AnyView,
        title: String,
        subtitle: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                ZStack {
                    Circle().fill(AppTheme.purpleCyanGradient).frame(width: 48, height: 48)
                    icon
                }
                .shadow(color: .black.opacity(0.1), radius: 17.167)

                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                    Text(subtitle)
                        .font(.scaledSen(12, weight: .regular))
                        .foregroundColor(AppTheme.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                ChevronRight()
            }
            .padding(12)
            .frame(maxWidth: .infinity)
            .background(RoundedRectangle(cornerRadius: 12).fill(Color.white.opacity(0.05)))
        }
        .buttonStyle(ScaleButtonStyle())
    }

    private var recentWalletsCard: some View {
        VStack(spacing: 16) {
            ForEach(viewModel.recentWallets) { wallet in
                // Row body selects the wallet (→ amount step); the trailing
                // pencil → the edit form, the trailing bin → the remove sheet.
                HStack(spacing: 24) {
                    Button(action: { selectRecent(wallet) }) {
                        recentRow(wallet)
                    }
                    .buttonStyle(ScaleButtonStyle())

                    Button(action: { startEdit(wallet) }) {
                        Image("icon-edit-line", bundle: NativeUIBundle.bundle)
                            .renderingMode(.template).resizable().scaledToFit()
                            .frame(width: 16, height: 16)
                            .foregroundColor(AppTheme.secondaryText)
                            // 16pt glyph; widen only the hit area.
                            .contentShape(Rectangle().inset(by: -12))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(
                        "Edit \(wallet.alias.isEmpty ? "wallet" : wallet.alias)"
                    )

                    Button(action: { startRemove(wallet) }) {
                        Image("icon-delete-bin-line", bundle: NativeUIBundle.bundle)
                            .renderingMode(.template).resizable().scaledToFit()
                            .frame(width: 16, height: 16)
                            .foregroundColor(AppTheme.accentPink)
                            .contentShape(Rectangle().inset(by: -12))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(
                        "Remove \(wallet.alias.isEmpty ? "wallet" : wallet.alias)"
                    )
                }
            }
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 12).fill(Color.white.opacity(0.05)))
    }

    private func recentRow(_ wallet: OnchainWithdrawRecentWallet) -> some View {
        HStack(spacing: 8) {
            ZStack {
                Circle().fill(Color.white.opacity(0.03)).frame(width: 44, height: 44)
                Image("icon-wallet-line", bundle: NativeUIBundle.bundle)
                    .renderingMode(.template).resizable().scaledToFit()
                    .frame(width: 20, height: 20).foregroundColor(.white)
            }
            .shadow(color: .black.opacity(0.1), radius: 11.99)

            VStack(alignment: .leading, spacing: 4) {
                Text(wallet.alias.isEmpty ? "External Wallet" : wallet.alias)
                    .font(.scaledSen(16, weight: .medium))
                    .foregroundColor(.white)
                    .lineLimit(1)
                highlightedAddress(wallet.address, size: 12)
                    .lineLimit(1)
            }

            Spacer(minLength: 8)
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
    }

    private var orDivider: some View {
        HStack(spacing: 24) {
            Rectangle().fill(Color.white.opacity(0.1)).frame(height: 1)
            Text("or")
                .font(.scaledSen(14, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)
            Rectangle().fill(Color.white.opacity(0.1)).frame(height: 1)
        }
    }

    // MARK: - Form (frames 03 / 04)

    private func formView(animateOut: @escaping () -> Void) -> some View {
        VStack(spacing: 0) {
            VStack(spacing: 24) {
                formField(label: "Wallet name") {
                    TextField("Name the wallet", text: $aliasText)
                        .font(.scaledSen(14, weight: .medium))
                        .foregroundColor(.white)
                        .autocorrectionDisabled(true)
                        .textInputAutocapitalization(.words)
                        .submitLabel(.next)
                        .focused($focusedField, equals: .alias)
                        .onSubmit { focusedField = .address }
                        .onChange(of: aliasText) { newValue in
                            if newValue.count > 32 { aliasText = String(newValue.prefix(32)) }
                        }
                }

                formField(label: "Address") {
                    HStack(spacing: 8) {
                        TextField("Enter or paste address", text: $addressText)
                            .font(.scaledSen(14, weight: .medium))
                            .foregroundColor(.white)
                            .keyboardType(.asciiCapable)
                            .autocorrectionDisabled(true)
                            .textInputAutocapitalization(.never)
                            .focused($focusedField, equals: .address)

                        if !addressText.isEmpty {
                            Button(action: { addressText = "" }) {
                                Image(systemName: "xmark.circle.fill")
                                    .foregroundColor(.white.opacity(0.4))
                                    .font(.system(size: 16))
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Clear address")
                        }

                        // QR scan is shown in the design; an on-device scanner is not
                        // wired yet (deferred) — rendered as decoration so it
                        // isn't a dead button.
                        Image("icon-qr-scan-line", bundle: NativeUIBundle.bundle)
                            .renderingMode(.template).resizable().scaledToFit()
                            .frame(width: 24, height: 24)
                            .foregroundColor(AppTheme.secondaryText)
                            .accessibilityHidden(true)

                        Button(action: pasteAddress) {
                            Image("icon-file-copy-fill", bundle: NativeUIBundle.bundle)
                                .renderingMode(.template).resizable().scaledToFit()
                                .frame(width: 24, height: 24)
                                .foregroundColor(AppTheme.secondaryText)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Paste address from clipboard")
                    }
                }
            }

            Spacer(minLength: 24)

            HStack(spacing: 12) {
                Button(action: { goBackFromForm(animateOut: animateOut) }) {
                    Text("Back")
                        .font(.scaledSen(18, weight: .semibold, relativeTo: .headline))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 16)
                        .background(
                            Capsule()
                                .fill(Color.white.opacity(0.1))
                                .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
                        )
                }
                .buttonStyle(ScaleButtonStyle())

                Button(action: submit) {
                    Text(mode == .edit ? "Save" : "Continue")
                        .font(.scaledSen(18, weight: .semibold, relativeTo: .headline))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 16)
                        .background(AppTheme.purpleCyanGradient)
                        .clipShape(Capsule())
                }
                .buttonStyle(ScaleButtonStyle())
                .disabled(!canSubmit)
                .opacity(canSubmit ? 1 : 0.3)
                .accessibilityLabel(
                    canSubmit
                        ? (mode == .edit ? "Save" : "Continue")
                        : "\(mode == .edit ? "Save" : "Continue") disabled, enter a valid address"
                )
            }
        }
    }

    // MARK: - Actions

    private func selectRecent(_ wallet: OnchainWithdrawRecentWallet) {
        // A recent wallet is fully specified — skip the form, advance straight
        // to the amount step.
        focusedField = nil
        onSubmit?(wallet.address, wallet.alias, wallet.provenance)
    }

    private func startNewWallet() {
        addressText = ""
        aliasText = ""
        provenance = "saved-recipient"
        withAnimation(.spring(response: 0.35, dampingFraction: 0.9)) {
            mode = .form
            focusedField = .address
        }
    }

    /// Bin tap → float the "Remove {name}?" confirm sheet over the picker.
    private func startRemove(_ wallet: OnchainWithdrawRecentWallet) {
        focusedField = nil
        lastDeleteTarget = wallet
        deleteTarget = wallet
    }

    /// Remove tap on the confirm sheet. Optimistic: the success card shows
    /// immediately; React persists the removal and refreshes `recentWallets`
    /// (on the unlikely failure it alerts and leaves the row).
    private func confirmRemove(_ wallet: OnchainWithdrawRecentWallet) {
        onDeleteWallet?(wallet.address, wallet.provider)
        deleteTarget = nil
        showRemovedToast = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) {
            showRemovedToast = false
        }
    }

    /// Pencil tap → the edit form, prefilled with the row's label + address.
    private func startEdit(_ wallet: OnchainWithdrawRecentWallet) {
        editingWallet = wallet
        addressText = wallet.address
        aliasText = wallet.alias
        provenance = wallet.provenance
        withAnimation(.spring(response: 0.35, dampingFraction: 0.9)) {
            mode = .edit
            focusedField = nil
        }
    }

    /// Land directly in `.form` (connect-wallet / chat-bubble entries).
    private func applyFormPrefill(address: String, alias: String, provenance prefillProvenance: String) {
        addressText = address
        aliasText = alias
        provenance = prefillProvenance.isEmpty ? "saved-recipient" : prefillProvenance
        withAnimation(.spring(response: 0.35, dampingFraction: 0.9)) {
            mode = .form
            focusedField = address.isEmpty ? .address : nil
        }
    }

    private func submit() {
        guard canSubmit else { return }
        focusedField = nil
        let address = addressText.trimmingCharacters(in: .whitespacesAndNewlines)
        let alias = aliasText.trimmingCharacters(in: .whitespacesAndNewlines)
        if mode == .edit, let wallet = editingWallet {
            // Save the edit and pop back to the list — an edit never advances
            // to the amount step. The row updates when React refreshes the
            // `recentWallets` prop after persisting.
            onEditWallet?(wallet.address, wallet.provider, wallet.provenance, address, alias)
            editingWallet = nil
            withAnimation(.spring(response: 0.35, dampingFraction: 0.9)) {
                mode = .recent
            }
            return
        }
        onSubmit?(address, alias, provenance)
    }

    private func pasteAddress() {
        let pasted = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !pasted.isEmpty {
            addressText = pasted
        }
    }

    private func resetToRecent() {
        mode = .recent
        addressText = ""
        aliasText = ""
        provenance = "saved-recipient"
        editingWallet = nil
        deleteTarget = nil
        showRemovedToast = false
        focusedField = nil
    }

    private func handleLeading(animateOut: @escaping () -> Void) {
        // From the form: if we got here via the picker (startMode "recent") or
        // the edit form (always picker-reached), back returns to the picker;
        // otherwise (direct form entry) it pops out.
        if mode == .edit || (mode == .form && viewModel.startMode == "recent") {
            editingWallet = nil
            withAnimation(.spring(response: 0.35, dampingFraction: 0.9)) {
                mode = .recent
                focusedField = nil
            }
        } else {
            dismiss(animateOut: animateOut)
        }
    }

    private func goBackFromForm(animateOut: @escaping () -> Void) {
        handleLeading(animateOut: animateOut)
    }

    private func dismiss(animateOut: @escaping () -> Void) {
        focusedField = nil
        animateOut()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
            onBack?()
        }
    }

    private func validateAddress(_ input: String) -> String? {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("0x"), trimmed.count == 42 else { return "Invalid address" }
        guard trimmed.dropFirst(2).allSatisfy({ $0.isHexDigit }) else { return "Invalid address" }
        return nil
    }
}

/// Labeled 48pt input/value box shared by the address form and the remove sheet.
private func formField<Content: View>(
    label: String,
    @ViewBuilder content: () -> Content
) -> some View {
    VStack(alignment: .leading, spacing: 4) {
        Text(label)
            .font(.scaledSen(12, weight: .medium))
            .foregroundColor(AppTheme.secondaryText)
        content()
            .padding(12)
            .frame(height: 48)
            .frame(maxWidth: .infinity)
            .background(RoundedRectangle(cornerRadius: 12).fill(Color.white.opacity(0.05)))
    }
}

// MARK: - Remove confirm sheet + success card

/// "Remove {name}?" confirmation floated over the recents picker: bin badge,
/// the row's name + address read-only, Cancel / Remove.
struct RemoveWalletConfirmSheet: View {
    let wallet: OnchainWithdrawRecentWallet
    let onCancel: () -> Void
    let onRemove: () -> Void

    private var displayName: String {
        wallet.alias.isEmpty ? "External Wallet" : wallet.alias
    }

    var body: some View {
        VStack(spacing: 16) {
            SheetDragHandle()

            ZStack {
                Circle().fill(AppTheme.accentPink.opacity(0.1)).frame(width: 44, height: 44)
                Image("icon-delete-bin-line", bundle: NativeUIBundle.bundle)
                    .renderingMode(.template).resizable().scaledToFit()
                    .frame(width: 24, height: 24)
                    .foregroundColor(AppTheme.accentPink)
            }

            Text("Remove \(displayName)?")
                .font(.scaledSen(24, weight: .semibold))
                .foregroundStyle(AppTheme.titleTextGradient)
                .lineLimit(1)
                .minimumScaleFactor(0.6)

            VStack(spacing: 24) {
                formField(label: "Wallet name") {
                    Text(displayName)
                        .font(.scaledSen(14, weight: .medium))
                        .foregroundColor(.white)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }

                formField(label: "Address") {
                    highlightedAddress(wallet.address, size: 12)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }

            HStack(spacing: 12) {
                Button(action: onCancel) {
                    Text("Cancel")
                        .font(.scaledSen(18, weight: .semibold, relativeTo: .headline))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 16)
                        .background(
                            Capsule()
                                .fill(Color.white.opacity(0.1))
                                .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
                        )
                }
                .buttonStyle(ScaleButtonStyle())

                Button(action: onRemove) {
                    Text("Remove")
                        .font(.scaledSen(18, weight: .semibold, relativeTo: .headline))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 16)
                        .background(AppTheme.purpleCyanGradient)
                        .clipShape(Capsule())
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityLabel("Remove \(displayName)")
            }
        }
        .padding(.horizontal, 24)
        .padding(.top, 8)
        .padding(.bottom, 24)
    }
}

/// Transient confirmation card shown after a removal is confirmed.
struct WalletRemovedToast: View {
    var body: some View {
        VStack(spacing: 24) {
            Image("icon-micro-check", bundle: NativeUIBundle.bundle)
                .renderingMode(.template).resizable().scaledToFit()
                .frame(width: 48, height: 48)
                .foregroundColor(AppTheme.accentGreen)
            Text("Address removed successfully")
                .font(.scaledSen(15, weight: .medium))
                .foregroundColor(AppTheme.primaryText)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 178)
        }
        .padding(24)
        .frame(maxWidth: .infinity)
    }
}

@ViewBuilder
func highlightedAddress(_ address: String, size: CGFloat) -> some View {
    let display = compactAddress(address)
    if display.count > 8 {
        let prefix = String(display.prefix(4))
        let suffix = String(display.suffix(4))
        let middle = String(display.dropFirst(4).dropLast(4))
        (
            Text(prefix)
                .font(.system(size: size, weight: .bold, design: .monospaced))
                .foregroundColor(.white)
            + Text(middle)
                .font(.system(size: size, weight: .regular, design: .monospaced))
                .foregroundColor(AppTheme.secondaryText)
            + Text(suffix)
                .font(.system(size: size, weight: .bold, design: .monospaced))
                .foregroundColor(.white)
        )
    } else {
        Text(display)
            .font(.system(size: size, weight: .regular, design: .monospaced))
            .foregroundColor(AppTheme.secondaryText)
    }
}

func compactAddress(_ address: String) -> String {
    guard address.count > 14 else { return address }
    return "\(address.prefix(6))(…)\(address.suffix(6))"
}

// MARK: - Preview

#Preview("Recent / picker") {
    let vm = OnchainWithdrawViewModel()
    vm.visible = true
    vm.startMode = "recent"
    vm.recentWallets = [
        OnchainWithdrawRecentWallet(
            id: "1",
            address: "0x1234567890abcdef1234567890abcdef12345678",
            provider: "rainbow",
            alias: "Trezor",
            imageUrl: nil,
            provenance: "deposit-attested"
        ),
        OnchainWithdrawRecentWallet(
            id: "2",
            address: "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
            provider: "manual",
            alias: "Cold Storage",
            imageUrl: nil,
            provenance: "saved-recipient"
        ),
    ]
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        OnchainWithdrawContentView(
            viewModel: vm,
            onBack: {},
            onSubmit: { _, _, _ in },
            onEditWallet: { _, _, _, _, _ in },
            onDeleteWallet: { _, _ in },
            onConnectWallet: {}
        )
    }
}

#Preview("Form (empty)") {
    let vm = OnchainWithdrawViewModel()
    vm.visible = true
    vm.startMode = "form"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        OnchainWithdrawContentView(
            viewModel: vm,
            onBack: {},
            onSubmit: { _, _, _ in },
            onEditWallet: { _, _, _, _, _ in },
            onDeleteWallet: { _, _ in },
            onConnectWallet: {}
        )
    }
}

#Preview("Remove confirm sheet") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        Color.black.opacity(0.6).ignoresSafeArea()
        VStack {
            Spacer()
            RemoveWalletConfirmSheet(
                wallet: OnchainWithdrawRecentWallet(
                    id: "1",
                    address: "0x4a88F2C9339cD4Fc3e4A0E5C9C43F2C9339cbE3d",
                    provider: "rainbow",
                    alias: "Rainbow",
                    imageUrl: nil,
                    provenance: "deposit-attested"
                ),
                onCancel: {},
                onRemove: {}
            )
            .background(AppTheme.sheetSurface)
            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
            .padding(.horizontal, 12)
            .padding(.bottom, 12)
        }
    }
    .colorScheme(.dark)
}

#Preview("Removed toast") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        Color.black.opacity(0.6).ignoresSafeArea()
        VStack {
            Spacer()
            WalletRemovedToast()
                .background(AppTheme.sheetSurface)
                .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                .padding(.horizontal, 12)
                .padding(.bottom, 12)
        }
    }
    .colorScheme(.dark)
}
