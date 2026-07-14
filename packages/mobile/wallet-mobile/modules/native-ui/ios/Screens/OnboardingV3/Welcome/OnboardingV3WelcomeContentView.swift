import SwiftUI

/// New-onboarding welcome screen (Figma 6987:10917 — welcome; 7434:2461 —
/// create-account explainer sheet; 6986:10565 — progress sheet; log-in flow
/// 6987:10671). Drives the single "Get started" button: React opens the
/// account picker when `savedUsertags` is non-empty (log back in) and shows
/// the create-account explainer sheet otherwise. `phase != .idle` dims the
/// screen and presents a dark bottom sheet — the account picker for
/// `.chooseAccount`, the explainer sheet for `.introCreate` / `.creatingAccount`
/// (the iOS passkey system sheet renders on top of it during creation), and
/// the progress sheet for `.preparingWallet` / `.loggingIn`. The usertag is no
/// longer shown on the welcome screen itself — it lives in the sheets instead.
///
/// On iOS 26.4+ the create flow presents a COMBINED system sheet (platform
/// passkey + security key); when the user picks a security key, React raises
/// `showSecurityKeyWarning` post-detect (front-core's `onSecurityKeyDetected`)
/// and this view overlays the no-backup acknowledgement sheet before any
/// on-chain deploy.
struct OnboardingV3WelcomeContentView: View {
    @ObservedObject var viewModel: OnboardingV3WelcomeViewModel
    var onLetsGo: (() -> Void)?
    var onCreateAccount: (() -> Void)?
    var onJoinWaitlist: (() -> Void)?
    var onLogIn: (() -> Void)?
    var onSelectAccount: ((String) -> Void)?
    var onTypeTagManually: (() -> Void)?
    var onSubmitTag: ((String) -> Void)?
    var onClaimTag: (() -> Void)?
    var onDismissAccountPicker: (() -> Void)?
    var onShowAllPasskeys: (() -> Void)?
    var onSecurityKeyWarningAck: (() -> Void)?
    var onSecurityKeyWarningDecline: (() -> Void)?

    private var isBusy: Bool {
        switch viewModel.phase {
        case .introCreate, .creatingAccount, .preparingWallet, .registeringTag, .loggingIn:
            return true
        case .idle, .chooseAccount, .typeTag, .noAccountFound:
            return false
        }
    }

