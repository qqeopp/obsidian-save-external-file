import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
	applyTextEdits,
	bufferToArrayBuffer,
	computeRelativePosixPath,
	encodeMarkdownPath,
	escapeUnescapedPipes,
	importExternalFileCore,
	normalizeVaultPath,
	sanitizeFileName,
	type VaultAdapter,
	type VaultFileRef,
} from "../src/import-core.ts";
import { parseMarkdownReferences } from "../src/markdown-parser.ts";
import { DEFAULT_SETTINGS, type PluginSettings } from "../src/types.ts";

class DiskTestVault implements VaultAdapter {
	readonly root: string;
	readonly files = new Map<string, VaultFileRef>();
	useMarkdownLinks = false;
	prependBangOnGenerate = false;
	attachmentFolder = "Attachments";
	readBinaryCalls = 0;

	constructor(root: string) {
		this.root = path.resolve(root);
	}

	async seedFile(vaultPath: string, data: string | Buffer): Promise<VaultFileRef> {
		const norm = normalizeVaultPath(vaultPath);
		const diskPath = path.join(this.root, norm);
		await fs.mkdir(path.dirname(diskPath), { recursive: true });
		await fs.writeFile(diskPath, data);
		const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
		return this.register(norm, buf.byteLength);
	}

	private register(norm: string, size: number): VaultFileRef {
		const name = path.posix.basename(norm);
		const ext = path.posix.extname(name);
		const ref: VaultFileRef = {
			path: norm,
			name,
			basename: ext ? name.slice(0, -ext.length) : name,
			extension: ext.replace(/^\./, "").toLowerCase(),
			size,
		};
		this.files.set(norm, ref);
		return ref;
	}

	getVaultPathIfInside(realPath: string): string | null {
		const rel = path.relative(this.root, path.resolve(realPath));
		if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
		return normalizeVaultPath(rel);
	}

	async exists(vaultPath: string): Promise<boolean> {
		const norm = normalizeVaultPath(vaultPath);
		if (this.files.has(norm)) return true;
		try {
			await fs.access(path.join(this.root, norm));
			return true;
		} catch {
			return false;
		}
	}

	getFileByPath(vaultPath: string): VaultFileRef | null {
		return this.files.get(normalizeVaultPath(vaultPath)) ?? null;
	}

	resolveVaultLink(linkpath: string): VaultFileRef | null {
		const norm = normalizeVaultPath(linkpath);
		const exact = this.files.get(norm);
		if (exact) return exact;
		const lower = path.posix.basename(norm).toLowerCase();
		for (const file of this.files.values()) {
			if (file.name.toLowerCase() === lower) return file;
		}
		return null;
	}

	async ensureFolder(folderPath: string): Promise<void> {
		const norm = normalizeVaultPath(folderPath);
		if (!norm) return;
		await fs.mkdir(path.join(this.root, norm), { recursive: true });
	}

	async readBinary(file: VaultFileRef): Promise<ArrayBuffer> {
		this.readBinaryCalls++;
		const buf = await fs.readFile(path.join(this.root, file.path));
		return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
	}

	async readText(vaultPath: string): Promise<string> {
		return fs.readFile(path.join(this.root, normalizeVaultPath(vaultPath)), "utf8");
	}

	async createText(vaultPath: string, data: string): Promise<VaultFileRef> {
		const norm = normalizeVaultPath(vaultPath);
		const diskPath = path.join(this.root, norm);
		await fs.mkdir(path.dirname(diskPath), { recursive: true });
		await fs.writeFile(diskPath, data, "utf8");
		return this.register(norm, Buffer.byteLength(data, "utf8"));
	}

	async modifyText(file: VaultFileRef, data: string): Promise<VaultFileRef> {
		return this.createText(file.path, data);
	}

