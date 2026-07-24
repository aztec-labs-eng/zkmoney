import SwiftUI

/// Persistent cross-tab migration toast — a dark glassy capsule pinned below the
/// top safe-area inset (never absolute y=0). Working / signing / finishing states
/// are passive; only "confirm" is tappable and fires `onContinue`. Not dismissible.
struct MigrationToastView: View {
    @ObservedObject var viewModel: MigrationToastViewModel
    var onContinue: () -> Void = {}

    var body: some View {
        GeometryReader { geo in
            VStack(spacing: 0) {
                if viewModel.visible {
                    MigrationToastPill(
                        state: viewModel.state,
                        label: viewModel.resolvedLabel,
                        detail: viewModel.detail,
                        onContinue: onContinue
                    )
                    .padding(.top, max(geo.safeAreaInsets.top, 8) + 4)
                    .transition(.move(edge: .top).combined(with: .opacity))
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity)
            .animation(.easeInOut(duration: 0.2), value: viewModel.visible)
        }
        .ignoresSafeArea(.container, edges: .top)
    }
}

/// The capsule itself, stateless — split out so previews can contrast states side by side.
struct MigrationToastPill: View {
    let state: String
    let label: String
    var detail: String = ""
    var onContinue: () -> Void = {}

    private var isTappable: Bool { state == "confirm" }

    var body: some View {
        if isTappable {
            Button(action: onContinue) { content }
                .buttonStyle(MigrationToastPressStyle())
                .accessibilityAddTraits(.isButton)
        } else {
            content
        }
    }

    private var content: some View {
        HStack(spacing: 8) {
            leadingSlot
            VStack(alignment: .leading, spacing: 1) {
                Text(label)
                    .font(.appBodyMedium)
                    .foregroundColor(.white)
                if !detail.isEmpty {
                    Text(detail)
                        .font(.appCaptionMedium)
                        .foregroundColor(AppTheme.secondaryText)
                }
            }
            if isTappable {
                Image(systemName: "chevron.right.circle.fill")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(.white)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .modifier(LiquidGlassCapsuleModifier(
            fallbackColor: Color.black.opacity(0.6),
            tintColor: .black,
            tintOpacity: 0.35,
            shadowColor: Color.black.opacity(0.25),
            shadowRadius: 12
        ))
    }

    @ViewBuilder
    private var leadingSlot: some View {
        switch state {
        case "signing":
            Image(systemName: "key.fill")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)
        case "confirm":
            EmptyView()
        default: // working / finishing
            ProgressView()
                .tint(.white)
                .scaleEffect(0.8)
        }
    }
}

private struct MigrationToastPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

// MARK: - Previews

private func toastPreview(state: String, detail: String = "") -> some View {
    let vm = MigrationToastViewModel()
    vm.visible = true
    vm.state = state
    vm.detail = detail
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        MigrationToastView(viewModel: vm)
    }
}

#Preview("Working") { toastPreview(state: "working", detail: "Keep the app open") }

#Preview("Signing") { toastPreview(state: "signing") }

#Preview("Confirm") { toastPreview(state: "confirm") }

#Preview("Finishing") { toastPreview(state: "finishing") }

#Preview("Tappable vs passive") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(spacing: 12) {
            MigrationToastPill(state: "working", label: "Upgrading your account…")
            MigrationToastPill(state: "signing", label: "Confirm in Passwords…")
            MigrationToastPill(state: "confirm", label: "Confirm to finish")
            MigrationToastPill(state: "finishing", label: "Finishing up — safe to leave")
        }
    }
}

// Simulates a Dynamic Island inset (59pt) to check the pill clears it.
#Preview("Notch inset demo") {
    ZStack(alignment: .top) {
        AppTheme.backgroundGradient.ignoresSafeArea()
        Capsule().fill(Color.black).frame(width: 125, height: 37).padding(.top, 11)
        MigrationToastPill(state: "working", label: "Upgrading your account…")
            .padding(.top, 63)
    }
}
