import * as fs from "node:fs";

/** Writes a stored (uncompressed) zip to disk piece by piece, so a test can make a zip of any size without holding it in memory. */
export function writeStoredZip(file: string, entries: readonly { name: string; size: number; fill?: (n: number) => Buffer }[]): number {
	const fd = fs.openSync(file, "w");
	let pos = 0;
	const write = (b: Buffer) => { fs.writeSync(fd, b); pos += b.length; };
	const central: Buffer[] = [];
	const PIECE = 1024 * 1024;
	for (const e of entries) {
		const name = Buffer.from(e.name, "utf8");
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(e.size, 18); local.writeUInt32LE(e.size, 22); local.writeUInt16LE(name.length, 26);
		const offset = pos;
		write(local); write(name);
		for (let left = e.size; left > 0; left -= PIECE) {
			const n = Math.min(PIECE, left);
			write(e.fill ? e.fill(n) : Buffer.alloc(n, 0x41));
		}
		const c = Buffer.alloc(46);
		c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(e.size, 20); c.writeUInt32LE(e.size, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
		central.push(c, name);
	}
	const dirAt = pos;
	for (const c of central) write(c);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(pos - dirAt, 12); end.writeUInt32LE(dirAt, 16);
	write(end);
	fs.closeSync(fd);
	return pos;
}
