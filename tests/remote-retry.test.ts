import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isConnectionFailure, retryConnection } from "../scripts/lib/remote.mjs";

describe("isConnectionFailure", () => {
	it("retries ssh transport failures (exit 255 with reset/kex/closed)", () => {
		for (const m of ["kex_exchange_identification: read: Connection reset by peer", "client_loop: send disconnect: Connection reset", "Connection closed by 192.0.2.1 port 22"])
			assert.equal(isConnectionFailure(255, m), true, m);
	});
	it("never retries a real remote failure", () => {
		assert.equal(isConnectionFailure(1, "kex_exchange_identification: Connection reset"), false);
		assert.equal(isConnectionFailure(255, "Type error: x\nexit 255"), false);
		assert.equal(isConnectionFailure(255, ""), false);
		assert.equal(isConnectionFailure(0, ""), false);
		assert.equal(isConnectionFailure(2, "npm ERR! Connection closed"), false);
	});
});

describe("retryConnection", () => {
	const conn = () => Object.assign(new Error("reset"), { connection: true });
	it("retries a connection error up to 3 attempts, running cleanup before each retry", async () => {
		let n = 0, cleaned = 0;
		const r = await retryConnection(async () => { if (++n < 3) throw conn(); return "ok"; }, { backoff: [1, 1], before: () => { cleaned++; }, log: () => {} } as never);
		assert.deepEqual([r, n, cleaned], ["ok", 3, 2]);
		n = 0;
		await assert.rejects(retryConnection(async () => { n++; throw conn(); }, { backoff: [1, 1], log: () => {} }));
		assert.equal(n, 3);
	});
	it("does not retry a real failure", async () => {
		let n = 0;
		await assert.rejects(retryConnection(async () => { n++; throw new Error("build error"); }, { backoff: [1, 1], log: () => {} }));
		assert.equal(n, 1);
	});
});
