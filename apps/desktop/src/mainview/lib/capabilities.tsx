import * as React from "react";
import { api } from "@/lib/rpc";

export interface Capabilities {
	/** `null` until probed; media elements wait for the answer instead of risking a crash. */
	media: boolean | null;
	mediaHint?: string;
}

const Context = React.createContext<Capabilities>({ media: null });

/** Asks the Bun side what this machine's webview can do (see `probeMedia`). */
export function CapabilitiesProvider({ children }: { children: React.ReactNode }) {
	const [caps, setCaps] = React.useState<Capabilities>({ media: null });
	React.useEffect(() => {
		void api
			.capabilities({})
			.then((c) => setCaps({ media: c.media, mediaHint: c.mediaHint }))
			.catch(() => setCaps({ media: false }));
	}, []);
	return <Context.Provider value={caps}>{children}</Context.Provider>;
}

export const useCapabilities = () => React.useContext(Context);
