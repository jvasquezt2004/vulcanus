/** The contract between a worker and the model module it hosts. */
export type Progress = (done: number, total?: number, message?: string) => void;

/** One operation a model offers: JSON-safe params in, a JSON-safe result out. */
export type Op = (params: any, progress: Progress) => Promise<unknown>;

/** A model module: `load` downloads (first time) and opens the model, then returns its operations. */
export interface ModelModule {
  load(): Promise<Record<string, Op>>;
}

/** Applies the API key (when set) before the first model load; every package re-exports one `DesertAnt`. */
export function configure(DesertAnt: { configure(settings: { apiKey: string }): void }): void {
  const key = process.env.DESERT_ANT_API_KEY?.trim();
  if (key) DesertAnt.configure({ apiKey: key });
}
