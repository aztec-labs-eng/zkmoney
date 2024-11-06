import { useEffect, useState } from "react";
import { assets } from "./AssetDetails";
import { Shield, Send, ShieldPlus, ArrowDown, Settings } from "lucide-react";
import { ArrowLeft } from "lucide-react";

export function SideMenuBar({
	isSidebarOpen,
	setIsSidebarOpen,
	setSelectedAction,
	setSelectedAsset,
}: {
	isSidebarOpen: boolean;
	setIsSidebarOpen: (isSidebarOpen: boolean) => void;
	setSelectedAction: (action: string) => void;
	setSelectedAsset: (asset: (typeof assets)[0] | undefined) => void;
}) {
	const [isMobile, setIsMobile] = useState(true);

	useEffect(() => {
		const checkMobile = () => {
			const isMobileView = window.innerWidth < 768;
			setIsMobile(isMobileView);
			setIsSidebarOpen(!isMobileView);
		};

		checkMobile();
		window.addEventListener("resize", checkMobile);
		return () => window.removeEventListener("resize", checkMobile);
	}, []);

	const handleSidebarItemClick = (action: string) => {
		setSelectedAsset(undefined);
		setSelectedAction(action);
		if (isMobile) {
			setIsSidebarOpen(false);
		}
	};

	return (
		<>
			{isMobile && isSidebarOpen && (
				<div
					className="fixed inset-0 bg-black/20 dark:bg-black/40 z-20"
					onClick={() => setIsSidebarOpen(false)}
				/>
			)}
			<aside
				className={`${
					isSidebarOpen ? "translate-x-0" : "-translate-x-full"
				} fixed md:static inset-y-0 left-0 z-30 w-64 bg-white dark:bg-gray-900 border-r border-gray-200 dark:border-gray-700 transition-transform duration-300`}
			>
				<div className="flex flex-col h-full">
					{/* Sidebar Header */}
					<div className="h-16 flex items-center px-4 border-b border-gray-200 dark:border-gray-700">
						<div className="flex items-center gap-2">
							<img
								src="https://hebbkx1anhila5yf.public.blob.vercel-storage.com/2024-11-06%2013.05.42.jpg-FnAvan1o6MedvqWowXIOl1Q2JgZwrM.jpeg"
								alt="Obsidion Logo"
								className="w-6 h-6"
							/>
							<h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">
								Obsidion
							</h1>
						</div>
						{isMobile && (
							<button
								onClick={() => setIsSidebarOpen(false)}
								className="ml-auto p-2 text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
							>
								<ArrowLeft className="w-5 h-5" />
							</button>
						)}
					</div>

					{/* Sidebar Navigation */}
					<nav className="flex-1 p-4 space-y-2">
						<button
							onClick={() => handleSidebarItemClick("send")}
							className="flex items-center w-full px-4 py-2 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
						>
							<Send className="w-5 h-5 mr-3" />
							Send
						</button>
						<button
							onClick={() => handleSidebarItemClick("receive")}
							className="flex items-center w-full px-4 py-2 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
						>
							<ArrowDown className="w-5 h-5 mr-3" />
							Receive
						</button>
						<button
							onClick={() => handleSidebarItemClick("shield")}
							className="flex items-center w-full px-4 py-2 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
						>
							<ShieldPlus className="w-5 h-5 mr-3" />
							Shield
						</button>
						<button
							onClick={() => handleSidebarItemClick("unshield")}
							className="flex items-center w-full px-4 py-2 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
						>
							<Shield className="w-5 h-5 mr-3" />
							Unshield
						</button>
						<button
							onClick={() => handleSidebarItemClick("settings")}
							className="flex items-center w-full px-4 py-2 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
						>
							<Settings className="w-5 h-5 mr-3" />
							Settings
						</button>
					</nav>
				</div>
			</aside>
		</>
	);
}
