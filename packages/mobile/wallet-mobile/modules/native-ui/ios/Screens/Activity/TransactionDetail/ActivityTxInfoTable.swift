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
