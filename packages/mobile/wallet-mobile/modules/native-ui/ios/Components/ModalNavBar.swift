import SwiftUI

struct ModalNavBar: View {
    let title: String
    let onBack: () -> Void

    var body: some View {
        HStack {
            Button(action: onBack) {
                BackArrowShape()
                    .fill(Color.white)
                    .frame(width: 18, height: 15.75)
                    .frame(width: 40, height: 40)
            }

            Spacer()

            Text(title)
                .font(.system(size: 18, weight: .semibold))
                .foregroundColor(.white)
                .tracking(0.3)

            Spacer()

            Color.clear
                .frame(width: 40, height: 40)
        }
        .padding(.vertical, 13)
    }
}
