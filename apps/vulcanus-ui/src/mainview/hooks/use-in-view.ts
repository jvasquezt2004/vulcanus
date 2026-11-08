import * as React from "react";

/** True once the element has scrolled near the viewport; stays true afterwards. */
export function useInView<T extends Element>(margin = "300px") {
	const ref = React.useRef<T>(null);
	const [seen, setSeen] = React.useState(false);
	React.useEffect(() => {
		const el = ref.current;
		if (!el || seen) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) {
					setSeen(true);
					observer.disconnect();
				}
			},
			{ rootMargin: margin },
		);
		observer.observe(el);
		return () => observer.disconnect();
	}, [margin, seen]);
	return [ref, seen] as const;
}
