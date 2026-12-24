import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import {
	AttachmentResolver,
	normalizePathKey,
	safeDecodeURIComponent,
} from "../src/attachment-resolver.ts";

describe("AttachmentResolver", () => {
	let tempRoot = "";
	let notePath = "";

	before(async () => {
		tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "sef-resolver-"));
		notePath = path.join(tempRoot, "notes", "report.md");

		await fs.mkdir(path.join(tempRoot, "notes", "assets"), { recursive: true });
		await fs.mkdir(path.join(tempRoot, "notes", "attachments"), { recursive: true });
		await fs.mkdir(path.join(tempRoot, "notes", "report.assets"), { recursive: true });
		await fs.mkdir(path.join(tempRoot, "notes", "report"), { recursive: true });
		await fs.mkdir(path.join(tempRoot, "notes", "nested", "sub"), { recursive: true });
		await fs.mkdir(path.join(tempRoot, "notes", "deep", "l1", "l2", "l3"), { recursive: true });
		await fs.mkdir(path.join(tempRoot, "notes", ".git"), { recursive: true });
		await fs.mkdir(path.join(tempRoot, "notes", "node_modules", "pkg"), { recursive: true });
		await fs.mkdir(path.join(tempRoot, "notes", ".hidden"), { recursive: true });
		await fs.mkdir(path.join(tempRoot, "shared"), { recursive: true });
		await fs.mkdir(path.join(tempRoot, "assets"), { recursive: true });

		await fs.writeFile(notePath, "# Report");
		await fs.writeFile(path.join(tempRoot, "notes", "other.md"), "# Other");
		await fs.writeFile(path.join(tempRoot, "notes", "other.markdown"), "# Other Markdown");
		await fs.writeFile(path.join(tempRoot, "notes", "assets", "图片 1.png"), "png-data");
		await fs.writeFile(path.join(tempRoot, "notes", "assets", "paper.pdf"), "pdf-data");
		await fs.writeFile(path.join(tempRoot, "notes", "assets", "C# guide.pdf"), "csharp-pdf");
		await fs.writeFile(path.join(tempRoot, "notes", "assets", "diagram(1).png"), "paren-png");
		await fs.writeFile(path.join(tempRoot, "notes", "assets", "100% legit.png"), "percent-png");
		await fs.writeFile(path.join(tempRoot, "notes", "attachments", "clip.mp3"), "mp3-data");
		await fs.writeFile(path.join(tempRoot, "notes", "report.assets", "typora-fig.png"), "typora");
		await fs.writeFile(path.join(tempRoot, "notes", "report", "note-folder-img.jpg"), "note-dir");
		await fs.writeFile(path.join(tempRoot, "notes", "nested", "sub", "deep.svg"), "<svg/>");
		await fs.writeFile(path.join(tempRoot, "notes", "deep", "l1", "l2", "l3", "too-deep.png"), "deep");
		await fs.writeFile(path.join(tempRoot, "notes", ".git", "git-ignored.png"), "git");
		await fs.writeFile(path.join(tempRoot, "notes", "node_modules", "pkg", "nm-ignored.png"), "nm");
		await fs.writeFile(path.join(tempRoot, "notes", ".hidden", "hidden-ignored.png"), "hidden");
		await fs.writeFile(path.join(tempRoot, "shared", "logo.png"), "logo");
		await fs.writeFile(path.join(tempRoot, "assets", "parent-asset.webp"), "parent");
	});

	after(async () => {
		if (tempRoot) {
			await fs.rm(tempRoot, { recursive: true, force: true });
		}
	});

	it("resolves URL-encoded CJK, spaces, malformed percent literals, backslashes, parent traversal, absolute paths, and file:// URIs", async () => {
		const resolver = new AttachmentResolver(notePath);

		const chinese = await resolver.resolve("./assets/%E5%9B%BE%E7%89%87%201.png", false, true);
		assert.equal(chinese.status, "found");
		assert.equal(chinese.attachment.realPath, path.join(tempRoot, "notes", "assets", "图片 1.png"));

		const literalPercent = await resolver.resolve("./assets/100% legit.png", false, true);
		assert.equal(literalPercent.status, "found");
		assert.equal(
			literalPercent.attachment.realPath,
			path.join(tempRoot, "notes", "assets", "100% legit.png"),
		);

		const backslash = await resolver.resolve("assets\\paper.pdf#page=4", false, false);
		assert.equal(backslash.status, "found");
		assert.equal(backslash.attachment.realPath, path.join(tempRoot, "notes", "assets", "paper.pdf"));
		assert.equal(backslash.attachment.subpath, "#page=4");

		const parent = await resolver.resolve("../shared/logo.png", false, true);
		assert.equal(parent.status, "found");
		assert.equal(parent.attachment.realPath, path.join(tempRoot, "shared", "logo.png"));

		const absPath = path.join(tempRoot, "shared", "logo.png");
		const fromAbs = await resolver.resolve(absPath, false, true);
		assert.equal(fromAbs.status, "found");
		assert.equal(fromAbs.attachment.realPath, absPath);

		const fileUri = pathToFileURL(path.join(tempRoot, "notes", "assets", "图片 1.png")).href;
		const fromUri = await resolver.resolve(fileUri, false, true);
		assert.equal(fromUri.status, "found");
		assert.equal(fromUri.attachment.realPath, path.join(tempRoot, "notes", "assets", "图片 1.png"));

		const localhostUri = fileUri.replace(/^file:\/\/\//i, "file://localhost/");
		const fromLocalhost = await resolver.resolve(localhostUri, false, true);
		assert.equal(fromLocalhost.status, "found");
		assert.equal(
			fromLocalhost.attachment.realPath,
			path.join(tempRoot, "notes", "assets", "图片 1.png"),
		);
	});

	it("handles literal '#' in filenames, '#fragment' subpaths, and '?query' suffixes", async () => {
		const resolver = new AttachmentResolver(notePath);

		const literalHash = await resolver.resolve("./assets/C# guide.pdf", false, false);
		assert.equal(literalHash.status, "found");
		assert.equal(
			literalHash.attachment.realPath,
			path.join(tempRoot, "notes", "assets", "C# guide.pdf"),
		);
		assert.equal(literalHash.attachment.subpath, "");

		const literalHashWithSubpath = await resolver.resolve("./assets/C# guide.pdf#page=2", false, false);
		assert.equal(literalHashWithSubpath.status, "found");
		assert.equal(
			literalHashWithSubpath.attachment.realPath,
			path.join(tempRoot, "notes", "assets", "C# guide.pdf"),
		);
		assert.equal(literalHashWithSubpath.attachment.subpath, "#page=2");

		const escapedParens = await resolver.resolve("./assets/diagram\\(1\\).png", false, true);
		assert.equal(escapedParens.status, "found");
		assert.equal(
			escapedParens.attachment.realPath,
			path.join(tempRoot, "notes", "assets", "diagram(1).png"),
		);

		const queryOnly = await resolver.resolve("./assets/paper.pdf?v=2", false, false);
		assert.equal(queryOnly.status, "found");
		assert.equal(queryOnly.attachment.realPath, path.join(tempRoot, "notes", "assets", "paper.pdf"));
		assert.equal(queryOnly.attachment.subpath, "");

		const queryAndHash = await resolver.resolve("./assets/paper.pdf?v=2#page=7", false, false);
		assert.equal(queryAndHash.status, "found");
		assert.equal(
			queryAndHash.attachment.realPath,
			path.join(tempRoot, "notes", "assets", "paper.pdf"),
		);
		assert.equal(queryAndHash.attachment.subpath, "#page=7");

		if (process.platform !== "win32") {
			const qFile = path.join(tempRoot, "notes", "assets", "what?.png");
			await fs.writeFile(qFile, "q-data");
			const literalQ = await resolver.resolve("./assets/what?.png", false, true);
			assert.equal(literalQ.status, "found");
			assert.equal(literalQ.attachment.realPath, qFile);
		}
	});

	it("resolves bare wikilinks in <note>.assets/, <note>/, sibling assets/attachments, and nested folders while skipping excluded dirs", async () => {
		const resolver = new AttachmentResolver(notePath);

		const typora = await resolver.resolve("typora-fig.png", true, true);
		assert.equal(typora.status, "found");
		assert.equal(
			typora.attachment.realPath,
			path.join(tempRoot, "notes", "report.assets", "typora-fig.png"),
		);

		const noteFolder = await resolver.resolve("note-folder-img.jpg", true, true);
		assert.equal(noteFolder.status, "found");
		assert.equal(
			noteFolder.attachment.realPath,
			path.join(tempRoot, "notes", "report", "note-folder-img.jpg"),
		);

		const attachmentsDir = await resolver.resolve("clip.mp3", true, true);
		assert.equal(attachmentsDir.status, "found");
		assert.equal(
			attachmentsDir.attachment.realPath,
			path.join(tempRoot, "notes", "attachments", "clip.mp3"),
		);

		const parentAssets = await resolver.resolve("parent-asset.webp", true, true);
		assert.equal(parentAssets.status, "found");
		assert.equal(parentAssets.attachment.realPath, path.join(tempRoot, "assets", "parent-asset.webp"));

		const deep = await resolver.resolve("deep.svg", true, true);
		assert.equal(deep.status, "found");
		assert.equal(deep.attachment.realPath, path.join(tempRoot, "notes", "nested", "sub", "deep.svg"));

		// Excluded directories and paths deeper than maxDepth=2 should NOT be indexed.
		assert.equal((await resolver.resolve("too-deep.png", true, true)).status, "missing");
		assert.equal((await resolver.resolve("git-ignored.png", true, true)).status, "missing");
		assert.equal((await resolver.resolve("nm-ignored.png", true, true)).status, "missing");
		assert.equal((await resolver.resolve("hidden-ignored.png", true, true)).status, "missing");
	});

	it("enforces bounded shallow scan cap on large directories without stalling", async () => {
		const bigRoot = await fs.mkdtemp(path.join(os.tmpdir(), "sef-bigscan-"));
		try {
			const bigNote = path.join(bigRoot, "big.md");
			await fs.writeFile(bigNote, "# Big");
			const sub = path.join(bigRoot, "many");
			await fs.mkdir(sub, { recursive: true });
			// Create 1,200 files (> maxEntries=1000 cap).
			const writes: Array<Promise<void>> = [];
			for (let i = 0; i < 1200; i++) {
				writes.push(fs.writeFile(path.join(sub, `f-${String(i).padStart(4, "0")}.png`), "x"));
			}
			await Promise.all(writes);

			const resolver = new AttachmentResolver(bigNote);
			const t0 = performance.now();
			const res = await resolver.resolve("definitely-nonexistent.png", true, true);
			const elapsed = performance.now() - t0;

			assert.equal(res.status, "missing");
			assert.ok(elapsed < 2000, `Expected bounded scan < 2000ms, took ${elapsed.toFixed(1)}ms`);
		} finally {
			await fs.rm(bigRoot, { recursive: true, force: true });
		}
	});

	it("ignores remote schemes, anchors, directories, self, markdown files, and classifies missing attachments", async () => {
		const resolver = new AttachmentResolver(notePath);

		// Remote & non-file schemes
		assert.equal((await resolver.resolve("http://example.com/a.png", false, true)).status, "ignored");
		assert.equal((await resolver.resolve("https://example.com/a.png", false, true)).status, "ignored");
		assert.equal((await resolver.resolve("mailto:user@example.com", false, false)).status, "ignored");
		assert.equal((await resolver.resolve("data:image/png;base64,AAA", false, true)).status, "ignored");
		assert.equal((await resolver.resolve("obsidian://open?vault=v", false, false)).status, "ignored");

		// Anchors, empty, directories, markdown files, self
		assert.equal((await resolver.resolve("", false, false)).status, "ignored");
		assert.equal((await resolver.resolve("#section-1", false, false)).status, "ignored");
		assert.equal((await resolver.resolve("^block-id", false, false)).status, "ignored");
		assert.equal((await resolver.resolve("./assets", false, false)).status, "ignored");
		assert.equal((await resolver.resolve("./other.md", false, false)).status, "ignored");
		assert.equal((await resolver.resolve("./other.markdown", false, false)).status, "ignored");
		assert.equal((await resolver.resolve("./report.md", false, false)).status, "ignored");
		assert.equal((await resolver.resolve("VaultNote", true, false)).status, "ignored");

		// Missing classification (including frontmatter conservative handling)
		assert.equal((await resolver.resolve("./missing-pic.png", false, true)).status, "missing");
		assert.equal((await resolver.resolve("ghost.pdf", true, true)).status, "missing");
		assert.equal((await resolver.resolve("sub/missing.pdf", true, false)).status, "missing");
		assert.equal((await resolver.resolve("./missing-note.md", false, false)).status, "ignored");
		assert.equal((await resolver.resolve("Vue.js", false, false, true)).status, "ignored");
		assert.equal((await resolver.resolve("1.2.3", false, false, true)).status, "ignored");
		assert.equal((await resolver.resolve("missing-cover.png", false, false, true)).status, "missing");
	});

	it("exports safeDecodeURIComponent and normalizePathKey utilities", () => {
		assert.equal(safeDecodeURIComponent("hello%20world"), "hello world");
		assert.equal(safeDecodeURIComponent("100% valid"), "100% valid");
		assert.equal(safeDecodeURIComponent("plain.png"), "plain.png");

		const key1 = normalizePathKey(path.join(tempRoot, "notes", "report.md"));
		const key2 = normalizePathKey(path.join(tempRoot, "notes", ".", "report.md"));
		assert.equal(key1, key2);
	});
});
