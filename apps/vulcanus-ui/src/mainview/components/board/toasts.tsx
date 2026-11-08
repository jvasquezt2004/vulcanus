import { CheckIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import type { Toaster } from "@/hooks/use-toasts";
import { cn } from "@/lib/utils";

/** Transient file-operation messages, anchored to the bottom of the board. */
export function Toasts({ toaster }: { toaster: Toaster }) {
	return (
		<div data-no-pan aria-live="polite" className="pointer-events-none absolute right-4 bottom-4 left-4 z-30 flex flex-col items-center gap-2">
			{toaster.toasts.map((t) => (
				<div
					key={t.id}
					role={t.kind === "error" ? "alert" : "status"}
					className={cn(
						"pointer-events-auto flex max-w-md items-start gap-2 rounded-lg border bg-card px-3 py-2 text-sm shadow-lg",
						t.kind === "error" && "border-destructive/50 text-destructive",
					)}
				>
					{t.kind === "error" ? <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" /> : <CheckIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
					<span className="min-w-0 break-words">{t.text}</span>
					<button type="button" onClick={() => toaster.dismiss(t.id)} aria-label="Dismiss" className="-mr-1 grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted">
						<XIcon className="size-3.5" />
					</button>
				</div>
			))}
		</div>
	);
}
