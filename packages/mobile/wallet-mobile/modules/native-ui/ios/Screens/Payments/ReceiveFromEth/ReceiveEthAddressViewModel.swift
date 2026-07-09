import SwiftUI

/// View model for the "Receive from an Ethereum address" screen (Figma node
/// 7406:7052). All fields are pushed from React; the view is a dumb renderer.
///
/// Colocated with `ReceiveEthAddressContentView` (and free of any
/// `ExpoModulesCore` import) so the standalone PreviewApp can compile the
/// screen — see `modules/native-ui/PreviewApp/README.md`.
class ReceiveEthAddressViewModel: ObservableObject {
    @Published var visible: Bool = false
    /// Full 0x CREATE2 stealth deposit address. Empty while generating.
    @Published var depositAddress: String = ""
    @Published var tokenSymbol: String = "USDC"
    @Published var networkName: String = "Ethereum (ERC20)"
    /// Fixed protocol fee deducted from the deposit before it lands on L2.
    @Published var depositFeeUsd: Double = 0.25
    @Published var isGenerating: Bool = false
}
