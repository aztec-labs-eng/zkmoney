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
                rowView(row)
            }
        }
        .padding(.vertical, 16)
        .padding(.horizontal, 12)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.white.opacity(0.15))
        )
    }

    private func rowView(_ row: ActivityTxInfoRow) -> some View {
        HStack {
            Text(row.label)
                .font(.appCaptionMedium)
                .foregroundColor(.white)
            Spacer()
            HStack(spacing: 4) {
                Text(row.value)
                    .font(.appCaption)
                    .foregroundColor(AppTheme.secondaryText)
                if row.opensExplorer {
                    Image(systemName: "link")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundColor(AppTheme.secondaryText)
                }
            }
        }
        .padding(.vertical, 6)
    }
}

// MARK: - Preview

#Preview("Default") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ActivityTxInfoTable(
            createdOn: "25-02-2026 20:54:26",
            transactionId: "0x8f…a3b1"
        )
        .padding(24)
    }
}

#Preview("Custom Rows") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ActivityTxInfoTable(rows: [
            ActivityTxInfoRow(label: "From", value: "Alice"),
            ActivityTxInfoRow(label: "Claim method", value: "X handle"),
            ActivityTxInfoRow(label: "Transaction ID", value: "0x8f…a3b1", opensExplorer: true),
        ])
        .padding(24)
    }
}
