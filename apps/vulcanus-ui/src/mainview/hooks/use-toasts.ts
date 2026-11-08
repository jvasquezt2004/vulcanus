import * as React from "react";

export interface Toast {
	id: number;
	kind: "info" | "error";
	text: string;
}

export interface Toaster {
	toasts: Toast[];
	info: (text: string) => void;
	error: (text: string) => void;
	dismiss: (id: number) => void;
}

/** Small transient messages for file operations. Errors stay longer than confirmations. */
export function useToasts(): Toaster {
	const [toasts, setToasts] = React.useState<Toast[]>([]);
	const next = React.useRef(1);

	const dismiss = React.useCallback((id: number) => setToasts((all) => all.filter((t) => t.id !== id)), []);
	const push = React.useCallback(
		(kind: Toast["kind"], text: string) => {
			const id = next.current++;
			setToasts((all) => [...all.slice(-3), { id, kind, text }]);
			setTimeout(() => dismiss(id), kind === "error" ? 7000 : 3500);
		},
		[dismiss],
	);

	return React.useMemo(() => ({ toasts, dismiss, info: (t) => push("info", t), error: (t) => push("error", t) }), [toasts, dismiss, push]);
}
