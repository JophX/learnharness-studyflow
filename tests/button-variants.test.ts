/** Guard (X5): the shared Button has primary/secondary/quiet/destructive, a disabled look that is not a live grey block, and a visible keyboard focus ring. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buttonVariants } from "../components/ui/button.tsx";

describe("Button", () => {
	for (const variant of ["default", "secondary", "quiet", "destructive"] as const) {
		it(`${variant}: focus ring and disabled style`, () => {
			const c = buttonVariants({ variant });
			assert.match(c, /focus-visible:ring-2/);
			assert.match(c, /disabled:cursor-not-allowed/);
			assert.match(c, /disabled:text-muted-foreground/);
		});
	}
	it("a disabled filled button drops its fill", () => {
		for (const variant of ["default", "destructive"] as const) assert.match(buttonVariants({ variant }), /disabled:bg-transparent/);
	});
	it("no blanket opacity-50 on disabled", () => {
		assert.doesNotMatch(buttonVariants({ variant: "default" }), /disabled:opacity-50/);
	});
});
