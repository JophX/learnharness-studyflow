// LH_DATA_DIR=<dir> node node_modules/tsx/dist/cli.mjs scripts/probe-route.mts "<a>" "<b>" ...pairs
const { connectionRoute } = await import("../src/server/library.ts");
const a = process.argv.slice(2);
for (let i = 0; i + 1 < a.length; i += 2) {
	const r = connectionRoute(a[i]!, a[i + 1]!);
	console.log(`\n${a[i]} -> ${a[i + 1]}: ${r ? `${r.hops.length} hops, cost ${r.cost}` : "none"}`);
	for (const h of r?.hops ?? []) console.log(`  ${h.from} --${h.role}/${h.source}--> ${h.to} [${h.courses.join(", ")}]: ${h.how.slice(0, 90)}`);
}
process.exit(0);
