/**
 * `bun run support`: write the support chart from `support.ts` into each of
 * its targets. The root script then formats them, which aligns the tables.
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
	renderSupportChart,
	SUPPORT_TARGETS,
	withSupportChart,
} from "./support";

const root = new URL("../../../", import.meta.url);

for (const { path, level } of SUPPORT_TARGETS) {
	const file = new URL(path, root);
	writeFileSync(
		file,
		withSupportChart(readFileSync(file, "utf8"), renderSupportChart(level)),
	);
	console.log(`wrote the support chart into ${path}`);
}