	async createBinary(vaultPath: string, data: ArrayBuffer): Promise<VaultFileRef> {
		const norm = normalizeVaultPath(vaultPath);
		const diskPath = path.join(this.root, norm);
		await fs.mkdir(path.dirname(diskPath), { recursive: true });
		const buf = Buffer.from(data);
		await fs.writeFile(diskPath, buf);
		return this.register(norm, buf.byteLength);
	}

	async modifyBinary(file: VaultFileRef, data: ArrayBuffer): Promise<VaultFileRef> {
		return this.createBinary(file.path, data);
	}

	async getAvailablePathForAttachment(filename: string): Promise<string> {
		const dir = normalizeVaultPath(this.attachmentFolder);
		await this.ensureFolder(dir);
		const baseCandidate = dir ? `${dir}/${filename}` : filename;
		if (!(await this.exists(baseCandidate))) {
			return baseCandidate;
		}
		const ext = path.posix.extname(filename);
		const base = ext ? filename.slice(0, -ext.length) : filename;
		for (let i = 1; i < 100; i++) {
			const candidate = dir ? `${dir}/${base} ${i}${ext}` : `${base} ${i}${ext}`;
			if (!(await this.exists(candidate))) return candidate;
		}
		throw new Error("exhausted");
	}

	generateMarkdownLink(
		file: VaultFileRef,
		sourcePath: string,
		subpath?: string,
		alias?: string,
	): string {
		const sp = subpath ?? "";
		let link: string;
		if (this.useMarkdownLinks) {
			const fromDir = path.posix.dirname(sourcePath);
			const rel = fromDir === "." ? file.path : path.posix.relative(fromDir, file.path);
			const encoded = rel.replace(/ /g, "%20");
			link = `[${alias || file.name}](${encoded}${sp})`;
		} else {
			const target = `${this.fileToLinktext(file)}${sp}`;
			link = alias ? `[[${target}|${alias}]]` : `[[${target}]]`;
		}
		return this.prependBangOnGenerate ? `!${link}` : link;
	}

	fileToLinktext(file: VaultFileRef): string {
		let count = 0;
		for (const f of this.files.values()) {
			if (f.name.toLowerCase() === file.name.toLowerCase()) count++;
		}
		return count === 1 ? file.name : file.path;
	}
}

