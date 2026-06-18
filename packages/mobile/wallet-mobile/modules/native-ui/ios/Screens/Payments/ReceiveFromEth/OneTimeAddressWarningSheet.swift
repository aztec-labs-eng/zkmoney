import SwiftUI

/// First-tap warning sheet for the Receive-from-an-Ethereum-address flow
/// (Figma node 7458:8078). Presented over Screen A the first time the user taps
/// Copy / Share / Connect, reminding them the address is single-use before the
/// action proceeds.
///
/// This is the *content only* — the host presents it via `.floatingSheet`, which
/// draws the `sheetSurface` card + scrim + swipe-to-dismiss. The content hugs its
/// height and must not paint its own full-bleed background; it draws only its own
/// floating drag handle (matching `SheetSurface`).
struct OneTimeAddressWarningSheet: View {
    var onGotIt: (() -> Void)?

    var body: some View {
        VStack(spacing: 24) {
            VStack(spacing: 12) {
                Image("icon-alert-line", bundle: NativeUIBundle.bundle)
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 32, height: 32)
                    .foregroundColor(.white)
                    .frame(width: 64, height: 64)
                    .background(AppTheme.purpleCyanGradient)
                    .clipShape(Circle())

                Text("This is a unique\none-time address")
                    .font(.scaledSen(24, weight: .bold))
                    .tracking(0.3)
                    .foregroundStyle(AppTheme.titleTextGradient)
                    .multilineTextAlignment(.center)
            }

            OneTimeAddressInfoCard()

            Button(action: { onGotIt?() }) {
                Text("Got it!")
                    .font(.scaledSen(16, weight: .semibold))
                    .foregroundColor(.white)
                    .padding(.horizontal, 58)
                    .padding(.vertical, 12)
                    .background(AppTheme.purpleCyanGradient)
                    .clipShape(Capsule())
            }
            .buttonStyle(ScaleButtonStyle())
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .overlay(alignment: .top) {
            Capsule()
                .fill(Color.white.opacity(0.3))
                .frame(width: 64, height: 4)
                .padding(.top, 8)
        }
    }
}

// MARK: - Preview

#Preview("Warning sheet") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack {
            Spacer()
            OneTimeAddressWarningSheet(onGotIt: {})
                .background(AppTheme.sheetSurface)
                .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
                .padding(.horizontal, 12)
                .padding(.bottom, 12)
        }
    }
    .colorScheme(.dark)
}
