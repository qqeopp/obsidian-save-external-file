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
					export class FuzzySuggestModal {
						constructor(app) { this.app = app; this.limit = 100; }
						setPlaceholder() {}
						setInstructions() {}
						open() {}
						onClose() {}
						getSuggestions() { return []; }
					}
					export class FileSystemAdapter {}
					export class FileView {}
					export class TAbstractFile {}
					export class TFile extends TAbstractFile {}
					export class TExternalFile extends TFile {}
					export const Platform = { isDesktopApp: true };
					export function normalizePath(p) { return p.replace(/\\\\/g, "/"); }
					export function renderMatches() {}
					export function getLanguage() { return globalThis.__sefMockLang ?? "en"; }
				`,
			};
		}
		if (
			url.endsWith("/folder-modal.ts") ||
			url.endsWith("/i18n.ts") ||
			url.endsWith("/external-file.ts")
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

const { buildOrderedFolderChoices, isInvalidFolderPath } = await import("../src/folder-modal.ts");
const { MESSAGES, detectLocale, getMessages } = await import("../src/i18n.ts");
const { computeRelativePathIfInside } = await import("../src/external-file.ts");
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
