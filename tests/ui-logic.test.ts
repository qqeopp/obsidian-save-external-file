import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Stub "obsidian" module and transpile TypeScript UI modules cleanly so pure exported helpers can be tested in Node.
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "obsidian") {
			return { shortCircuit: true, url: "obsidian-stub:///index.mjs" };
		}
		if (specifier === "./import-core" && context.parentURL?.endsWith("/folder-modal.ts")) {
			return nextResolve("./import-core.ts", context);
		}
		if (specifier === "./i18n" && context.parentURL?.endsWith("/folder-modal.ts")) {
			return nextResolve("./i18n.ts", context);
		}
		if (specifier === "./types" && context.parentURL?.endsWith("/folder-modal.ts")) {
			return nextResolve("./types.ts", context);
		}
		if (specifier === "./attachment-resolver" && context.parentURL?.endsWith("/external-file.ts")) {
			return nextResolve("./attachment-resolver.ts", context);
		}
		return nextResolve(specifier, context);
	},
	load(url, context, nextLoad) {
		if (url === "obsidian-stub:///index.mjs") {
			return {
				shortCircuit: true,
				format: "module",
				source: `
					export class Modal {
						constructor(app) { this.app = app; }
						setTitle() { return this; }
						open() {}
						close() {}
					}
					export class FileSystemAdapter {}
					export class FileView {}
					export class TAbstractFile {}
					export class TFile extends TAbstractFile {}
					export class TExternalFile extends TFile {}
					export function normalizePath(p) { return p.replace(/\\\\/g, "/"); }
					export function prepareFuzzySearch() { return () => null; }
					export function prepareSimpleSearch() { return () => null; }
					export function renderMatches() {}
					export function setIcon() {}
					export function getLanguage() { return globalThis.__sefMockLang ?? "en"; }
				`,
			};
		}
		if (
			url.endsWith("/folder-modal.ts") ||
			url.endsWith("/i18n.ts") ||
			url.endsWith("/external-file.ts") ||
			url.endsWith("/types.ts")
		) {
			const raw = readFileSync(fileURLToPath(url), "utf8");
			const transpiled = ts.transpileModule(raw, {
				compilerOptions: {
					module: ts.ModuleKind.ESNext,
					target: ts.ScriptTarget.ES2022,
				},
			});
			return {
				shortCircuit: true,
				format: "module",
				source: transpiled.outputText,
			};
		}
		return nextLoad(url, context);
	},
});

const {
	buildFolderTree,
	buildOrderedFolderChoices,
	buildQuickFolderChoices,
	buildSearchRows,
	flattenBrowseRows,
	isInvalidFolderPath,
} = await import("../src/folder-modal.ts");
const { MESSAGES, detectLocale, getMessages } = await import("../src/i18n.ts");
const { computeRelativePathIfInside } = await import("../src/external-file.ts");
const {
	DEFAULT_MAX_RECENT_FOLDERS,
	MAX_RECENT_FOLDERS_LIMIT,
	MIN_RECENT_FOLDERS,
	clampMaxRecentFolders,
} = await import("../src/types.ts");
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

