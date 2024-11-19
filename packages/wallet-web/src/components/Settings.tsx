"use client";

import { useState } from "react";
import { Shield, Boxes, Bell, Network, Save, Info } from "lucide-react";
import { usePXE } from "src/hooks";
import { createPXEClient } from "@aztec/aztec.js";

export function Settings() {
	const { setPXEURL } = usePXE();
	const [selectedMethod, setSelectedMethod] = useState("security");
	const [url, setUrl] = useState("");

	// TODO: pxe might need to be context... otherwise, it wont make any effect.
	const handleSave = async () => {
		console.log("save", url);
		if (!url) return;

		const pxe = createPXEClient(url);
		try {
			const ret = await pxe.getNodeInfo();
			if (ret.nodeVersion !== "0.1.0") {
				console.error("Invalid PXE URL");
				return;
			}

			setPXEURL(url);
		} catch {
			console.error("Invalid PXE URL");
			return;
		}
	};

	const tabs = [
		{
			id: "security",
			label: "Security",
			icon: Shield,
			content: "Security settings and configurations",
		},
		{
			id: "modules",
			label: "Modules",
			icon: Boxes,
			content: "Module management and settings",
		},
		{
			id: "notifications",
			label: "Notifications",
			icon: Bell,
			content: "Notification preferences and settings",
		},
		{
			id: "pxe",
			label: "PXE",
			icon: Network,
			content: (
				<div className="space-y-8 max-w-full">
					<div>
						<h2 className="text-xl font-semibold text-gray-800 dark:text-gray-200 mb-4">
							Environment variables
						</h2>
						<p className="text-gray-600 dark:text-gray-400 mb-8">
							You can override some of our default APIs here in case you need
							to. Proceed at your own risk.
						</p>
					</div>
					<div className="space-y-4">
						<div>
							<label className="flex items-center gap-2 text-gray-800 dark:text-gray-200 font-medium mb-2">
								PXE Service
								<div className="group relative">
									<Info className="w-4 h-4 -mb-1 text-gray-400" />
									<span className="absolute bottom-full left-1/2 ml-6 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
										{
											"PXE (Private Execution Environment) is a client-side library"
										}
										<br />
										{"for the execution of private operations, e.g. proving."}
									</span>
								</div>
							</label>
							<input
								type="text"
								value={url}
								onChange={(e) => setUrl(e.target.value)}
								className="w-96 p-3 bg-transparent border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 text-gray-800 dark:text-gray-200"
								placeholder="Enter PXE URL"
							/>
						</div>
						<button
							className="flex items-center font-medium gap-2 px-4 py-2 bg-purple-50 dark:bg-blue-900 text-purple-600 dark:text-white rounded-lg hover:bg-purple-100 dark:hover:bg-blue-800 cursor-pointer transition-colors whitespace-nowrap"
							onClick={() => handleSave()}
						>
							<Save className="w-4 h-4 text-right" />
							Save
						</button>
					</div>
				</div>
			),
		},
	];

	return (
		<div className="p-6 min-h-screen bg-white dark:bg-gray-900">
			<h1 className="text-2xl font-semibold text-gray-800 dark:text-gray-200 mb-6">
				Settings
			</h1>
			<div className="w-full">
				<div className="border-b border-gray-200 dark:border-gray-700">
					<div className="flex">
						{tabs.map((tab) => (
							<button
								key={tab.id}
								onClick={() => setSelectedMethod(tab.id)}
								className={`
                  flex items-center justify-center py-2 text-md font-medium
                  transition-colors relative flex-1
                  ${
										selectedMethod === tab.id
											? "text-purple-600 dark:text-blue-400"
											: "text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800/50"
									}
                `}
							>
								<tab.icon className="w-4 h-4 mr-2" />
								<span>{tab.label}</span>
								{selectedMethod === tab.id && (
									<span className="absolute bottom-[-1px] bottom-0 left-0 right-0 w-full h-0.5 bg-purple-600 dark:bg-blue-600"></span>
								)}
							</button>
						))}
					</div>
				</div>
				<div className="mt-6 p-4">
					{tabs.map((tab) => (
						<div
							key={tab.id}
							className={`${
								selectedMethod === tab.id ? "block" : "hidden"
							} text-gray-600 dark:text-gray-300`}
						>
							{tab.content}
						</div>
					))}
				</div>
			</div>
		</div>
	);
}
