import SwiftUI

struct AddFundsSectionView: View {
    var body: some View {
        VStack(spacing: 12) {
            Image("gem-illustration", bundle: NativeUIBundle.bundle)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(width: 77, height: 80)

            // Title with white-to-gray gradient (from Figma)
            TitleGradientText(
                text: "Add funds to get started",
                font: .system(size: 20, weight: .semibold)
            )

            Text("This should be an explanation on the steps to add funds")
                .font(.system(size: 15, weight: .regular))
                .foregroundColor(AppTheme.secondaryText)
                .multilineTextAlignment(.center)
                .lineSpacing(3)
                .frame(width: 244)
        }
    }
}
