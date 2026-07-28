import SwiftUI

/// View model for the "Receive from Ethereum" screen (Figma node
/// 7406:7052). All fields are pushed from React; the view is a dumb renderer.
///
/// Colocated with `ReceiveEthAddressContentView` (and free of any
/// `ExpoModulesCore` import) so the standalone PreviewApp can compile the
/// screen — see `modules/native-ui/PreviewApp/README.md`.
class ReceiveEthAddressViewModel: ObservableObject {
    @Published var visible: Bool = false
    /// Full 0x CREATE2 stealth deposit address. Empty while generating.
    @Published var depositAddress: String = ""
    @Published var tokenSymbol: String = "BOLD"
    @Published var networkName: String = "Ethereum"
    @Published var isGenerating: Bool = false
    /// Flat deposit fee as a decimal string (e.g. "0.25"). Empty until read.
    @Published var depositFee: String = ""
    /// True once the on-chain fee has been read; gates the fee row.
    @Published var feeReady: Bool = false
}
