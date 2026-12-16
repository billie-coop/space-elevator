import { defineConfig } from "vite-plus";

export default defineConfig({
	test: {
		projects: ["packages/space-elevator", "apps/website"],
	},
	fmt: {
		useTabs: true,
		semi: true,
		trailingComma: "all",
		printWidth: 100,
	},
});
