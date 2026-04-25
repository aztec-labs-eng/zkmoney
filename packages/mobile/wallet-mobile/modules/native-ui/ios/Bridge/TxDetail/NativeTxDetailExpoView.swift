import ExpoModulesCore
import SwiftUI

struct NativeTxDetailStateDTO: Decodable {
    let kind: String
    var progress: Double? = nil
    var timeRemaining: String? = nil
}

struct NativeTxDetailStepDTO: Decodable {
    let label: String
    let status: String
    var trailing: String? = nil
}

struct NativeTxDetailDTO: Decodable {
    let id: String
    let kind: String
    let counterparty: String
    let amountFormatted: String
    let createdOn: String
    let transactionId: String
    let state: NativeTxDetailStateDTO
    var steps: [NativeTxDetailStepDTO] = []
}

final class TxDetailViewModel: ObservableObject {
    @Published var detail: ActivityTxDetail? = nil
}

struct NativeTxDetailContentView: View {
    @ObservedObject var viewModel: TxDetailViewModel
    var onClose: () -> Void
    var onDelete: () -> Void

    var body: some View {
        if let detail = viewModel.detail {
            ActivityTransactionDetailSheet(
                detail: detail,
                onClose: onClose,
                onDelete: onDelete
            )
        } else {
            Color.clear
        }
    }
}

public final class NativeTxDetailExpoView: ExpoView {
    private var hostingController: UIHostingController<NativeTxDetailContentView>?
    let viewModel = TxDetailViewModel()

    let onClose = EventDispatcher()
    let onDelete = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = NativeTxDetailContentView(
                viewModel: viewModel,
                onClose: { [weak self] in self?.onClose() },
                onDelete: { [weak self] in self?.onDelete() }
            )
            let hc = UIHostingController(rootView: contentView)
            hc.view.backgroundColor = .clear
            hc.view.isUserInteractionEnabled = true
            addSubview(hc.view)
            hc.view.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([
                hc.view.topAnchor.constraint(equalTo: topAnchor),
                hc.view.bottomAnchor.constraint(equalTo: bottomAnchor),
                hc.view.leadingAnchor.constraint(equalTo: leadingAnchor),
                hc.view.trailingAnchor.constraint(equalTo: trailingAnchor),
            ])
            hostingController = hc

            if let parentVC = self.parentViewController {
                parentVC.addChild(hc)
                hc.didMove(toParent: parentVC)
            }
        }
    }

    static func decode(_ json: String?) -> ActivityTxDetail? {
        guard let json, let data = json.data(using: .utf8), !json.isEmpty else { return nil }
        do {
            let dto = try JSONDecoder().decode(NativeTxDetailDTO.self, from: data)
            return toActivityTxDetail(dto)
        } catch {
            print("[NativeTxDetail] Failed to decode detail: \(error)")
            return nil
        }
    }

    private static func toActivityTxDetail(_ dto: NativeTxDetailDTO) -> ActivityTxDetail {
        let kind: ActivityTxKind = {
            switch dto.kind {
            case "deposit": return .deposit
            case "withdrawal": return .withdrawal
            case "transferSent": return .transferSent
            case "transferReceived": return .transferReceived
            default: return .transferSent
            }
        }()

        let state: ActivityTxState = {
            if dto.state.kind == "pending" {
                return .pending(
                    progress: dto.state.progress ?? 0,
                    timeRemaining: dto.state.timeRemaining ?? ""
                )
            }
            return .completed
        }()

        let steps: [ActivityTxStep] = dto.steps.map { stepDTO in
            let status: ActivityTxStepStatus = {
                switch stepDTO.status {
                case "done": return .done
                case "active": return .active
                default: return .upcoming
                }
            }()
            return ActivityTxStep(label: stepDTO.label, status: status, trailing: stepDTO.trailing)
        }

        return ActivityTxDetail(
            id: dto.id,
            kind: kind,
            counterparty: dto.counterparty,
            amount: dto.amountFormatted,
            createdOn: dto.createdOn,
            transactionId: dto.transactionId,
            state: state,
            steps: steps
        )
    }
}