    /// Backdrop tap dismisses the interactive sheets (account picker,
    /// create-account explainer, manual-tag entry, no-account-found); the
    /// in-flight sheets ignore it.
    private var backdropIsDismissible: Bool {
        switch viewModel.phase {
        case .chooseAccount, .introCreate, .typeTag, .noAccountFound:
            return true
        case .idle, .creatingAccount, .preparingWallet, .registeringTag, .loggingIn:
            return false
        }
    }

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
                    if viewModel.variant == .waitlist {
                        Text("JOIN THE WAITLIST TO GET EARLY ACCESS")
                            .font(.scaledSen(38, weight: .bold, relativeTo: .largeTitle))
                            .tracking(-0.95)
                            .foregroundStyle(titleGradient)
                            .multilineTextAlignment(.center)
                            .lineSpacing(2)
                            .fixedSize(horizontal: false, vertical: true)
                    } else {
                        Text("YOU'RE ONE OF THE FIRST USERS!")
                            .font(.scaledSen(48, weight: .bold, relativeTo: .largeTitle))
                            .tracking(-1.2)
                            .foregroundStyle(titleGradient)
                            .multilineTextAlignment(.center)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    Image("onboarding-v3-tag-lock", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(width: 268)
                }

                Spacer(minLength: 0)

                if viewModel.variant == .waitlist {
                    VStack(spacing: 24) {
                        PrimaryGradientButton(
                            title: "Join waitlist",
                            trailingAsset: "onboarding-v3-icon-share-box"
                        ) { onJoinWaitlist?() }

                        Button(action: { onLogIn?() }) {
                            (Text("I already have an account ")
                                .font(.scaledSen(12, weight: .regular, relativeTo: .footnote))
                                .foregroundColor(AppTheme.secondaryText)
                                + Text("Log in")
                                    .font(.scaledSen(12, weight: .bold, relativeTo: .footnote))
                                    .foregroundColor(.white))
                        }
                        .buttonStyle(.plain)
                        .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .frame(width: 354)
                } else {
                    PrimaryGradientButton(
                        title: "Get started",
                        trailingIcon: "arrow.right",
                        isLoading: isBusy
                    ) { onLetsGo?() }
                        .frame(width: 354)
                }
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 32)

            if viewModel.phase != .idle {
                Color.black.opacity(0.75)
                    .ignoresSafeArea()
                    .transition(.opacity)
                    .onTapGesture {
                        if backdropIsDismissible { onDismissAccountPicker?() }
                    }

                VStack {
                    Spacer()
                    switch viewModel.phase {
                    case .chooseAccount:
                        OnboardingV3AccountPickerSheet(
                            usertags: viewModel.savedUsertags,
                            onSelect: { onSelectAccount?($0) },
                            onTypeTagManually: { onTypeTagManually?() },
                            onShowAllPasskeys: { onShowAllPasskeys?() }
                        )
                        .padding(.horizontal, 24)
                        .padding(.bottom, 32)
                    case .introCreate, .creatingAccount:
                        OnboardingV3IntroSheet(
                            usertag: viewModel.usertag,
                            isCreating: viewModel.phase == .creatingAccount,
                            onCreateAccount: { onCreateAccount?() }
                        )
                        .padding(.horizontal, 24)
                        .padding(.bottom, 32)
                    case .typeTag:
                        OnboardingV3TypeTagSheet(
                            onContinue: { onSubmitTag?($0) },
                            onShowAllPasskeys: { onShowAllPasskeys?() }
                        )
                        .padding(.horizontal, 24)
                        .padding(.bottom, 32)
                    case .noAccountFound:
                        OnboardingV3NoAccountFoundSheet(
                            onClaimTag: { onClaimTag?() }
                        )
                        .padding(.horizontal, 24)
                        .padding(.bottom, 32)
                    default:
                        OnboardingV3ProgressSheet(
                            phase: viewModel.phase,
                            usertag: viewModel.usertag,
                            loginUsertag: viewModel.loginUsertag
                        )
                        .padding(.horizontal, 24)
                        .padding(.bottom, 32)
                    }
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

            // Post-detect no-backup warning: React (front-core's
            // `onSecurityKeyDetected`) raises `showSecurityKeyWarning` AFTER a create
            // resolves to a security key and BEFORE the on-chain deploy. Ack proceeds
            // to commit; cancel/backdrop aborts (only an orphan passkey remains).
            // Overlays the progress sheet, so it is NOT gated on `phase == .idle`.
            if viewModel.showSecurityKeyWarning {
                Color.black.opacity(0.85)
                    .ignoresSafeArea()
                    .transition(.opacity)
                    .onTapGesture { onSecurityKeyWarningDecline?() }

                VStack {
                    Spacer()
                    SecurityKeyWarningSheet(
                        onContinue: { onSecurityKeyWarningAck?() },
                        onCancel: { onSecurityKeyWarningDecline?() }
                    )
                    .padding(.horizontal, 24)
                    .padding(.bottom, 32)
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.easeInOut(duration: 0.25), value: viewModel.phase)
        .animation(.easeInOut(duration: 0.25), value: viewModel.showSecurityKeyWarning)
        .colorScheme(.dark)
    }
}

// MARK: - Figma glyph

/// Renders a Figma-exported vector glyph from the native-ui asset catalog as a
/// tintable template image at a fixed square size. Used instead of SF Symbols
/// so the onboarding sheets carry the exact icons from the design.
private func onboardingV3Icon(_ name: String, size: CGFloat, color: Color) -> some View {
    Image(name, bundle: NativeUIBundle.bundle)
        .renderingMode(.template)
        .resizable()
        .scaledToFit()
        .frame(width: size, height: size)
        .foregroundColor(color)
}

// MARK: - Progress bottom sheet

private struct OnboardingV3ProgressSheet: View {
    let phase: OnboardingV3Phase
    /// Creation tag — appended as a second title line during `.preparingWallet`
    /// ("You're almost in\n@<tag>"). This is the welcome VM's freshly-generated
    /// tag, only meaningful while creating.
    var usertag: String = ""
    /// Log-in tag — appended during `.loggingIn` when known (a picked saved
    /// account or a manually-typed tag); empty for the show-all-passkeys path.
    var loginUsertag: String = ""

    private enum RowState {
        case pending
        case active
        case done
    }

    /// The tag to append under "You're almost in", per phase. Empty hides the
    /// second line (e.g. show-all-passkeys log-in, where the tag isn't known yet).
    private var displayedUsertag: String {
        switch phase {
        case .preparingWallet, .registeringTag: return usertag
        case .loggingIn: return loginUsertag
        default: return ""
        }
    }

    /// Duration-expectation copy shown under the rows while a minutes-long step
    /// is in flight. Empty for the fast phases, which need no reassurance.
    private var waitNote: String {
        phase == .registeringTag
            ? "This can take a couple of minutes. Keep the app open."
            : ""
    }

    private let titleGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    private var rows: [(label: String, state: RowState)] {
        switch phase {
        case .loggingIn:
            return [("Account found", .done), ("Preparing your wallet", .active)]
        case .registeringTag:
            return [("Account created", .done), ("Registering your tag on-chain", .active)]
        default:
            return [("Account created", .done), ("Preparing your wallet", .active)]
        }
    }

    var body: some View {
        SheetSurface {
            VStack(spacing: 24) {
                VStack(spacing: 12) {
                    ZStack {
                        Circle()
                            .fill(AppTheme.purpleCyanGradient)
                            .frame(width: 64, height: 64)
                        onboardingV3Icon("onboarding-v3-icon-key", size: 30, color: .white)
                    }

                    VStack(spacing: 2) {
                        Text("You're almost in")
                            .tracking(0.3)
                        if !displayedUsertag.isEmpty {
                            Text("@\(displayedUsertag)")
                                .tracking(0.3)
                        }
                    }
                    .font(.scaledSen(24, weight: .bold, relativeTo: .title2))
                    .foregroundStyle(titleGradient)
                    .multilineTextAlignment(.center)
                }

                VStack(spacing: 8) {
                    ForEach(rows.indices, id: \.self) { i in
                        row(label: rows[i].label, state: rows[i].state)
                    }
                }

                if !waitNote.isEmpty {
                    Text(waitNote)
                        .font(.scaledSen(12, weight: .regular, relativeTo: .footnote))
                        .foregroundColor(AppTheme.secondaryText)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(24)
        }
    }

    private func row(label: String, state: RowState) -> some View {
        HStack {
            Text(label)
                .font(.scaledSen(16, weight: .medium, relativeTo: .body))
                .foregroundColor(
                    state == .done
                        ? Color(hex: "#56E79D")
                        : Color.white.opacity(state == .pending ? 0.5 : 1)
                )

            Spacer(minLength: 0)

            switch state {
            case .done:
                onboardingV3Icon(
                    "onboarding-v3-icon-shield-check",
                    size: 20,
                    color: Color(hex: "#56E79D")
                )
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

// MARK: - Account picker bottom sheet

/// "Pick an account to continue" sheet (Figma 6987:10671) — one row per usertag saved
/// in the synced Keychain passkey-identity map, newest first. Below them an
/// "or" divider precedes a "Type @tag manually" row (for accounts not in the
/// map), and the footer ("Show passkeys") is the last-resort escape hatch: it
/// triggers a login with no credential constraint, so the iOS passkey sheet
/// lists every passkey registered to the app.
private struct OnboardingV3AccountPickerSheet: View {
    let usertags: [String]
    let onSelect: (String) -> Void
    let onTypeTagManually: () -> Void
    let onShowAllPasskeys: () -> Void

    private let tagGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    // Natural height of the tag rows and of the fixed chrome (header + footer),
    // measured live so the list hugs its content yet caps before the sheet's top
    // would leave the screen.
    @State private var listContentHeight: CGFloat = 0
    @State private var chromeHeight: CGFloat = 0

    var body: some View {
        SheetSurface {
            VStack(spacing: 24) {
                VStack(spacing: 12) {
                    ZStack {
                        Circle()
                            .fill(AppTheme.purpleCyanGradient)
                            .frame(width: 64, height: 64)
                        onboardingV3Icon("onboarding-v3-icon-user-search", size: 30, color: .white)
                    }

                    Text("Pick an account to continue")
                        .font(.scaledSen(24, weight: .bold, relativeTo: .title2))
                        .tracking(0.3)
                        .foregroundStyle(tagGradient)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .background(measureHeight(OnboardingV3ChromeHeightKey.self))

                // Only the saved-account list scrolls. It hugs its content until the
                // sheet would grow past the screen top, then caps — so the header and
                // the footer (manual entry, passkey recovery) stay reachable regardless.
                ScrollView(.vertical, showsIndicators: true) {
                    VStack(spacing: 8) {
                        ForEach(usertags, id: \.self) { tag in
                            pickerRow(action: { onSelect(tag) }) {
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
                            }
                        }
                    }
                    .background(measureHeight(OnboardingV3ListContentHeightKey.self))
                }
                .frame(height: listHeight)

                VStack(spacing: 8) {
                    orDivider

                    pickerRow(action: onTypeTagManually) {
                        Text("Type @tag manually")
                            .font(.scaledSen(18, weight: .medium, relativeTo: .body))
                            .tracking(0.3)
                            .foregroundStyle(tagGradient)
                    }

                    Button(action: onShowAllPasskeys) {
                        (Text("Can't find your account? ")
                            .font(.scaledSen(12, weight: .regular, relativeTo: .footnote))
                            .foregroundColor(AppTheme.secondaryText)
                            + Text("Show passkeys")
                                .font(.scaledSen(12, weight: .bold, relativeTo: .footnote))
                                .foregroundColor(.white))
                    }
                    .buttonStyle(.plain)
                    .frame(maxWidth: .infinity, minHeight: 44)
                }
                .background(measureHeight(OnboardingV3ChromeHeightKey.self))
            }
            .padding(24)
        }
        .onPreferenceChange(OnboardingV3ListContentHeightKey.self) { if $0 > 0 { listContentHeight = $0 } }
        .onPreferenceChange(OnboardingV3ChromeHeightKey.self) { if $0 > 0 { chromeHeight = $0 } }
    }

    /// Tag-list height: hug the rows until the sheet would reach the screen top,
    /// then cap so only the list scrolls. Falls back to the cap until measured.
    private var listHeight: CGFloat {
        listContentHeight > 0 ? min(listContentHeight, listCap) : listCap
    }

    /// Largest list height that keeps header + list + footer within the space
    /// between the safe-area top and the sheet's bottom inset.
    private var listCap: CGFloat {
        // Sheet padding (24 top + bottom) plus the two 24pt VStack gaps flanking the list.
        let verticalChrome: CGFloat = 24 * 2 + 24 * 2
        // Sheet sits 32pt above the safe-area bottom (call-site bottom padding).
        let available = UIScreen.main.bounds.height - safeAreaTop - safeAreaBottom - 32
        return max(140, available - chromeHeight - verticalChrome)
    }

    private var safeAreaTop: CGFloat { Self.safeAreaInset(\.top, fallback: 47) }
    private var safeAreaBottom: CGFloat { Self.safeAreaInset(\.bottom, fallback: 34) }

    private static func safeAreaInset(_ kp: KeyPath<UIEdgeInsets, CGFloat>, fallback: CGFloat) -> CGFloat {
        guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
              let window = scene.windows.first else { return fallback }
        return window.safeAreaInsets[keyPath: kp]
    }

    private func measureHeight<K: PreferenceKey>(_ key: K.Type) -> some View where K.Value == CGFloat {
        GeometryReader { proxy in
            Color.clear.preference(key: key, value: proxy.size.height)
        }
    }

    /// A tappable list row: leading content + trailing chevron, on the standard
    /// translucent card surface.
    private func pickerRow<Content: View>(
        action: @escaping () -> Void,
        @ViewBuilder content: () -> Content
    ) -> some View {
        Button(action: action) {
            HStack {
                content()
                Spacer(minLength: 0)
                // Chevron is tall + narrow (≈5×8), so it's sized by height
                // rather than the square-frame helper used for other glyphs.
                Image("onboarding-v3-icon-chevron-right", bundle: NativeUIBundle.bundle)
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 6, height: 10)
                    .foregroundColor(AppTheme.secondaryText)
            }
            .padding(12)
            .frame(minHeight: 48)
            .background(Color.white.opacity(0.05))
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
    }

    private var orDivider: some View {
        HStack(spacing: 24) {
            line
            Text("or")
                .font(.scaledSen(14, weight: .medium, relativeTo: .footnote))
                .foregroundColor(AppTheme.secondaryText)
            line
        }
        .frame(maxWidth: .infinity)
    }

    private var line: some View {
        Rectangle()
            .fill(Color.white.opacity(0.1))
            .frame(height: 1)
    }
}

private struct OnboardingV3ListContentHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// Header and footer both report here; summed so `chromeHeight` is the fixed,
/// non-scrolling height flanking the tag list.
private struct OnboardingV3ChromeHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value += nextValue() }
}

// MARK: - Create-account explainer bottom sheet

/// "Welcome @<tag>" sheet (Figma 7434:2461) shown after "Get started" on a
/// fresh install, BEFORE the iOS passkey system sheet — it explains what the
/// system sheet is about to do (passkey + iCloud backup). Its "Create account"
/// button starts the real creation flow; once that's in flight (`isCreating`)
/// the button shows a spinner while the system sheet comes up on top.
private struct OnboardingV3IntroSheet: View {
    let usertag: String
    let isCreating: Bool
    let onCreateAccount: () -> Void

    private let titleGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    var body: some View {
        SheetSurface {
            VStack(spacing: 24) {
                VStack(spacing: 12) {
                    ZStack {
                        Circle()
                            .fill(AppTheme.purpleCyanGradient)
                            .frame(width: 64, height: 64)
                        onboardingV3Icon("onboarding-v3-icon-user-follow", size: 30, color: .white)
                    }

                    Text("Welcome\n@\(usertag)")
                        .font(.scaledSen(24, weight: .bold, relativeTo: .title2))
                        .tracking(0.3)
                        .foregroundStyle(titleGradient)
                        .multilineTextAlignment(.center)
                }

                VStack(spacing: 16) {
                    infoRow(
                        icon: "onboarding-v3-icon-key",
                        text: "Create your account with passkeys."
                    )
                    infoRow(
                        icon: "onboarding-v3-icon-install",
                        text: "Backed up automatically via iCloud. Nothing to write down or remember."
                    )
                }
                .padding(12)
                .frame(maxWidth: .infinity)
                .background(Color.white.opacity(0.05))
                .clipShape(RoundedRectangle(cornerRadius: 12))

                PrimaryGradientButton(
                    title: "Create account",
                    isLoading: isCreating
                ) { onCreateAccount() }
            }
            .padding(24)
        }
    }

    private func infoRow(icon: String, text: String) -> some View {
        HStack(spacing: 12) {
            onboardingV3Icon(icon, size: 20, color: .white)

            Text(text)
                .font(.scaledSen(12, weight: .medium, relativeTo: .footnote))
                .foregroundColor(AppTheme.primaryText)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 4)
    }
}

// MARK: - Manual @tag entry bottom sheet

/// "Search account by typing your @tag" sheet (Figma 7434:3744) — manual
/// log-in for an account missing from the saved picker list. The "@" prefix and
/// ".zk.money" suffix are fixed affixes, so only the tag itself is typed;
/// "Continue" stays disabled until something is entered. The actual passkey
/// lookup for the typed tag is stubbed in React for now.
private struct OnboardingV3TypeTagSheet: View {
    let onContinue: (String) -> Void
    let onShowAllPasskeys: () -> Void

    @State private var tag: String = ""
    @FocusState private var fieldFocused: Bool

    private let titleGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    private var trimmedTag: String {
        var t = tag.trimmingCharacters(in: .whitespacesAndNewlines)
        // Tolerate a leading "@" the user types despite the fixed prefix.
        if t.hasPrefix("@") { t.removeFirst() }
        return t
    }

    var body: some View {
        SheetSurface {
            VStack(spacing: 24) {
                VStack(spacing: 12) {
                    ZStack {
                        Circle()
                            .fill(AppTheme.purpleCyanGradient)
                            .frame(width: 64, height: 64)
                        onboardingV3Icon("onboarding-v3-icon-user-search", size: 30, color: .white)
                    }

                    Text("Search account by typing your @tag")
                        .font(.scaledSen(24, weight: .bold, relativeTo: .title2))
                        .tracking(0.3)
                        .foregroundStyle(titleGradient)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: 250)
                }

                VStack(alignment: .leading, spacing: 4) {
                    Text("Your tag")
                        .font(.scaledSen(12, weight: .medium, relativeTo: .footnote))
                        .foregroundColor(AppTheme.secondaryText)

                    HStack(spacing: 0) {
                        Text("@")
                            .foregroundColor(AppTheme.primaryText)
                        TextField("tag", text: $tag)
                            .focused($fieldFocused)
                            .foregroundColor(AppTheme.primaryText)
                            .tint(AppTheme.primaryText)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .submitLabel(.go)
                            .onSubmit(submit)
                        Spacer(minLength: 4)
                        Text(".zk.money")
                            .foregroundColor(AppTheme.secondaryText)
                    }
                    .font(.scaledSen(14, weight: .medium, relativeTo: .footnote))
                    .padding(12)
                    .frame(maxWidth: .infinity)
                    .background(Color.white.opacity(0.05))
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                }

                PrimaryGradientButton(
                    title: "Continue",
                    isDisabled: trimmedTag.isEmpty
                ) { submit() }

                Button(action: onShowAllPasskeys) {
                    (Text("Can't find your account? ")
                        .font(.scaledSen(12, weight: .regular, relativeTo: .footnote))
                        .foregroundColor(AppTheme.secondaryText)
                        + Text("Show passkeys")
                            .font(.scaledSen(12, weight: .bold, relativeTo: .footnote))
                            .foregroundColor(.white))
                }
                .buttonStyle(.plain)
                .frame(maxWidth: .infinity, minHeight: 44)
            }
            .padding(24)
        }
        // Delay focus past the sheet's present transition (0.25s) — requesting
        // it mid-animation drops the request and the keyboard never raises.
        // Same workaround as EditTagSheet / AddContactSheet / AddressEntrySheet.
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { fieldFocused = true }
        }
    }

    private func submit() {
        let t = trimmedTag
        guard !t.isEmpty else { return }
        onContinue(t)
    }
}

// MARK: - No-account-found bottom sheet

/// "No account found" sheet (Figma 7434:4027) — shown when a manually-typed
/// @tag has no passkey on this device. "Claim your tag" starts account creation.
private struct OnboardingV3NoAccountFoundSheet: View {
    let onClaimTag: () -> Void

    private let titleGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    var body: some View {
        SheetSurface {
            VStack(spacing: 24) {
                VStack(spacing: 12) {
                    ZStack {
                        Circle()
                            .fill(AppTheme.purpleCyanGradient)
                            .frame(width: 64, height: 64)
                        onboardingV3Icon("onboarding-v3-icon-user-shared", size: 30, color: .white)
                    }

                    Text("No account found")
                        .font(.scaledSen(24, weight: .bold, relativeTo: .title2))
                        .tracking(0.3)
                        .foregroundStyle(titleGradient)
                        .multilineTextAlignment(.center)

                    Text("We couldn't find a saved account on this device.")
                        .font(.scaledSen(16, weight: .regular, relativeTo: .body))
                        .foregroundColor(AppTheme.secondaryText)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }

                PrimaryGradientButton(
                    title: "Claim your tag",
                    trailingAsset: "onboarding-v3-icon-share-box"
                ) { onClaimTag() }
            }
            .padding(24)
        }
    }
}

// MARK: - Security-key device-bound warning sheet

/// Acknowledgement-gated warning shown before committing a security-key-rooted
/// wallet: the key is the ONLY key (no iCloud backup), so losing it loses the
/// funds. The user must explicitly tap "I understand, continue" to proceed —
/// tapping the backdrop or "Cancel" aborts.
private struct SecurityKeyWarningSheet: View {
    let onContinue: () -> Void
    let onCancel: () -> Void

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
                    Image(systemName: "exclamationmark.shield.fill")
                        .font(.system(size: 26, weight: .medium))
                        .foregroundColor(.white)
                }

                Text("Your security key is the only key")
                    .font(.scaledSen(24, weight: .bold, relativeTo: .title2))
                    .tracking(0.3)
                    .foregroundColor(.white)
                    .multilineTextAlignment(.center)

                Text(
                    "There is no backup and no way to recover this wallet without your security key. If you lose it, these funds are gone forever."
                )
                .font(.scaledSen(14, weight: .regular, relativeTo: .footnote))
                .foregroundColor(AppTheme.secondaryText)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            }

            VStack(spacing: 8) {
                PrimaryGradientButton(title: "I understand, continue") { onContinue() }

                Button(action: onCancel) {
                    Text("Cancel")
                        .font(.scaledSen(16, weight: .medium, relativeTo: .body))
                        .foregroundColor(AppTheme.secondaryText)
                }
                .buttonStyle(.plain)
                .frame(maxWidth: .infinity, minHeight: 44)
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(Color(hex: "#212121"))
        .clipShape(RoundedRectangle(cornerRadius: 24))
        .shadow(color: Color.black.opacity(0.25), radius: 50, x: 0, y: 4)
    }
}

// MARK: - Previews

#Preview("Idle") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onLetsGo: { print("lets_go") }
    )
}

#Preview("Waitlist") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.variant = .waitlist
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onJoinWaitlist: { print("join_waitlist") },
        onLogIn: { print("log_in") }
    )
}

