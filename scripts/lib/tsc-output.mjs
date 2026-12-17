/** Parse `tsc --pretty false` output: diagnostics are `file(line,col): error TSxxxx: message`; continuation lines are indented. */
export function parseTscErrors(text) {
	const out = [];
	for (const line of text.split(/\r?\n/)) {
		const m = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(line);
		if (m) out.push({ file: m[1], line: Number(m[2]), col: Number(m[3]), code: m[4], message: m[5], text: line });
		else if (out.length && /^\s+\S/.test(line)) out[out.length - 1].text += `\n${line}`;
	}
	return out;
}