describe("importExternalFileCore", () => {
	let tempRoot = "";
	let externalDir = "";
	let vaultDir = "";
	let vault: DiskTestVault;

	beforeEach(async () => {
		tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "sef-import-"));
		externalDir = path.join(tempRoot, "external");
		vaultDir = path.join(tempRoot, "vault");
		await fs.mkdir(externalDir, { recursive: true });
		await fs.mkdir(vaultDir, { recursive: true });
		vault = new DiskTestVault(vaultDir);
	});

	afterEach(async () => {
		if (tempRoot) {
			await fs.rm(tempRoot, { recursive: true, force: true });
		}
	});

	it("imports an external Markdown note with all attachment types, deduplicates, and rewrites links", async () => {
		await vault.seedFile("Existing/vault-pic.png", Buffer.from("existing-vault-img"));

		const mdPath = path.join(externalDir, "课程论文.md");
		await fs.mkdir(path.join(externalDir, "assets"), { recursive: true });
		await fs.mkdir(path.join(externalDir, "课程论文.assets"), { recursive: true });
		await fs.mkdir(path.join(externalDir, "docs"), { recursive: true });

		await fs.writeFile(path.join(externalDir, "assets", "图 1.png"), Buffer.from("png-1"));
		await fs.writeFile(path.join(externalDir, "assets", "cover.jpg"), Buffer.from("jpg-cover"));
		await fs.writeFile(path.join(externalDir, "课程论文.assets", "chart.png"), Buffer.from("chart-png"));
		await fs.writeFile(path.join(externalDir, "docs", "paper.pdf"), Buffer.from("%PDF-1.7-body"));
		await fs.writeFile(path.join(externalDir, "docs", "thumb.png"), Buffer.from("thumb-png"));
		await fs.writeFile(path.join(externalDir, "ch2.md"), "# Chapter 2");

		const content = [
			"---",
			"title: Anatomy",
			"version: 1.0.0",
			"rating: 4.5",
			"email: author@example.com",
			"cover: ./assets/cover.jpg",
			"---",
			"",
			"![结构图](./assets/%E5%9B%BE%201.png)",
			"Repeated: ![](./assets/%E5%9B%BE%201.png)",
			"Backslash dup: ![](assets\\图 1.png)",
			"SameBasename: ![图 1](./assets/%E5%9B%BE%201.png)",
			'Typora: <img src="课程论文.assets/chart.png" alt="Chart" width="420" />',
			"Wikilink: ![[chart.png|300]]",
			"PDF link: [Study](./docs/paper.pdf#page=4)",
			"Nested: [![thumb](./docs/thumb.png)](./docs/paper.pdf)",
			'| Col | <img src="课程论文.assets/chart.png" width="200" /> | ![Alt|150](./assets/%E5%9B%BE%201.png) | ![[chart.png\\|100]] |',
			"Ref: [Paper][p1]",
			"[p1]: ./docs/paper.pdf",
			"Vault existing: ![[vault-pic.png]]",
			"Linked note: [Ch2](./ch2.md)",
			"Missing: ![missing](./assets/ghost.png)",
			"Missing dup: ![missing2](./assets/ghost.png)",
			"```md",
			"![not-rewritten](./assets/cover.jpg)",
			"```",
		].join("\n");
		await fs.writeFile(mdPath, content, "utf8");

		const { summary } = await importExternalFileCore(
			vault,
			{ realPath: mdPath, name: "课程论文.md", extension: "md" },
			"Inbox/Study",
			{ ...DEFAULT_SETTINGS },
		);

		assert.equal(summary.savedPath, "Inbox/Study/课程论文.md");
		// 5 unique local attachments: cover.jpg, 图 1.png, chart.png, paper.pdf, thumb.png
		assert.equal(summary.attachmentsImported, 5);
		// Only 1 unique missing attachment (ghost.png); frontmatter numbers/emails must NOT count as missing.
		assert.equal(summary.attachmentsMissing, 1);
		assert.equal(summary.alreadyInVault, false);

		const savedMd = await vault.readText("Inbox/Study/课程论文.md");
		assert.ok(savedMd.includes("cover: Attachments/cover.jpg"));
		assert.ok(savedMd.includes("![[图 1.png|结构图]]"));
		assert.ok(savedMd.includes("Repeated: ![[图 1.png]]"));
		assert.ok(savedMd.includes("Backslash dup: ![[图 1.png]]"));
		assert.ok(savedMd.includes("SameBasename: ![[图 1.png]]"));
		assert.ok(savedMd.includes("Typora: ![[chart.png|Chart|420]]"));
		assert.ok(savedMd.includes("Wikilink: ![[chart.png|300]]"));
		assert.ok(savedMd.includes("PDF link: [[paper.pdf#page=4|Study]]"));
		assert.ok(
			savedMd.includes("Nested: [![thumb](../../Attachments/thumb.png)](../../Attachments/paper.pdf)"),
		);
		assert.ok(
			savedMd.includes(
				"| Col | ![[chart.png\\|200]] | ![[图 1.png\\|Alt\\|150]] | ![[chart.png\\|100]] |",
			),
		);
		assert.ok(savedMd.includes("[p1]: ../../Attachments/paper.pdf"));
		assert.ok(savedMd.includes("Vault existing: ![[vault-pic.png]]"));
		assert.ok(savedMd.includes("Linked note: [Ch2](./ch2.md)"));
		assert.ok(savedMd.includes("Missing: ![missing](./assets/ghost.png)"));
		assert.ok(savedMd.includes("![not-rewritten](./assets/cover.jpg)"));
	});

	it("handles all 4 attachmentLocationMode options (vault, same-folder, subfolder with {{filename}}, specified)", async () => {
		const mdPath = path.join(externalDir, "guide.md");
		await fs.writeFile(path.join(externalDir, "hero.png"), Buffer.from("hero-bytes"));
		await fs.writeFile(mdPath, "![Hero](./hero.png)\n", "utf8");

		// 1. vault
		const rVault = await importExternalFileCore(
			vault,
			{ realPath: mdPath, name: "guide.md", extension: "md" },
			"Modes/Vault",
			{ ...DEFAULT_SETTINGS, attachmentLocationMode: "vault" },
		);
		assert.equal(rVault.summary.savedPath, "Modes/Vault/guide.md");
		assert.ok(vault.getFileByPath("Attachments/hero.png"));

		// 2. same-folder
		const rSame = await importExternalFileCore(
			vault,
			{ realPath: mdPath, name: "guide.md", extension: "md" },
			"Modes/Same",
			{ ...DEFAULT_SETTINGS, attachmentLocationMode: "same-folder" },
		);
		assert.equal(rSame.summary.savedPath, "Modes/Same/guide.md");
		assert.ok(vault.getFileByPath("Modes/Same/hero.png"));

		// 3. subfolder with {{filename}}
		const rSub = await importExternalFileCore(
			vault,
			{ realPath: mdPath, name: "guide.md", extension: "md" },
			"Modes/Sub",
			{
				...DEFAULT_SETTINGS,
				attachmentLocationMode: "subfolder",
				attachmentSubfolder: "{{filename}}.assets",
				linkRewriteMode: "preserve",
			},
		);
		assert.equal(rSub.summary.savedPath, "Modes/Sub/guide.md");
		assert.ok(vault.getFileByPath("Modes/Sub/guide.assets/hero.png"));
		assert.equal(await vault.readText("Modes/Sub/guide.md"), "![Hero](guide.assets/hero.png)\n");

		// 4. specified folder
		const rSpec = await importExternalFileCore(
			vault,
			{ realPath: mdPath, name: "guide.md", extension: "md" },
			"Modes/Specified",
			{
				...DEFAULT_SETTINGS,
				attachmentLocationMode: "specified",
				attachmentFolder: "CustomMedia/Images",
			},
		);
		assert.equal(rSpec.summary.savedPath, "Modes/Specified/guide.md");
		assert.ok(vault.getFileByPath("CustomMedia/Images/hero.png"));

		// 5. subfolder setting with ".." traversal segments must stay safely inside the vault
		const rSafeSub = await importExternalFileCore(
			vault,
			{ realPath: mdPath, name: "guide.md", extension: "md" },
			"Modes/SafeSub",
			{
				...DEFAULT_SETTINGS,
				attachmentLocationMode: "subfolder",
				attachmentSubfolder: "../../escaped/{{filename}}",
			},
		);
		assert.equal(rSafeSub.summary.savedPath, "Modes/SafeSub/guide.md");
		assert.equal(rSafeSub.summary.attachmentsImported, 1);
		const savedFilePaths = [...vault.files.keys()];
		for (const p of savedFilePaths) {
			assert.equal(p.includes(".."), false, `Vault path must not contain '..': ${p}`);
		}
	});

	it("supports preserve link rewrite mode across markdown links, wikilinks, and HTML tags", async () => {
		const mdPath = path.join(externalDir, "preserve.md");
		await fs.writeFile(path.join(externalDir, "hero image.png"), Buffer.from("hero-bytes"));
		await fs.writeFile(path.join(externalDir, "doc.pdf"), Buffer.from("%PDF-1.4"));
		const content = [
			"![Hero](./hero%20image.png)",
			"[Spec](<./doc.pdf#page=2>)",
			"![[  hero image.png  | 300 ]]",
			'<img src="./hero%20image.png" class="rounded" width="320" />',
		].join("\n");
		await fs.writeFile(mdPath, content, "utf8");

		const settings: PluginSettings = {
			...DEFAULT_SETTINGS,
			attachmentLocationMode: "subfolder",
			attachmentSubfolder: "{{filename}}.assets",
			linkRewriteMode: "preserve",
		};

		await importExternalFileCore(
			vault,
			{ realPath: mdPath, name: "preserve.md", extension: "md" },
			"Docs",
			settings,
		);

		const savedMd = await vault.readText("Docs/preserve.md");
		assert.ok(savedMd.includes("![Hero](preserve.assets/hero%20image.png)"));
		assert.ok(savedMd.includes("[Spec](<preserve.assets/doc.pdf#page=2>)"));
		assert.ok(savedMd.includes("![[hero image.png| 300 ]]"));
		assert.ok(
			savedMd.includes('<img src="preserve.assets/hero%20image.png" class="rounded" width="320" />'),
		);
	});

	it("skips attachment import completely when importAttachments is false", async () => {
		const mdPath = path.join(externalDir, "no-att.md");
		await fs.writeFile(path.join(externalDir, "pic.png"), Buffer.from("png"));
		const original = "![Pic](./pic.png)\n";
		await fs.writeFile(mdPath, original, "utf8");

		const { summary } = await importExternalFileCore(
			vault,
			{ realPath: mdPath, name: "no-att.md", extension: "md" },
			"Notes",
			{ ...DEFAULT_SETTINGS, importAttachments: false },
		);

		assert.equal(summary.attachmentsImported, 0);
		assert.equal(summary.attachmentsReused, 0);
		assert.equal(summary.attachmentsMissing, 0);
		assert.equal(vault.getFileByPath("Attachments/pic.png"), null);
		assert.equal(await vault.readText("Notes/no-att.md"), original);
	});

	it("disambiguates same-name different-content files and reuses identical attachments efficiently", async () => {
		const mdPath = path.join(externalDir, "dupe.md");
		await fs.mkdir(path.join(externalDir, "a"), { recursive: true });
		await fs.mkdir(path.join(externalDir, "b"), { recursive: true });
		await fs.writeFile(path.join(externalDir, "a", "pic.png"), Buffer.from("content-A"));
		await fs.writeFile(path.join(externalDir, "b", "pic.png"), Buffer.from("content-B-longer"));
		await fs.writeFile(mdPath, "![A](./a/pic.png)\n![B](./b/pic.png)\n", "utf8");

		vault.readBinaryCalls = 0;
		const first = await importExternalFileCore(
			vault,
			{ realPath: mdPath, name: "dupe.md", extension: "md" },
			"Notes",
			{ ...DEFAULT_SETTINGS, reuseIdenticalAttachments: true },
		);
		assert.equal(first.summary.attachmentsImported, 2);
		assert.ok(vault.getFileByPath("Attachments/pic.png"));
		assert.ok(vault.getFileByPath("Attachments/pic 1.png"));
		// Size differs ("content-A" vs "content-B-longer"), so readBinary must NOT be called to compare!
		assert.equal(vault.readBinaryCalls, 0);

		// Import a second note referencing both a/pic.png and b/pic.png -> reuses both deterministic slots!
		const mdPath2 = path.join(externalDir, "second.md");
		await fs.writeFile(mdPath2, "![SameA](./a/pic.png)\n![SameB](./b/pic.png)\n", "utf8");
		const second = await importExternalFileCore(
			vault,
			{ realPath: mdPath2, name: "second.md", extension: "md" },
			"Notes",
			{ ...DEFAULT_SETTINGS, reuseIdenticalAttachments: true },
		);
		assert.equal(second.summary.attachmentsImported, 0);
		assert.equal(second.summary.attachmentsReused, 2);

		// With reuseIdenticalAttachments: false -> allocates new files instead of reusing.
		const third = await importExternalFileCore(
			vault,
			{ realPath: mdPath2, name: "third.md", extension: "md" },
			"Notes",
			{ ...DEFAULT_SETTINGS, reuseIdenticalAttachments: false },
		);
		assert.equal(third.summary.attachmentsImported, 2);
		assert.equal(third.summary.attachmentsReused, 0);
		assert.ok(vault.getFileByPath("Attachments/pic 2.png"));
		assert.ok(vault.getFileByPath("Attachments/pic 3.png"));
	});

	it("imports binary PDF files losslessly, auto-renames on conflict, and handles overwrite", async () => {
		const pdfBytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x00, 0xff, 0x10]);
		const pdfPath = path.join(externalDir, "paper.pdf");
		await fs.writeFile(pdfPath, pdfBytes);

		const r1 = await importExternalFileCore(
			vault,
			{ realPath: pdfPath, name: "paper.pdf", extension: "pdf" },
			"Papers",
			{ ...DEFAULT_SETTINGS, conflictPolicy: "rename" },
		);
		assert.equal(r1.summary.savedPath, "Papers/paper.pdf");
		const copied = Buffer.from(await vault.readBinary(r1.file));
		assert.equal(Buffer.compare(copied, pdfBytes), 0);

		const r2 = await importExternalFileCore(
			vault,
			{ realPath: pdfPath, name: "paper.pdf", extension: "pdf" },
			"Papers",
			{ ...DEFAULT_SETTINGS, conflictPolicy: "rename" },
		);
		assert.equal(r2.summary.savedPath, "Papers/paper 1.pdf");

		const updatedPdf = Buffer.from("%PDF-2.0-new");
		await fs.writeFile(pdfPath, updatedPdf);
		const r3 = await importExternalFileCore(
			vault,
			{ realPath: pdfPath, name: "paper.pdf", extension: "pdf" },
			"Papers",
			{ ...DEFAULT_SETTINGS, conflictPolicy: "overwrite" },
		);
		assert.equal(r3.summary.savedPath, "Papers/paper.pdf");
		const overwritten = Buffer.from(await vault.readBinary(r3.file));
		assert.equal(Buffer.compare(overwritten, updatedPdf), 0);

		// Overwrite policy when an existing folder occupies the exact target path must not crash.
		await vault.ensureFolder("FolderConflict/paper.pdf");
		const r4 = await importExternalFileCore(
			vault,
			{ realPath: pdfPath, name: "paper.pdf", extension: "pdf" },
			"FolderConflict",
			{ ...DEFAULT_SETTINGS, conflictPolicy: "overwrite" },
		);
		assert.equal(r4.summary.savedPath, "FolderConflict/paper 1.pdf");
	});

	it("sanitizes filenames with invalid characters, control chars, and trailing dots/spaces", async () => {
		const srcPath = path.join(externalDir, "raw.md");
		await fs.writeFile(srcPath, "hello", "utf8");

		const res1 = await importExternalFileCore(
			vault,
			{ realPath: srcPath, name: 'bad:name*?"<>|\x01.md', extension: "md" },
			"Sanitized",
			{ ...DEFAULT_SETTINGS },
		);
		assert.equal(res1.summary.savedPath.startsWith("Sanitized/"), true);
		assert.equal(/[\\:*?"<>|\x00-\x1f]/.test(path.posix.basename(res1.summary.savedPath)), false);

		const res2 = await importExternalFileCore(
			vault,
			{ realPath: srcPath, name: "trailing. . .", extension: "txt", liveText: "plain" },
			"Sanitized",
			{ ...DEFAULT_SETTINGS },
		);
		const base2 = path.posix.basename(res2.summary.savedPath);
		assert.equal(/[. ]$/.test(base2), false, `Filename should not end with dot/space: ${base2}`);
		assert.notEqual(base2, ".");
		assert.notEqual(base2, "..");
	});

	it("captures live unsaved editor content (md and non-md) and detects files already inside the vault", async () => {
		const mdPath = path.join(externalDir, "draft.md");
		await fs.writeFile(mdPath, "old disk content", "utf8");
		await fs.writeFile(path.join(externalDir, "live-pic.png"), Buffer.from("live-png"));

		const liveRes = await importExternalFileCore(
			vault,
			{
				realPath: mdPath,
				name: "draft.md",
				extension: "md",
				liveText: "fresh unsaved content ![Live](./live-pic.png)",
			},
			"",
			{ ...DEFAULT_SETTINGS },
		);
		assert.equal(liveRes.summary.attachmentsImported, 1);
		assert.equal(
			await vault.readText(liveRes.summary.savedPath),
			"fresh unsaved content ![[live-pic.png|Live]]",
		);

		// Non-Markdown TextFileView liveText (e.g. .canvas)
		const canvasPath = path.join(externalDir, "board.canvas");
		await fs.writeFile(canvasPath, '{"nodes":[]}', "utf8");
		const canvasRes = await importExternalFileCore(
			vault,
			{
				realPath: canvasPath,
				name: "board.canvas",
				extension: "canvas",
				liveText: '{"nodes":[{"id":"1"}]}',
			},
			"Canvas",
			{ ...DEFAULT_SETTINGS },
		);
		assert.equal(await vault.readText(canvasRes.summary.savedPath), '{"nodes":[{"id":"1"}]}');

		// File already physically inside vault:
		const existing = await vault.seedFile("Existing/inside.pdf", Buffer.from("pdf"));
		const insideRes = await importExternalFileCore(
			vault,
			{
				realPath: path.join(vaultDir, "Existing", "inside.pdf"),
				name: "inside.pdf",
				extension: "pdf",
			},
			"Inbox",
			{ ...DEFAULT_SETTINGS },
		);
		assert.equal(insideRes.summary.alreadyInVault, true);
		assert.equal(insideRes.summary.savedPath, existing.path);
	});

	it("works cleanly with standard Markdown links, vault-resident attachments, and defensive '!' normalization", async () => {
		vault.useMarkdownLinks = true;
		const existingPic = await vault.seedFile("Shared/existing.png", Buffer.from("shared-bytes"));

		const mdPath = path.join(externalDir, "md-links.md");
		await fs.writeFile(path.join(externalDir, "local.pdf"), Buffer.from("%PDF-1.4"));
		const existingDiskPath = path.join(vaultDir, "Shared", "existing.png").replace(/\\/g, "/");
		await fs.writeFile(
			mdPath,
			`> ![Diagram](${existingDiskPath})\n    - [Spec](./local.pdf#page=2)\n`,
			"utf8",
		);

		const res = await importExternalFileCore(
			vault,
			{ realPath: mdPath, name: "md-links.md", extension: "md" },
			"Notes/Work",
			{ ...DEFAULT_SETTINGS },
		);

		assert.equal(res.summary.attachmentsImported, 1);
		assert.equal(res.summary.attachmentsReused, 1);
		const saved = await vault.readText("Notes/Work/md-links.md");
		assert.ok(saved.includes("> ![Diagram](../../Shared/existing.png)"));
		assert.ok(saved.includes("    - [Spec](../../Attachments/local.pdf#page=2)"));
		assert.equal(existingPic.path, "Shared/existing.png");

		// Simulate Obsidian's generateMarkdownLink prepending '!' for attachments:
		// must NOT produce '!![[...]]' and must still escape table pipes and keep non-embeds un-banged.
		vault.useMarkdownLinks = false;
		vault.prependBangOnGenerate = true;
		const bangMd = path.join(externalDir, "bang-check.md");
		await fs.writeFile(
			bangMd,
			"| Col | ![Pic|200](./local.pdf) |\n[Download](./local.pdf)\n",
			"utf8",
		);
		const bangRes = await importExternalFileCore(
			vault,
			{ realPath: bangMd, name: "bang-check.md", extension: "md" },
			"Notes",
			{ ...DEFAULT_SETTINGS },
		);
		const savedBang = await vault.readText(bangRes.summary.savedPath);
		assert.equal(savedBang.includes("!![["), false, `Double bang detected: ${savedBang}`);
		assert.ok(savedBang.includes("| Col | ![[local.pdf\\|Pic\\|200]] |"), savedBang);
		assert.ok(savedBang.includes("\n[[local.pdf|Download]]\n"), savedBang);
	});

	it("exports reliable path, encoding, pipe-escaping, sanitization, buffer, and edit helpers", () => {
		assert.equal(normalizeVaultPath("  \\Inbox//Sub\\ "), "Inbox/Sub");
		assert.equal(normalizeVaultPath("/"), "");
		assert.equal(normalizeVaultPath("."), "");

		assert.equal(sanitizeFileName("CON.pdf"), "CON_.pdf");
		assert.equal(sanitizeFileName("nul"), "nul_");
		assert.equal(sanitizeFileName(".png"), "Untitled.png");
		assert.equal(sanitizeFileName("..."), "Untitled");
		assert.equal(sanitizeFileName("note . . "), "note");

		assert.equal(escapeUnescapedPipes("a|b"), "a\\|b");
		assert.equal(escapeUnescapedPipes("a\\|b"), "a\\|b");
		assert.equal(escapeUnescapedPipes("a\\\\|b"), "a\\\\\\|b");
		assert.equal(escapeUnescapedPipes("a\\\\\\|b"), "a\\\\\\|b");

		assert.equal(computeRelativePosixPath("Notes/Work/a.md", "Attachments/pic.png"), "../../Attachments/pic.png");
		assert.equal(computeRelativePosixPath("a.md", "Attachments/pic.png"), "Attachments/pic.png");

		assert.equal(
			encodeMarkdownPath("dir/my (1) #a?b 50%.png"),
			"dir/my%20%281%29%20%23a%3Fb%2050%25.png",
		);

		assert.equal(
			applyTextEdits("abcdef", [
				{ start: 4, end: 5, replacement: "E" },
				{ start: 1, end: 2, replacement: "B" },
			]),
			"aBcdEf",
		);

		const sliceBuf = Buffer.from([1, 2, 3, 4, 5]).subarray(1, 4);
		const ab = bufferToArrayBuffer(sliceBuf);
		assert.deepEqual(Array.from(new Uint8Array(ab)), [2, 3, 4]);
	});

	it("parses a ~500KB Markdown document with 2,000+ mixed references (including HTML tags) in linear time", () => {
		const chunks: string[] = [
			"---\ntitle: Large Benchmark\ncover: ./cover.png\n---\n\n",
		];
		const filler = "Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(3);

		for (let i = 0; i < 500; i++) {
			chunks.push(
				`## Section ${i}\n`,
				`${filler} Price is $100 and formula $x_${i} + y$.\n`,
				`![Figure ${i}](./assets/fig-${i}.png "Fig ${i}")\n`,
				`![[wiki-${i}.png|300]]\n`,
				`<a href="./docs/doc-${i}.pdf">Doc ${i}</a>\n`,
				`<img src="./html/img-${i}.webp" width="400" />\n`,
				"```ts\nconst ignored = '![no](skip.png)';\n```\n\n",
			);
		}

		const largeMd = chunks.join("");
		assert.ok(largeMd.length >= 200_000, `Expected large doc, got ${largeMd.length} bytes`);

		const t0 = performance.now();
		const refs = parseMarkdownReferences(largeMd);
		const elapsed = performance.now() - t0;

		// 1 frontmatter + 500 * 4 body refs = 2001 refs
		assert.equal(refs.length, 2001);
		assert.ok(elapsed < 500, `Expected linear parse < 500ms, took ${elapsed.toFixed(1)}ms`);
	});
});
