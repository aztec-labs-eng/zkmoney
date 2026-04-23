import SwiftUI

struct ActivityTxInfoTable: View {
    let createdOn: String
    let transactionId: String

    var body: some View {
        VStack(spacing: 20) {
            row(label: "Created on", value: createdOn)
            row(label: "Transaction ID", value: transactionId)
        }
        .padding(.vertical, 16)
        .padding(.horizontal, 12)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.white.opacity(0.15))
        )
    }

    private func row(label: String, value: String) -> some View {
        HStack {
            Text(label)
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(.white)
            Spacer()
            Text(value)
                .font(.system(size: 12))
                .foregroundColor(Color(hex: "#BFC2D7"))
        }
        .padding(.vertical, 6)
    }
}
