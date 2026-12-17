/**
 * The one FSRS scheduler (ts-fsrs, FSRS-7 default). Its constructor is async (it loads the parameter preset) but
 * recordEvidence and observe are synchronous, and a top-level await is not safe in every Next chunk. So the build
 * starts at first import (no top-level await) and callers that can wait do `await schedulerReady`. The sync
 * `scheduler()` returns it, or undefined in the few milliseconds before it is built; stepMemory then leaves the
 * unit's memory as it was (the evidence is kept, and the memory is a fold of it, so foldMemory rebuilds it).
 * Fuzz is off so a replay of the ledger gives the same memory every time.
 */
import { DefaultScheduler, Rating } from "ts-fsrs";

export type Scheduler = Awaited<ReturnType<typeof DefaultScheduler>>;
let ready: Scheduler | undefined;

export const schedulerReady: Promise<Scheduler> = DefaultScheduler({ enableFuzz: false, desiredRetention: 0.9 }).then((s) => (ready = s));

/** The scheduler, once built. */
export const scheduler = (): Scheduler | undefined => ready;
export { Rating };
