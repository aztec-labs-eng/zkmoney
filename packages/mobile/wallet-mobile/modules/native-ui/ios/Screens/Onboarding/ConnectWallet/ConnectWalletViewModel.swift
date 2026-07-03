import SwiftUI

struct WalletItem: Identifiable {
    let id: String
    let name: String
    let imageUrl: String?
    let isConnected: Bool
    let isRecent: Bool
    /// Optional bundled asset-catalog logo name. When set, the row renders this
    /// asset instead of fetching `imageUrl` (used for wallets whose remote logo
    /// is missing/placeholder — e.g. Coinbase's WalletConnect-CDN entry is a
    /// solid-blue square — and for the synthetic WalletConnect row).
    var logoName: String? = nil
}

class ConnectWalletViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var wallets: [WalletItem] = []
    @Published var connectionStatus: String = "disconnected"
    @Published var connectedWalletId: String?
}
