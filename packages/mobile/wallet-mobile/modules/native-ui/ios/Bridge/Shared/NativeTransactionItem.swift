import Foundation

struct NativeTransactionItem: Identifiable, Codable {
    let id: String
    let type: String
    let label: String
    let amount: Double
    let symbol: String
    let price: Double
    let timestamp: Double
    let status: String
}
