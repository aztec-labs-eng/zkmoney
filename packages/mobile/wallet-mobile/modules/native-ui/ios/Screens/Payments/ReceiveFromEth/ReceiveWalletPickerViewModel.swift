import SwiftUI

/// View model for the Receive-flow "Connect your mobile wallet" picker (Figma
/// node 7522-5521). Reuses the module's shared `WalletItem` model (defined in
/// `ConnectWalletViewModel.swift`). All fields are pushed from React.
///
/// Colocated with the ContentView (no `ExpoModulesCore` import) so the
/// standalone PreviewApp can compile it.
class ReceiveWalletPickerViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var wallets: [WalletItem] = []
}
