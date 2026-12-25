import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { builtinModules } from "node:module";
import ts from "typescript";

const ROOT = path.resolve(import.meta.dirname, "..");

const PROPER_NOUNS = new Set([
	"Markdown",
	"PDF",
	"PDFs",
	"Obsidian",
	"Inbox",
	"Attachments",
	"URL",
	"URLs",
	"HTML",
	"YAML",
	"{{filename}}",
]);

const FORBIDDEN_PROMO_WORDS = [
	/\blightweight\b/i,
	/\bblazing(?:ly)?\b/i,
	/\bsuper[\s-]?fast\b/i,
	/\bbest[\s-]?in[\s-]?class\b/i,
	/\bseamless(?:ly)?\b/i,
	/\beffortless(?:ly)?\b/i,
	/\bbuilt\s+per\s+guidelines\b/i,
	/\bplugin\s+guidelines\b/i,
];

function extractMessagesObject(
	sourceFile: ts.SourceFile,
): Map<string, Map<string, { kind: "string" | "function"; text?: string; arity?: number }>> {
	const locales = new Map<
		string,
		Map<string, { kind: "string" | "function"; text?: string; arity?: number }>
	>();

	const unwrap = (expr: ts.Expression): ts.Expression => {
		let cur = expr;
		while (ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isParenthesizedExpression(cur)) {
			cur = cur.expression;
		}
		return cur;
	};

	const visit = (node: ts.Node) => {
		if (
			ts.isVariableDeclaration(node) &&
			ts.isIdentifier(node.name) &&
			node.name.text === "MESSAGES" &&
			node.initializer
		) {
			const obj = unwrap(node.initializer);
			if (ts.isObjectLiteralExpression(obj)) {
				for (const prop of obj.properties) {
					if (!ts.isPropertyAssignment(prop)) continue;
					const localeName = prop.name.getText(sourceFile).replace(/^["']|["']$/g, "");
					const inner = unwrap(prop.initializer);
					if (!ts.isObjectLiteralExpression(inner)) continue;

					const entries = new Map<
						string,
						{ kind: "string" | "function"; text?: string; arity?: number }
					>();
					for (const item of inner.properties) {
						if (!ts.isPropertyAssignment(item)) continue;
						const key = item.name.getText(sourceFile).replace(/^["']|["']$/g, "");
						const val = unwrap(item.initializer);
						if (ts.isStringLiteral(val) || ts.isNoSubstitutionTemplateLiteral(val)) {
							entries.set(key, { kind: "string", text: val.text });
						} else if (ts.isArrowFunction(val) || ts.isFunctionExpression(val)) {
							entries.set(key, { kind: "function", arity: val.parameters.length });
						}
					}
					locales.set(localeName, entries);
				}
			}
		}
		ts.forEachChild(node, visit);
	};

	visit(sourceFile);
	return locales;
}

function assertSentenceCase(key: string, text: string): void {
	// Split into sentences; after the first word of each sentence, capitalized words must be known proper nouns.
	const sentences = text.split(/(?<=[.!?])\s+/);
	for (const sentence of sentences) {
		const words = sentence.trim().split(/\s+/).filter(Boolean);
		for (let i = 1; i < words.length; i++) {
			const stripped = words[i].replace(/^[(["'`]+|[)\]"'`,.;:!?…]+$/g, "");
			if (!stripped) continue;
			if (/^[A-Z][a-z]+$/.test(stripped) && !PROPER_NOUNS.has(stripped)) {
				assert.fail(
					`i18n.en.${key} violates Sentence case on word "${stripped}" in "${text}"`,
				);
			}
		}
	}
}

describe("Obsidian Community Plugin Submission Compliance", () => {
	it("validates manifest.json against official Obsidian community plugin requirements", async () => {
		const manifest = JSON.parse(await fs.readFile(path.join(ROOT, "manifest.json"), "utf8")) as Record<
			string,
			unknown
		>;
		const pkg = JSON.parse(await fs.readFile(path.join(ROOT, "package.json"), "utf8")) as Record<
			string,
			unknown
		>;
		const versions = JSON.parse(await fs.readFile(path.join(ROOT, "versions.json"), "utf8")) as Record<
			string,
			string
		>;

		assert.equal(typeof manifest.id, "string");
		assert.match(String(manifest.id), /^[a-z0-9-]+$/);
		assert.equal(String(manifest.id).includes("obsidian"), false);

		assert.equal(typeof manifest.name, "string");
		assert.equal(/\bobsidian\b/i.test(String(manifest.name)), false);
		assert.equal(/\bplugin\b/i.test(String(manifest.name)), false);

		assert.equal(typeof manifest.version, "string");
		assert.match(String(manifest.version), /^\d+\.\d+\.\d+$/);
		assert.equal(manifest.version, pkg.version);
		assert.equal(versions[String(manifest.version)], manifest.minAppVersion);

		assert.equal(typeof manifest.minAppVersion, "string");
		assert.match(String(manifest.minAppVersion), /^\d+\.\d+\.\d+$/);

		assert.equal(typeof manifest.description, "string");
		const desc = String(manifest.description);
		assert.ok(desc.length > 0 && desc.length <= 250, `Description too long (${desc.length})`);
		assert.ok(desc.endsWith("."), "manifest.description must end with a period");
		assert.equal(/^(?:this|a)\s+plugin\b/i.test(desc), false);
		assert.equal(/\bobsidian\b/i.test(desc), false);
		assert.equal(/\p{Extended_Pictographic}/u.test(desc), false, "No emoji in manifest.description");

		assert.equal(typeof manifest.author, "string");
		const author = String(manifest.author).trim();
		assert.ok(author.length > 0);
		assert.equal(/^(?:obsidian|your name|author name)$/i.test(author), false);

		assert.equal(manifest.isDesktopOnly, true);
	});

	it("includes a valid MIT LICENSE file matching package.json", async () => {
		const licensePath = path.join(ROOT, "LICENSE");
		const license = await fs.readFile(licensePath, "utf8");
		assert.ok(license.includes("MIT License"), "LICENSE must be MIT");
		assert.ok(license.includes("Permission is hereby granted, free of charge"));

		const pkg = JSON.parse(await fs.readFile(path.join(ROOT, "package.json"), "utf8")) as Record<
			string,
			unknown
		>;
		assert.equal(pkg.license, "MIT");
	});

	it("verifies README.md discloses external filesystem access and has no placeholders or promotional copy", async () => {
		const readme = await fs.readFile(path.join(ROOT, "README.md"), "utf8");
		assert.ok(readme.trim().length > 200);

		// Must disclose reading/accessing files outside the vault on local disk.
		assert.match(
			readme,
			/(?:file\s*system|local\s+disk|outside\s+(?:the\s+|your\s+)?vault|privacy|security|permissions)/i,
		);
		assert.match(
			readme,
			/(?:reads?|access(?:es|ing)?)\s+(?:local\s+)?files?\s+outside\s+(?:the\s+|your\s+)?vault|external\s+file\s*system\s+access|local\s+file\s*system\s+access/i,
			"README.md should explicitly disclose local filesystem access outside the vault",
		);

		// No sample placeholders.
		assert.equal(/\b(?:TODO|TBD|Your Name|obsidian-sample-plugin)\b/i.test(readme), false);

		// No promotional/meta fluff.
		for (const pattern of FORBIDDEN_PROMO_WORDS) {
			assert.equal(pattern.test(readme), false, `README.md contains forbidden wording: ${pattern}`);
		}
	});

	it("checks i18n parity, English Sentence case, command naming rules, and settings heading rules", async () => {
		const i18nText = await fs.readFile(path.join(ROOT, "src", "i18n.ts"), "utf8");
		const i18nSf = ts.createSourceFile("i18n.ts", i18nText, ts.ScriptTarget.ES2022, true);
		const locales = extractMessagesObject(i18nSf);

		const zh = locales.get("zh");
		const en = locales.get("en");
		assert.ok(zh, "Missing zh locale");
		assert.ok(en, "Missing en locale");

		const zhKeys = [...zh.keys()].sort();
		const enKeys = [...en.keys()].sort();
		assert.deepEqual(zhKeys, enKeys, "zh and en i18n keys must match exactly");

		for (const key of enKeys) {
			const enEntry = en.get(key);
			const zhEntry = zh.get(key);
			assert.ok(enEntry && zhEntry);
			assert.equal(zhEntry.kind, enEntry.kind, `Kind mismatch for i18n key ${key}`);
			if (enEntry.kind === "function") {
				assert.equal(zhEntry.arity, enEntry.arity, `Arity mismatch for i18n key ${key}`);
			} else if (enEntry.text !== undefined) {
				assertSentenceCase(key, enEntry.text);
				for (const pattern of FORBIDDEN_PROMO_WORDS) {
					assert.equal(
						pattern.test(enEntry.text),
						false,
						`i18n.en.${key} contains promotional wording: ${enEntry.text}`,
					);
				}
			}
		}

		// Verify command IDs and names in src/main.ts
		const manifest = JSON.parse(await fs.readFile(path.join(ROOT, "manifest.json"), "utf8")) as {
			id: string;
			name: string;
		};
		const mainText = await fs.readFile(path.join(ROOT, "src", "main.ts"), "utf8");
		const mainSf = ts.createSourceFile("main.ts", mainText, ts.ScriptTarget.ES2022, true);

		const commandIds: string[] = [];
		const commandNameKeys: string[] = [];

		const visitMain = (node: ts.Node) => {
			if (
				ts.isCallExpression(node) &&
				ts.isPropertyAccessExpression(node.expression) &&
				node.expression.name.text === "addCommand" &&
				node.arguments.length === 1 &&
				ts.isObjectLiteralExpression(node.arguments[0])
			) {
				for (const prop of node.arguments[0].properties) {
					if (!ts.isPropertyAssignment(prop)) continue;
					const propName = prop.name.getText(mainSf);
					if (propName === "id" && ts.isStringLiteral(prop.initializer)) {
						commandIds.push(prop.initializer.text);
					}
					if (propName === "name" && ts.isPropertyAccessExpression(prop.initializer)) {
						commandNameKeys.push(prop.initializer.name.text);
					}
				}
			}
			ts.forEachChild(node, visitMain);
		};
		visitMain(mainSf);

		assert.ok(commandIds.length >= 3, "Expected at least 3 registered commands");
		for (const cmdId of commandIds) {
			assert.equal(
				cmdId.includes(manifest.id),
				false,
				`Command ID "${cmdId}" must not contain plugin ID "${manifest.id}"`,
			);
		}
		for (const nameKey of commandNameKeys) {
			const nameVal = en.get(nameKey)?.text ?? "";
			assert.ok(nameVal.length > 0, `Command name key ${nameKey} not found in i18n.en`);
			assert.equal(
				nameVal.toLowerCase().includes(manifest.name.toLowerCase()),
				false,
				`Command name "${nameVal}" must not contain plugin name "${manifest.name}"`,
			);
		}

		// Verify settings-tab.ts uses Obsidian 1.13+ declarative getSettingDefinitions() and has no forbidden top-level heading.
		const settingsText = await fs.readFile(path.join(ROOT, "src", "settings-tab.ts"), "utf8");
		assert.match(settingsText, /\bgetSettingDefinitions\s*\(/);
		assert.equal(
			/\bdisplay\s*\(\s*\)\s*:\s*void/.test(settingsText),
			false,
			"settings-tab.ts should not use deprecated display() when minAppVersion >= 1.13.0",
		);
		assert.equal(
			/\.setName\(\s*["'](?:General|Settings|Save External File)["']\s*\)\.setHeading\(\)/.test(
				settingsText,
			),
			false,
		);
		assert.equal(
			/type:\s*["']group["'][\s\S]{0,120}(?:heading|name):\s*["'](?:General|Settings|Save External File)["']/.test(
				settingsText,
			),
			false,
		);
	});

	it("ensures source files and styles.css adhere to Obsidian security and scoping guidelines", async () => {
		const srcDir = path.join(ROOT, "src");
		const entries = await fs.readdir(srcDir);
		for (const file of entries) {
			if (!file.endsWith(".ts")) continue;
			const content = await fs.readFile(path.join(srcDir, file), "utf8");
			assert.equal(/\bdebugger\b/.test(content), false, `${file} contains debugger`);
			assert.equal(/\bconsole\.log\s*\(/.test(content), false, `${file} contains console.log`);
			assert.equal(/\.innerHTML\s*=/.test(content), false, `${file} uses innerHTML`);
			assert.equal(/\.outerHTML\s*=/.test(content), false, `${file} uses outerHTML`);
			assert.equal(/\bdocument\.write\s*\(/.test(content), false, `${file} uses document.write`);
			assert.equal(/\(\?<[=!]/.test(content), false, `${file} uses regex lookbehind`);
			assert.equal(
				/\b(?:unlink|unlinkSync|rmSync|rmdir|rmdirSync|writeFile|writeFileSync|trashItem)\b/.test(
					content,
				),
				false,
				`${file} must keep external filesystem access strictly read-only`,
			);
			assert.equal(
				/["'](?:@electron\/remote|electron)["']/.test(content),
				false,
				`${file} must not depend on Electron runtime modules`,
			);
		}

		const css = await fs.readFile(path.join(ROOT, "styles.css"), "utf8");
		assert.equal(/!important/i.test(css), false, "styles.css must not use !important");
		const classMatches = css.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g);
		for (const match of classMatches) {
			assert.ok(
				match[1].startsWith("sef-"),
				`CSS class .${match[1]} in styles.css should be scoped with .sef-`,
			);
		}
	});

	it("validates production main.js bundle integrity, size, and allowed requires", async () => {
		const bundlePath = path.join(ROOT, "main.js");
		const stat = await fs.stat(bundlePath);
		assert.ok(stat.size > 1000 && stat.size < 150_000, `Unexpected bundle size: ${stat.size} bytes`);

		const bundle = await fs.readFile(bundlePath, "utf8");
		assert.equal(/\bdebugger\b/.test(bundle), false, "main.js contains debugger");
		assert.equal(/\bconsole\.log\s*\(/.test(bundle), false, "main.js contains console.log");
		assert.equal(
			bundle.includes("sourceMappingURL=data:"),
			false,
			"Production main.js must not include inline sourcemaps",
		);

		const allowedModules = new Set([
			"obsidian",
			...builtinModules,
			...builtinModules.map((m) => `node:${m}`),
		]);

		const requireRe = /\brequire\(\s*["']([^"']+)["']\s*\)/g;
		for (const match of bundle.matchAll(requireRe)) {
			const mod = match[1];
			assert.ok(
				allowedModules.has(mod),
				`Unexpected runtime require("${mod}") in production main.js`,
			);
		}
	});
});
