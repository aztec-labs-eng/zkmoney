import { CopyIcon, CopyCheckIcon } from "lucide-react";
import { useCopyText } from "src/hooks";

export function CopyIconButton({
	text,
	size = 5,
	position = "top",
}: {
	text: string;
	size?: number;
	position?: "top" | "bottom" | "left" | "right";
}) {
	const { copied, copyText } = useCopyText();

	const getTooltipClasses = () => {
		switch (position) {
			case "top":
				return "bottom-full left-1/2 transform -translate-x-1/2 mb-2";
			case "bottom":
				return "top-full left-1/2 transform -translate-x-1/2 mt-2";
			case "left":
				return "right-full top-1/2 transform -translate-y-1/2 mr-2";
			case "right":
				return "left-full top-1/2 transform -translate-y-1/2 ml-2";
			default:
				return "bottom-full left-1/2 transform -translate-x-1/2 mb-2";
		}
	};

	return (
		<button
			onClick={() => copyText(text)}
			className="ml-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
		>
			{copied ? (
				<div className="group relative">
					<CopyCheckIcon
						className={`w-${size} h-${size} text-purple-500 hover:text-purple-600 dark:text-blue-400 dark:hover:text-blue-300`}
					/>
					<span
						className={`absolute ${getTooltipClasses()} px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap`}
					>
						Copied!
					</span>
				</div>
			) : (
				<div className="group relative">
					<CopyIcon className={`w-${size} h-${size}`} />
					<span
						className={`absolute ${getTooltipClasses()} px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap`}
					>
						Copy
					</span>
				</div>
			)}
		</button>
	);

	// return (
	// 	<button
	// 		onClick={() => copyText(text)}
	// 		className="ml-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
	// 	>
	// 		{copied ? (
	// 			<div className="group relative">
	// 				<CopyCheckIcon
	// 					className={`w-${size} h-${size} text-purple-500 hover:text-purple-600 dark:text-blue-400 dark:hover:text-blue-300`}
	// 				/>
	// 				<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
	// 					Copied!
	// 				</span>
	// 			</div>
	// 		) : (
	// 			<div className="group relative">
	// 				<CopyIcon className={`w-${size} h-${size}`} />
	// 				<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
	// 					Copy
	// 				</span>
	// 			</div>
	// 		)}
	// 	</button>
	// );
}
