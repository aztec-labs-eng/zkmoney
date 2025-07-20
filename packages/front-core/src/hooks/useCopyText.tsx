import { useState } from "react";

export const useCopyText = () => {
	const [copied, setCopied] = useState(false);

	const copyText = (text: string) => {
		if (!text) return;
		navigator.clipboard.writeText(text).then(() => {
			setCopied(true);
			setTimeout(() => setCopied(false), 2000);
		});
	};

	return { copied, copyText };
};