describe("UI folder modal logic and i18n helpers", () => {
	it("orders folder choices with default first, valid recents next, vault root, and naturally sorted remaining folders", () => {
		const choices = buildOrderedFolderChoices(
			["", "Notes/Week 10", "Notes/Week 2", "Inbox", "Archive"],
			"Custom/NewDefault",
			["Archive", "DeletedFolder", "Inbox", "Custom/NewDefault"],
		);

		assert.deepEqual(choices, [
			{ path: "Custom/NewDefault", badge: "default" },
			{ path: "Archive", badge: "recent" },
			{ path: "Inbox", badge: "recent" },
			{ path: "", badge: undefined },
			{ path: "Notes/Week 2", badge: undefined },
			{ path: "Notes/Week 10", badge: undefined },
		]);
	});

	it("skips invalid default folder paths and deduplicates root when default is root", () => {
		const choicesRootDefault = buildOrderedFolderChoices(["", "A"], "", ["", "A"]);
		assert.deepEqual(choicesRootDefault, [
			{ path: "", badge: "default" },
			{ path: "A", badge: "recent" },
		]);

		const choicesInvalidDefault = buildOrderedFolderChoices(["", "Inbox"], "bad/../dir", []);
		assert.deepEqual(choicesInvalidDefault, [
			{ path: "", badge: undefined },
			{ path: "Inbox", badge: undefined },
		]);
	});

	it("clamps maxRecentFolders safely within [0, 20] and omits recents when set to 0", () => {
		assert.equal(clampMaxRecentFolders(undefined), DEFAULT_MAX_RECENT_FOLDERS);
		assert.equal(clampMaxRecentFolders(null), DEFAULT_MAX_RECENT_FOLDERS);
		assert.equal(clampMaxRecentFolders("5"), DEFAULT_MAX_RECENT_FOLDERS);
		assert.equal(clampMaxRecentFolders(Number.NaN), DEFAULT_MAX_RECENT_FOLDERS);
		assert.equal(clampMaxRecentFolders(Number.POSITIVE_INFINITY), DEFAULT_MAX_RECENT_FOLDERS);
		assert.equal(clampMaxRecentFolders(-3), MIN_RECENT_FOLDERS);
		assert.equal(clampMaxRecentFolders(0), 0);
		assert.equal(clampMaxRecentFolders(3.6), 4);
		assert.equal(clampMaxRecentFolders(12), 12);
		assert.equal(clampMaxRecentFolders(99), MAX_RECENT_FOLDERS_LIMIT);

		const quickDisabled = buildQuickFolderChoices(["", "Projects", "Projects/2026"], "Projects", []);
		assert.deepEqual(quickDisabled, [
			{ path: "Projects", badge: "default" },
			{ path: "", badge: undefined },
		]);
	});

	it("builds a naturally sorted hierarchical folder tree and lazily flattens only expanded branches", () => {
		const folders = [
			"",
			"Projects/Week 10",
			"Projects/Week 2",
			"Projects/Week 2/Drafts",
			"Projects",
			"Archive",
			"Deep/Level1/Level2",
		];

		const tree = buildFolderTree(folders);
		assert.deepEqual(
			tree.roots.map((n) => n.name),
			["Archive", "Deep", "Projects"],
		);
		assert.deepEqual(
			tree.byPath.get("Projects")?.children.map((n) => n.name),
			["Week 2", "Week 10"],
		);
		assert.equal(tree.byPath.get("Deep/Level1/Level2")?.depth, 2);

		const quick = buildQuickFolderChoices(folders, "Projects/Week 2", ["Archive"]);
		const collapsed = flattenBrowseRows(tree, quick, new Set(), "/ (vault root)");

		// Quick rows first, then ONLY top-level tree roots when collapsed.
		assert.deepEqual(
			collapsed.map((r) => `${r.section}:${r.path}:${r.depth}:${r.hasChildren}`),
			[
				"quick:Projects/Week 2:0:false",
				"quick:Archive:0:false",
				"quick::0:false",
				"tree:Archive:0:false",
				"tree:Deep:0:true",
				"tree:Projects:0:true",
			],
		);

		// Expand "Projects" only -> direct children appear, grandchild "Drafts" stays hidden.
		const expanded1 = flattenBrowseRows(tree, quick, new Set(["Projects"]), "/ (vault root)");
		assert.deepEqual(
			expanded1.filter((r) => r.section === "tree").map((r) => `${r.path}:${r.depth}:${r.isExpanded}`),
			[
				"Archive:0:false",
				"Deep:0:false",
				"Projects:0:true",
				"Projects/Week 2:1:false",
				"Projects/Week 10:1:false",
			],
		);

		// Expand "Projects" and "Projects/Week 2" -> grandchild appears with depth 2 and parentPath.
		const expanded2 = flattenBrowseRows(
			tree,
			quick,
			new Set(["Projects", "Projects/Week 2"]),
			"/ (vault root)",
		);
		const drafts = expanded2.find((r) => r.path === "Projects/Week 2/Drafts");
		assert.ok(drafts);
		assert.equal(drafts.depth, 2);
		assert.equal(drafts.parentPath, "Projects/Week 2");
		assert.equal(drafts.hasChildren, false);

		// Flat browse mode renders all non-root folders as full-path rows without collapsing.
		const flat = flattenBrowseRows(tree, quick, new Set(), "/ (vault root)", "flat");
		assert.deepEqual(
			flat.map((r) => `${r.section}:${r.label}:${r.depth}:${r.hasChildren}`),
			[
				"quick:Projects/Week 2:0:false",
				"quick:Archive:0:false",
				"quick:/ (vault root):0:false",
				"flat:Archive:0:false",
				"flat:Deep:0:false",
				"flat:Deep/Level1:0:false",
				"flat:Deep/Level1/Level2:0:false",
				"flat:Projects:0:false",
				"flat:Projects/Week 2:0:false",
				"flat:Projects/Week 2/Drafts:0:false",
				"flat:Projects/Week 10:0:false",
			],
		);
	});

	it("ranks search results, handles '/' root query, normalizes backslashes, and appends Create folder", () => {
		const folders = ["", "Notes", "Notes/Work", "Archive"];
		const searchable = buildOrderedFolderChoices(folders, "Notes/Work", ["Archive"]);
		const existing = new Set(folders);
		const badges = new Map<string, "default" | "recent">([
			["Notes/Work", "default"],
			["Archive", "recent"],
		]);

		const substringMatcher = (query: string) => (text: string) => {
			const idx = text.toLowerCase().indexOf(query.toLowerCase());
			if (idx < 0) return null;
			return { score: 100 - text.length, matches: [[idx, idx + query.length] as [number, number]] };
		};

		// Root "/" query
		const rootOnly = buildSearchRows(searchable, existing, badges, "/", "/ (vault root)", null, 100);
		assert.equal(rootOnly.length, 1);
		assert.equal(rootOnly[0].path, "");
		assert.equal(rootOnly[0].label, "/ (vault root)");

		// Windows backslash query matching existing folder (no duplicate Create row)
		const matched = buildSearchRows(
			searchable,
			existing,
			badges,
			"Notes\\Work",
			"/ (vault root)",
			substringMatcher("Notes/Work"),
			100,
		);
		assert.equal(matched.length, 1);
		assert.equal(matched[0].path, "Notes/Work");
		assert.equal(matched[0].badge, "default");

		// New nested folder path -> appends Create folder row
		const created = buildSearchRows(
			searchable,
			existing,
			badges,
			"Notes\\NewSub",
			"/ (vault root)",
			substringMatcher("Notes/NewSub"),
			100,
		);
		assert.equal(created.length, 1);
		assert.equal(created[0].path, "Notes/NewSub");
		assert.equal(created[0].badge, "create");

		// Invalid folder path -> never offers Create folder row
		const invalid = buildSearchRows(
			searchable,
			existing,
			badges,
			"Notes/../Escape",
			"/ (vault root)",
			substringMatcher("Notes/../Escape"),
			100,
		);
		assert.equal(invalid.length, 0);
	});

	it("validates folder paths strictly against traversal, control chars, invalid symbols, and trailing dots/spaces", () => {
		assert.equal(isInvalidFolderPath("Notes/Inbox"), false);
		assert.equal(isInvalidFolderPath("中文目录/子目录 1"), false);

		assert.equal(isInvalidFolderPath("Notes/../Secret"), true);
		assert.equal(isInvalidFolderPath("./Notes"), true);
		assert.equal(isInvalidFolderPath("Notes/bad:name"), true);
		assert.equal(isInvalidFolderPath("Notes/bad*name"), true);
		assert.equal(isInvalidFolderPath("Notes/trailing."), true);
		assert.equal(isInvalidFolderPath("Notes/ leading"), true);
		assert.equal(isInvalidFolderPath("Notes/trailing "), true);
		assert.equal(isInvalidFolderPath("Notes/ctrl\x07char"), true);
		assert.equal(isInvalidFolderPath("Notes//Empty"), true);
	});

	it("formats singular/plural/error notices accurately in both English and Chinese", () => {
		const en = getMessages("en");
		const zh = getMessages("zh");

		assert.equal(en.noticeSavedWithAttachments("Notes/a.md", 1), 'Saved to "Notes/a.md" (1 attachment)');
		assert.equal(en.noticeSavedWithAttachments("Notes/a.md", 3), 'Saved to "Notes/a.md" (3 attachments)');
		assert.equal(en.noticeSavedWithMissing("Notes/a.md", 0, 1), 'Saved to "Notes/a.md" (1 attachment missing)');
		assert.equal(en.noticeSavedWithMissing("Notes/a.md", 2, 1), 'Saved to "Notes/a.md" (2 attachments, 1 missing)');
		assert.equal(en.noticeBatchSaved(0, 1, 0), "Failed to save 1 external file.");
		assert.equal(en.noticeBatchSaved(0, 3, 0), "Failed to save 3 external files.");
		assert.equal(en.noticeBatchSaved(2, 1, 4), "Saved 2 external files, 4 attachments, 1 failed");

		assert.equal(zh.noticeBatchSaved(0, 2, 0), "2 个外部文件存入失败。");
		assert.equal(zh.noticeBatchSaved(2, 1, 3), "已存入 2 个外部文件，含 3 个附件，1 个失败");

		// Locale detection via getLanguage()
		(globalThis as Record<string, unknown>).__sefMockLang = "zh-CN";
		assert.equal(detectLocale(), "zh");
		(globalThis as Record<string, unknown>).__sefMockLang = "en";
		assert.equal(detectLocale(), "en");
		assert.ok(MESSAGES.en && MESSAGES.zh);
	});

	it("computes vault containment accurately (case differences, prefix collisions, '..'-prefixed filenames)", async () => {
		const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "sef-vault-inside-"));
		try {
			const vaultDir = path.join(tmp, "Vault");
			const siblingDir = path.join(tmp, "Vault2");
			await fs.mkdir(path.join(vaultDir, "Notes"), { recursive: true });
			await fs.mkdir(siblingDir, { recursive: true });

			const insideFile = path.join(vaultDir, "Notes", "doc.md");
			const dotDotFile = path.join(vaultDir, "..double-dot.md");
			const siblingFile = path.join(siblingDir, "outside.md");
			await fs.writeFile(insideFile, "hi");
			await fs.writeFile(dotDotFile, "hi");
			await fs.writeFile(siblingFile, "hi");

			assert.equal(computeRelativePathIfInside(vaultDir, insideFile), "Notes/doc.md");
			assert.equal(computeRelativePathIfInside(vaultDir, dotDotFile), "..double-dot.md");
			assert.equal(computeRelativePathIfInside(vaultDir, siblingFile), null);
			assert.equal(computeRelativePathIfInside(vaultDir, vaultDir), null);

			if (process.platform === "win32" || process.platform === "darwin") {
				const differentCase = path.join(vaultDir.toLowerCase(), "Notes", "doc.md");
				assert.equal(computeRelativePathIfInside(vaultDir, differentCase), "Notes/doc.md");
			}
		} finally {
			await fs.rm(tmp, { recursive: true, force: true });
		}
	});
});
