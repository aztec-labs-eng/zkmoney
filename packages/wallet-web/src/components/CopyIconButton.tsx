import { CopyIcon, CopyCheckIcon } from "lucide-react";
import { useCopyText } from "src/hooks";

export function CopyIconButton({
	text,
	size = 5,
}: {
	text: string;
	size?: number;
}) {
	const { copied, copyText } = useCopyText();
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
					<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
						Copied!
					</span>
				</div>
			) : (
				<div className="group relative">
					<CopyIcon className={`w-${size} h-${size}`} />
					<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
						Copy
					</span>
				</div>
			)}
		</button>
	);
}