#Preview("Waitlist — log in (manual tag)") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.variant = .waitlist
    vm.phase = .typeTag
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onSubmitTag: { print("submit \($0)") },
        onDismissAccountPicker: { print("dismiss") },
        onShowAllPasskeys: { print("show all passkeys") }
    )
}

#Preview("Intro explainer") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.phase = .introCreate
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onCreateAccount: { print("create_account") },
        onDismissAccountPicker: { print("dismiss") }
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

#Preview("Registering tag") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.phase = .registeringTag
    return OnboardingV3WelcomeContentView(viewModel: vm)
}

#Preview("Error") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.errorMessage = "Account creation failed"
    return OnboardingV3WelcomeContentView(viewModel: vm)
}

#Preview("Saved accounts") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.savedUsertags = ["honktheg00se", "cyphergirl", "test1"]
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onLetsGo: { print("lets_go") }
    )
}

#Preview("Choose account") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.savedUsertags = ["honktheg00se", "cyphergirl", "test1"]
    vm.phase = .chooseAccount
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onSelectAccount: { print("select \($0)") },
        onTypeTagManually: { print("type tag manually") },
        onDismissAccountPicker: { print("dismiss") },
        onShowAllPasskeys: { print("show all passkeys") }
    )
}

#Preview("Choose account (many)") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.savedUsertags = (1...12).map { "savedaccount\($0)" }
    vm.phase = .chooseAccount
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onSelectAccount: { print("select \($0)") },
        onTypeTagManually: { print("type tag manually") },
        onDismissAccountPicker: { print("dismiss") },
        onShowAllPasskeys: { print("show all passkeys") }
    )
}

