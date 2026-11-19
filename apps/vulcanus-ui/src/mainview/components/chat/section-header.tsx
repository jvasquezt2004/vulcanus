import type * as React from "react";

/** The top of a settings group: its icon on a tinted tile, its name and what it is for. */
export function SectionHeader({ icon, title, summary, id }: { icon: React.ReactNode; title: string; summary: string; id?: string }) {
	return (
		<div className="flex items-start gap-3 pb-2">
			<span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-[10px] bg-tint text-[var(--on-tint)] [&_svg]:size-[18px]">{icon}</span>
			<div className="min-w-0">
				<h2 id={id} className="font-display text-[1.15rem] leading-tight">{title}</h2>
				<p className="text-sm text-muted-foreground">{summary}</p>
			</div>
		</div>
	);
}
