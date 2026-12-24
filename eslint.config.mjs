import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
	globalIgnores([
		"node_modules",
		"dist",
		"main.js",
		"esbuild.config.mjs",
		"version-bump.mjs",
		"tests/**",
	]),
	...obsidianmd.configs.recommended,
	{
		files: ["**/*.{ts,cts,mts,tsx,js,cjs,mjs,jsx}"],
		languageOptions: {
			parserOptions: {
				projectService: {
					allowDefaultProject: ["eslint.config.*"],
				},
			},
		},
	},
	{
		files: ["src/**/*.ts"],
		rules: {
			"obsidianmd/ui/sentence-case": [
				"warn",
				{
					enforceCamelCaseLower: true,
				},
			],
		},
	},
	{
		files: ["manifest.json"],
		rules: {
			"obsidianmd/validate-manifest": ["warn", { checkId: true }],
		},
	},
]);
