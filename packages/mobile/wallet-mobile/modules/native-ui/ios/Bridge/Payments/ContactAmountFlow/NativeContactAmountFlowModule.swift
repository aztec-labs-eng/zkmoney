import ExpoModulesCore
import SwiftUI

public class NativeContactAmountFlowModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeContactAmountFlow")

        View(NativeContactAmountFlowExpoView.self) {
            Events(
                "onBack",
                "onAmountEntered",
                "onConfirmTap",
                "onCancelConfirm",
                "onDone",
                "onRetry",
                "onRequestLocalCancel",
                "onViewActivity",
                "onRetryCancel"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("mode") { (view, mode: String?) in
                DispatchQueue.main.async {
                    view.viewModel.modeKey = mode ?? "send"
                }
            }

            Prop("step") { (view, step: String?) in
                DispatchQueue.main.async {
                    view.viewModel.step = step ?? "amount"
                }
            }

            Prop("contact") { (view, json: String?) in
                guard let json = json,
                      let data = json.data(using: .utf8),
                      let dto = try? JSONDecoder().decode(ContactPayloadDTO.self, from: data) else {
                    return
                }
                DispatchQueue.main.async {
                    view.viewModel.contact = dto.resolved
                }
            }

            Prop("currentUserName") { (view, name: String?) in
                DispatchQueue.main.async {
                    view.viewModel.currentUserName = name ?? "You"
                }
            }

            Prop("currentUserHandle") { (view, handle: String?) in
                DispatchQueue.main.async {
                    view.viewModel.currentUserHandle = handle ?? ""
                }
            }

            Prop("currentUserAvatarColorHex") { (view, hex: [String]?) in
                let colors = (hex ?? ["#A000FF", "#0099FF"]).map { Color(hex: $0) }
                DispatchQueue.main.async {
                    view.viewModel.currentUserAvatarColors = colors
                }
            }

            Prop("balance") { (view, balance: Double?) in
                DispatchQueue.main.async {
                    view.viewModel.balance = balance ?? 0
                }
            }

            Prop("errorMessage") { (view, message: String?) in
                DispatchQueue.main.async {
                    view.viewModel.errorMessage = message ?? ""
                }
            }

            Prop("provingStage") { (view, stage: String?) in
                DispatchQueue.main.async {
                    view.viewModel.provingStage = stage ?? ""
                }
            }

            Prop("provingElapsed") { (view, elapsed: Int?) in
                DispatchQueue.main.async {
                    view.viewModel.provingElapsed = elapsed ?? 0
                }
            }

            // True while the native passkey modal is up — freezes the send
            // `.sending` Cancel countdown (see ContactConfirmationSheet).
            Prop("signing") { (view, signing: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.signing = signing ?? false
                }
            }

            Prop("cancelCountdown") { (view, seconds: Int?) in
                DispatchQueue.main.async {
                    view.viewModel.cancelCountdown = seconds ?? 0
                }
            }

            Prop("successTitle") { (view, title: String?) in
                DispatchQueue.main.async {
                    view.viewModel.successTitle = title ?? "Funds sent!"
                }
            }

            Prop("successSubtitle") { (view, subtitle: String?) in
                DispatchQueue.main.async {
                    view.viewModel.successSubtitle =
                        subtitle ?? "Transaction complete, the funds should arrive in seconds"
                }
            }

            // failure-mode discriminator for the in-modal
            // `.failed` SheetState. Drives the primary-action CTA copy +
            // behavior. See ContactConfirmationSheet.
            Prop("failureKind") { (view, kind: String?) in
                DispatchQueue.main.async {
                    view.viewModel.failureKind = kind ?? "generic"
                }
            }

            // parked-prove Send button state — { label, disabled, spinner, failedReason? }
            // matches the hook's `parkedSendButtonState` shape exactly.
            Prop("parkedSendButtonState") { (view, state: ParkedSendButtonStateDTO?) in
                DispatchQueue.main.async {
                    view.viewModel.parkedSendButtonState = state?.resolved
                }
            }
        }
    }
}

/// Wire shape for the `parkedSendButtonState` prop. Optional; when nil the
/// view falls back to the standard "Send" / "Request" CTA.
private struct ParkedSendButtonStateDTO: Record {
    @Field var label: String = "Send"
    @Field var disabled: Bool = false
    @Field var spinner: Bool = false
    @Field var failedReason: String? = nil

    var resolved: ParkedSendButtonState {
        ParkedSendButtonState(
            label: label,
            disabled: disabled,
            spinner: spinner,
            failedReason: failedReason
        )
    }
}
