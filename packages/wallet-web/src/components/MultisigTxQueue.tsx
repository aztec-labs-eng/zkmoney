"use client";

import { AztecAddress, Fr } from "@aztec/circuits.js";
import { ChevronDown, ChevronUp, Loader2 } from "lucide-react";
import { useState, useEffect } from "react";
import { SIGN_KEY_TYPE } from "src/backend";
import { QueuedRequestWithMultisigAddress } from "src/backend/services/MultiSigService";
import { useAccount } from "src/hooks/useAccount";
import { FUNCTION_SELECTORS } from "src/utils/constants";
import { shortenAddress } from "src/utils/shortenAddr";

export function MultisigRequests({
	accountHook,
}: {
	accountHook: ReturnType<typeof useAccount>;
}) {
	const [pendingRequests, setPendingRequests] = useState<
		QueuedRequestWithMultisigAddress[]
	>([]);
	const [expandedRequest, setExpandedRequest] = useState<Fr | null>(null);

	const [isAccountMultisig, setIsAccountMultisig] = useState(false);
	console.log("isAccountMultisig", isAccountMultisig);
	const [isLoading, setIsLoading] = useState(false);

	useEffect(() => {
		if (accountHook.kernelAccount) {
			setIsAccountMultisig(
				accountHook.kernelAccount.getSigningType() === SIGN_KEY_TYPE.MULTISIG
			);
		}
	}, [accountHook.kernelAccount]);

	const updatePendingRequests = () => {
		if (accountHook.multisigService && accountHook.kernelAccount) {
			if (!isAccountMultisig) {
				const wallet = accountHook.kernelAccount;
				const requests = accountHook.multisigService
					.getMultisigStorage()
					.getPendingRequestsByOwner(wallet.getAddress());
				setPendingRequests(requests);
			} else {
				console.log("getting pending requests for multisig");
				const requests = accountHook.multisigService
					.getMultisigStorage()
					.getPendingRequests(accountHook.kernelAccount.getAddress());
				setPendingRequests(requests);
				console.log("requests", requests);
			}
		}
	};

	useEffect(() => {
		if (pendingRequests.length == 0) {
			updatePendingRequests();
		}
	}, [isAccountMultisig]);

	const handleConfirm = async (request: QueuedRequestWithMultisigAddress) => {
		setIsLoading(true);
		console.log("Confirming request:", request.messageHash.toString());

		if (accountHook.multisigService && accountHook.kernelAccount) {
			// TODO: clear requests after successfull execution
			if (!isAccountMultisig) {
				// send approve tx
				await accountHook.multisigService.approveHash(
					accountHook.kernelAccount,
					AztecAddress.fromString(request.multisigAddress),
					request.messageHash
				);
			} else {
				// send multisig tx
				await accountHook.multisigService.sendMultisigTx(
					accountHook.kernelAccount,
					request.messageHash,
					request.txExecutionRequest,
					request.approvedBy
				);

				// request.txExecutionRequest.functionSelector
			}
		}
		setIsLoading(false);
	};

	const handleReject = (hash: Fr) => {
		console.log("Rejecting request:", hash.toString());
		// TODO: just remove request from the queue. do nothing on-chain.
	};

	const toggleExpand = (hash: Fr) => {
		setExpandedRequest(expandedRequest?.equals(hash) ? null : hash);
	};

	if (pendingRequests.length === 0) {
		return null;
	}

	return (
		<div className="dark:bg-gray-900 dark:text-gray-100">
			<div className="flex justify-between items-center mb-3">
				<h3 className="text-lg font-medium text-gray-800 dark:text-gray-200">
					{isAccountMultisig
						? "Queued Transactions"
						: "Pending Signature Requests"}
				</h3>
				<div className="flex items-center gap-4">
					<button className="px-3 py-1 text-sm font-medium text-gray-600 dark:text-gray-300 bg-gray-100 dark:bg-gray-700 rounded-md hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors">
						Date <ChevronDown className="inline-block w-4 h-4 ml-1" />
					</button>
				</div>
			</div>

			<div className="space-y-4">
				{pendingRequests.map((request, index) => (
					<div
						key={index}
						className="border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden"
					>
						<div className="flex items-center justify-between p-4">
							{!isAccountMultisig && (
								<div className="flex flex-col gap-1 flex-1">
									<div className="text-sm text-gray-600 dark:text-gray-400">
										Multisig Address
									</div>
									<div className="font-medium text-gray-800 dark:text-gray-200">
										{shortenAddress(request.multisigAddress.toString())}
									</div>
								</div>
							)}
							<div className="flex flex-col gap-1 flex-1">
								<div className="text-sm text-gray-600 dark:text-gray-400">
									Message Hash
								</div>
								<div className="font-medium text-gray-800 dark:text-gray-200">
									{shortenAddress(request.messageHash.toString())}
								</div>
							</div>

							{isLoading ? (
								<div className="flex items-center justify-center p-4">
									<Loader2 className="w-4 h-4 animate-spin" />
								</div>
							) : (
								<div className="flex items-center gap-2">
									{!isAccountMultisig && (
										<button
											onClick={() => handleReject(request.messageHash)}
											className="px-4 py-2 text-sm font-medium text-red-600 bg-red-50 hover:bg-red-100 dark:text-red-400 dark:bg-red-900/20 dark:hover:bg-red-900/40 rounded-md transition-colors"
										>
											Reject
										</button>
									)}
									<div className="flex items-center">
										<button
											onClick={() => handleConfirm(request)}
											className="px-4 py-2 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap"
										>
											{isAccountMultisig ? "Execute" : "Approve"}
										</button>
										<button
											onClick={() => toggleExpand(request.messageHash)}
											className="ml-2 px-2 py-2 text-sm font-medium text-gray-600 dark:text-white bg-gray-50 dark:bg-gray-900 rounded-md border-gray-200 dark:border-blue-800 hover:bg-gray-100 dark:hover:bg-blue-800 transition-colors"
										>
											{expandedRequest?.equals(request.messageHash) ? (
												<ChevronUp className="w-4 h-4" />
											) : (
												<ChevronDown className="w-4 h-4 " />
											)}
										</button>
									</div>
								</div>
							)}
						</div>

						{expandedRequest?.equals(request.messageHash) && (
							<div className="px-4 py-3 bg-gray-50 dark:bg-gray-800 border-t border-gray-200 dark:border-gray-700">
								<div className="grid grid-cols-2 gap-6">
									<div className="space-y-3">
										<h4 className="font-medium text-gray-900 dark:text-gray-100">
											Call Details
										</h4>
										<div className="space-y-2">
											<div className="text-sm">
												<span className="text-gray-500 dark:text-gray-400">
													Function Name/Selector:{" "}
												</span>
												<span className="text-gray-900 dark:text-gray-100">
													{FUNCTION_SELECTORS(
														request.txExecutionRequest.functionSelector.toString()
													)}
												</span>
											</div>
											<div className="text-sm">
												<span className="text-gray-500 dark:text-gray-400">
													Contract Address:{" "}
												</span>
												<span className="text-gray-900 dark:text-gray-100">
													{shortenAddress(
														request.txExecutionRequest.origin.toString()
													)}
												</span>
											</div>
											<div className="text-sm">
												<span className="text-gray-500 dark:text-gray-400">
													Arguments:{" "}
												</span>
												<div className="pl-4">
													{request.txExecutionRequest.argsOfCalls[0].values.map(
														(arg, i) => (
															<div
																key={i}
																className="text-gray-900 dark:text-gray-100"
															>
																{shortenAddress(arg.toString())}
															</div>
														)
													)}
												</div>
											</div>
											<div className="text-sm">
												<span className="text-gray-500 dark:text-gray-400">
													Created at:{" "}
												</span>
												<span className="text-gray-900 dark:text-gray-100">
													2024/11/11
												</span>
											</div>
										</div>
									</div>

									<div className="space-y-3">
										<h4 className="font-medium text-gray-900 dark:text-gray-100">
											Multisig Status
										</h4>
										<div className="space-y-2">
											<div className="text-sm">
												<span className="text-gray-500 dark:text-gray-400">
													Threshold:{" "}
												</span>
												<span className="text-gray-900 dark:text-gray-100">
													{request.threshold}
												</span>
											</div>
											<div className="text-sm">
												<span className="text-gray-500 dark:text-gray-400">
													Approve count:{" "}
												</span>
												<span className="text-gray-900 dark:text-gray-100">
													{request.approvalCount}
												</span>
											</div>
											<div className="text-sm">
												<span className="text-gray-500 dark:text-gray-400">
													Approved by:{" "}
												</span>
												<div className="pl-4">
													{request.approvedBy.map((address, i) => (
														<div
															key={i}
															className="text-gray-900 dark:text-gray-100"
														>
															{shortenAddress(address.toString())}
														</div>
													))}
												</div>
											</div>
										</div>
									</div>
								</div>
							</div>
						)}
					</div>
				))}
			</div>
		</div>
	);
}
