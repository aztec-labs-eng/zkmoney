import SwiftUI

struct ActivityTxInfoTable: View {
    let rows: [ActivityTxInfoRow]

    init(rows: [ActivityTxInfoRow]) {
        self.rows = rows
    }

    init(createdOn: String, transactionId: String) {
        self.rows = [
            ActivityTxInfoRow(label: "Created on", value: createdOn),
            ActivityTxInfoRow(label: "Transaction ID", value: transactionId),
        ]
    }

    var body: some View {
        VStack(spacing: 20) {
            ForEach(rows) { row in
                rowView(label: row.label, value: row.value)
            }
        }
        .padding(.vertical, 16)
        .padding(.horizontal, 12)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.white.opacity(0.15))
        )
    }

    private func rowView(label: String, value: String) -> some View {
        HStack {
            Text(label)
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(.white)
            Spacer()
            Text(value)
                .font(.system(size: 12))
                .foregroundColor(AppTheme.secondaryText)
        }
        .padding(.vertical, 6)
    }
}
