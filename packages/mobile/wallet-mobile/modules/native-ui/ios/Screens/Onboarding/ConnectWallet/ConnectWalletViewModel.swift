import SwiftUI

struct WalletItem: Identifiable {
    let id: String
    let name: String
    let imageUrl: String?
    let isConnected: Bool
    let isRecent: Bool
}

class ConnectWalletViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var wallets: [WalletItem] = []
    @Published var connectionStatus: String = "disconnected"
    @Published var connectedWalletId: String?
}
