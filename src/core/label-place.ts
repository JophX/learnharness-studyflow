/**
 * Label placement on the concept map. A normal label that collides is dropped; a "must" label (a node of the lit
 * chain) is first moved aside and, failing that, placed anyway, so it is never the one that disappears.
 */
export interface Box { x0: number; y0: number; x1: number; y1: number }
export type Clash = (x0: number, y0: number, w: number, h: number) => boolean;

const RING = [[0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [-1, 1], [1, -1], [-1, -1]] as const;

export function placeLabel(clash: Clash, x0: number, y0: number, w: number, h: number, must: boolean): { x0: number; y0: number } | null {
	if (!clash(x0, y0, w, h)) return { x0, y0 };
	if (!must) return null;
	const steps = [[0, -1], [0, 1], [0, -2], [0, 2], [1, 0], [-1, 0], [1, -1], [-1, 1], [0, -3], [0, 3]] as const;
	for (const [kx, ky] of steps) {
		const xx = x0 + kx * w * 0.5, yy = y0 + ky * (h + 2);
		if (!clash(xx, yy, w, h)) return { x0: xx, y0: yy };
	}
	// Dense cluster: greedy search over growing rings of candidate offsets (8 compass directions per ring), nearest free spot wins.
	for (let ring = 1; ring <= 14; ring++) {
		for (const [kx, ky] of RING) {
			const xx = x0 + kx * ring * (w * 0.35 + 6), yy = y0 + ky * ring * (h + 3);
			if (!clash(xx, yy, w, h)) return { x0: xx, y0: yy };
		}
	}
	return { x0, y0 };
}
