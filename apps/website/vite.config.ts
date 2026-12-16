import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import {
	defaultClientConditions,
	defaultServerConditions,
	defineConfig,
} from "vite-plus";

export default defineConfig({
	plugins: [react(), tailwindcss()],
	// Load @billie-coop/space-elevator from its source, not dist/: the
	// browser build and the tests in Node (docs.test.ts).
	resolve: {
		conditions: ["@billie-coop/source", ...defaultClientConditions],
	},
	ssr: {
		resolve: {
			conditions: ["@billie-coop/source", ...defaultServerConditions],
		},
	},
	// Set DOCS_BASE for subpath deploys (GitHub Pages uses /space-elevator/)
	base: process.env.DOCS_BASE || "/",
	// Off the common dev ports, and next to seaq (5417) and serenity-now (5418).
	// The pages import examples/ from the repo root.
	server: { port: 5419, fs: { allow: ["../.."] } },
	preview: { port: 5419 },
});