#Preview("Logging in") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.loginUsertag = "honktheg00se"
    vm.savedUsertags = ["honktheg00se"]
    vm.phase = .loggingIn
    return OnboardingV3WelcomeContentView(viewModel: vm)
}

#Preview("Type tag manually") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.savedUsertags = ["honktheg00se", "cyphergirl"]
    vm.phase = .typeTag
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onSubmitTag: { print("submit \($0)") },
        onDismissAccountPicker: { print("dismiss") },
        onShowAllPasskeys: { print("show all passkeys") }
    )
}

#Preview("No account found") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.phase = .noAccountFound
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onClaimTag: { print("claim tag") },
        onDismissAccountPicker: { print("dismiss") }
    )
}

#Preview("Security-key warning") {
    ZStack {
        PurpleBlueGradientBackground()
        Color.black.opacity(0.85).ignoresSafeArea()
        VStack {
            Spacer()
            SecurityKeyWarningSheet(onContinue: { print("continue") }, onCancel: { print("cancel") })
                .padding(.horizontal, 24)
                .padding(.bottom, 32)
        }
    }
    .colorScheme(.dark)
}

#Preview("Security-key warning (post-detect, over progress)") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.phase = .creatingAccount
    vm.showSecurityKeyWarning = true
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onSecurityKeyWarningAck: { print("ack") },
        onSecurityKeyWarningDecline: { print("decline") }
    )
}
