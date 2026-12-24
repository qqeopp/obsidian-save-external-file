import * as fs from "fs/promises";
import * as path from "path";
import { fileURLToPath } from "url";

const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown"]);

// Dot-prefixed directories (e.g. git, config, cache dirs) are skipped automatically by prefix check.
const SKIP_SCAN_DIRS_LOWER = new Set([
	"node_modules",
	"dist",
	"build",
	"target",
	"__pycache__",
	"venv",
	"$recycle.bin",
	"system volume information",
	"appdata",
	"library",
]);

const PRIORITY_ATTACHMENT_SUBDIRS = [
	"assets",
	"attachments",
	"images",
	"img",
	"media",
	"files",
	"Pasted images",
	"pasted images",
];

const KNOWN_FRONTMATTER_ATTACHMENT_EXTS = new Set([
	".png",
	".jpg",
	".jpeg",
	".gif",
	".webp",
	".svg",
	".bmp",
	".ico",
	".avif",
	".heic",
	".tif",
	".tiff",
	".pdf",
	".mp3",
	".wav",
	".m4a",
	".ogg",
	".flac",
	".aac",
	".mp4",
	".webm",
	".mov",
	".mkv",
	".avi",
	".ogv",
	".zip",
	".tar",
	".gz",
	".7z",
	".rar",
	".csv",
	".tsv",
	".xls",
	".xlsx",
	".doc",
	".docx",
	".ppt",
	".pptx",
	".canvas",
	".excalidraw",
]);

const EXTERNAL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const PARENT_SEGMENT_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
const MARKDOWN_ESCAPED_PUNCT_RE = /\\([()[\]#? ])/g;

const MAX_SHALLOW_SCAN_DEPTH = 2;
const MAX_SHALLOW_SCAN_ENTRIES = 1000;
const MAX_SHALLOW_SCAN_DIRS = 60;

export interface ResolvedAttachment {
	/** Resolved absolute physical path on disk */
	realPath: string;
	/** Canonical key for deduplication across references */
	canonicalKey: string;
	/** Preserved subpath/fragment (e.g. "#page=3" or "#heading"), empty string if none */
	subpath: string;
}

export type AttachmentResolution =
	| { status: "found"; attachment: ResolvedAttachment }
	| { status: "ignored" }
	| { status: "missing" };

/**
 * Resolves local attachment references relative to an external Markdown file.
 * Maintains per-import caches for fast repeated lookups and bounded subfolder indexing
 * for bare wikilinks (e.g. ![[image.png]] stored in assets/ or <note>.assets/).
 */
export class AttachmentResolver {
	private readonly sourceDir: string;
	private readonly sourceRealPathKey: string;
	private readonly sourceBaseName: string;
	private readonly statCache = new Map<string, boolean>();
	private existingPriorityDirs: string[] | null = null;
	private shallowIndex: Map<string, string> | null = null;
	private shallowIndexBuilt = false;

	constructor(sourceMdRealPath: string) {
		const resolved = path.resolve(sourceMdRealPath);
		this.sourceDir = path.dirname(resolved);
		this.sourceRealPathKey = normalizePathKey(resolved);
		this.sourceBaseName = path.basename(resolved, path.extname(resolved));
	}

	async resolve(
		rawTarget: string,
		isWikilink: boolean,
		isEmbed: boolean,
		isFrontmatterPath = false,
	): Promise<AttachmentResolution> {
		const trimmed = rawTarget.trim();
		if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("^")) {
			return { status: "ignored" };
		}

		// Ignore external schemes (http:, https:, mailto:, data:, obsidian:, etc.) except file:
		const lower = trimmed.toLowerCase();
		if (
			EXTERNAL_SCHEME_RE.test(trimmed) &&
			!WINDOWS_DRIVE_RE.test(trimmed) &&
			!lower.startsWith("file:")
		) {
			return { status: "ignored" };
		}

		// Try candidate interpretations: full target first (handles filenames with literal `#` or `?`),
		// then target split at `#` (first and last `#`), then stripped of `?query`.
		const candidates = buildTargetCandidates(trimmed);

		for (const candidate of candidates) {
			const directPath = this.toFilesystemPath(candidate.pathPart);
			if (directPath) {
				const found = await this.checkFile(directPath);
				if (found) {
					return this.finalizeMatch(found, candidate.subpath);
				}
			}
		}

		// Fallback for bare attachment filenames or short relative paths in wikilinks / embeds:
		// check common sibling attachment folders and a bounded shallow index under sourceDir.
		if (isWikilink || isEmbed) {
			for (const candidate of candidates) {
				const found = await this.lookupInLocalAttachmentFolders(candidate.pathPart);
				if (found) {
					return this.finalizeMatch(found, candidate.subpath);
				}
			}
		}

		// Decide whether an unresolved reference is a genuinely missing attachment or a regular note/link.
		if (isLikelyMissingAttachment(trimmed, isWikilink, isEmbed, isFrontmatterPath)) {
			return { status: "missing" };
		}
		return { status: "ignored" };
	}

	private finalizeMatch(resolvedPath: string, subpath: string): AttachmentResolution {
		const key = normalizePathKey(resolvedPath);
		// Never import the source Markdown file itself.
		if (key === this.sourceRealPathKey) {
			return { status: "ignored" };
		}
		const ext = path.extname(resolvedPath).toLowerCase();
		if (MARKDOWN_EXTENSIONS.has(ext)) {
			return { status: "ignored" };
		}
		return {
			status: "found",
			attachment: {
				realPath: resolvedPath,
				canonicalKey: key,
				subpath,
			},
		};
	}

	private toFilesystemPath(rawPath: string): string | null {
		if (!rawPath) return null;

		if (rawPath.toLowerCase().startsWith("file:")) {
			return parseFileUri(rawPath);
		}

		// Normalize backslashes on all platforms for relative paths; preserve UNC/drive paths on Windows.
		const normalized =
			process.platform === "win32"
				? rawPath.replace(/\//g, "\\")
				: rawPath.replace(/\\/g, "/");

		if (path.isAbsolute(normalized) || WINDOWS_DRIVE_RE.test(rawPath)) {
			return path.resolve(normalized);
		}
		return path.resolve(this.sourceDir, normalized);
	}

	private async lookupInLocalAttachmentFolders(pathPart: string): Promise<string | null> {
		if (
			!pathPart ||
			PARENT_SEGMENT_RE.test(pathPart) ||
			pathPart.toLowerCase().startsWith("file:")
		) {
			return null;
		}
		if (path.isAbsolute(pathPart) || WINDOWS_DRIVE_RE.test(pathPart)) {
			return null;
		}

		if (!hasValidAttachmentExtension(pathPart)) {
			return null;
		}

		const cleanRel = pathPart.replace(/^[.\\/]+/, "");
		if (!cleanRel || PARENT_SEGMENT_RE.test(cleanRel)) {
			return null;
		}

		const priorityDirs = await this.getExistingPriorityDirs();
		for (const dir of priorityDirs) {
			const candidate = path.resolve(dir, cleanRel);
			if (!isPathInsideDir(dir, candidate)) {
				continue;
			}
			const found = await this.checkFile(candidate);
			if (found) return found;
		}

		// Only run bounded shallow scan for single-segment bare filenames (e.g. ![[image.png]]).
		if (!cleanRel.includes("/") && !cleanRel.includes("\\")) {
			const index = await this.getShallowIndex();
			const match = index.get(cleanRel.toLowerCase());
			if (match) return match;
		}

		return null;
	}

	private async getExistingPriorityDirs(): Promise<string[]> {
		if (this.existingPriorityDirs !== null) {
			return this.existingPriorityDirs;
		}

		const parentDir = path.dirname(this.sourceDir);
		const rawDirs = [
			path.join(this.sourceDir, `${this.sourceBaseName}.assets`),
			path.join(this.sourceDir, this.sourceBaseName),
			...PRIORITY_ATTACHMENT_SUBDIRS.map((dir) => path.join(this.sourceDir, dir)),
			path.join(parentDir, "assets"),
			path.join(parentDir, "attachments"),
		];

		const seen = new Set<string>();
		const existing: string[] = [];

		for (const dir of rawDirs) {
			const resolved = path.resolve(dir);
			const key = normalizePathKey(resolved);
			if (seen.has(key)) continue;
			seen.add(key);

			try {
				const stat = await fs.stat(resolved);
				if (stat.isDirectory()) {
					existing.push(resolved);
				}
			} catch {
				// Directory does not exist or is inaccessible.
			}
		}

		this.existingPriorityDirs = existing;
		return existing;
	}

	private async getShallowIndex(): Promise<Map<string, string>> {
		if (this.shallowIndexBuilt && this.shallowIndex) {
			return this.shallowIndex;
		}
		this.shallowIndexBuilt = true;
		const index = new Map<string, string>();
		this.shallowIndex = index;

		let visitedEntries = 0;
		let visitedDirs = 0;

		const queue: Array<{ dir: string; depth: number }> = [{ dir: this.sourceDir, depth: 0 }];
		let queueIdx = 0;

		while (
			queueIdx < queue.length &&
			visitedEntries < MAX_SHALLOW_SCAN_ENTRIES &&
			visitedDirs < MAX_SHALLOW_SCAN_DIRS
		) {
			const current = queue[queueIdx++];
			visitedDirs++;

			let entries;
			try {
				entries = await fs.readdir(current.dir, { withFileTypes: true });
			} catch {
				continue;
			}

			for (const entry of entries) {
				if (visitedEntries >= MAX_SHALLOW_SCAN_ENTRIES) break;
				visitedEntries++;

				if (entry.isDirectory()) {
					if (
						current.depth < MAX_SHALLOW_SCAN_DEPTH &&
						!entry.name.startsWith(".") &&
						!SKIP_SCAN_DIRS_LOWER.has(entry.name.toLowerCase())
					) {
						queue.push({
							dir: path.join(current.dir, entry.name),
							depth: current.depth + 1,
						});
					}
				} else if (entry.isFile()) {
					const ext = path.extname(entry.name).toLowerCase();
					if (ext && !MARKDOWN_EXTENSIONS.has(ext)) {
						const key = entry.name.toLowerCase();
						if (!index.has(key)) {
							index.set(key, path.join(current.dir, entry.name));
						}
					}
				}
			}
		}

		return index;
	}

	private async checkFile(candidatePath: string): Promise<string | null> {
		const resolved = path.resolve(candidatePath);
		const cached = this.statCache.get(resolved);
		if (cached !== undefined) {
			return cached ? resolved : null;
		}

		try {
			const stat = await fs.stat(resolved);
			const isFile = stat.isFile();
			this.statCache.set(resolved, isFile);
			return isFile ? resolved : null;
		} catch {
			this.statCache.set(resolved, false);
			return null;
		}
	}
}

interface TargetCandidate {
	pathPart: string;
	subpath: string;
}

function buildTargetCandidates(rawTarget: string): TargetCandidate[] {
	const results: TargetCandidate[] = [];
	const seen = new Set<string>();

	const push = (pathPart: string, subpath: string) => {
		const key = `${pathPart}\0${subpath}`;
		if (pathPart && !seen.has(key)) {
			seen.add(key);
			results.push({ pathPart, subpath });
		}
	};

	const pushWithDecode = (rawPart: string, subpath: string) => {
		const decoded = safeDecodeURIComponent(rawPart);
		push(decoded, subpath);
		if (decoded !== rawPart) {
			push(rawPart, subpath);
		}
	};

	// 1. Full target (supports literal '#' or '?' in filenames).
	pushWithDecode(rawTarget, "");

	// 2. Split at first '#' (standard subpath/fragment) and last '#' (literal '#' + subpath).
	const firstHashIdx = rawTarget.indexOf("#");
	if (firstHashIdx > 0) {
		const beforeHash = rawTarget.slice(0, firstHashIdx);
		const subpath = rawTarget.slice(firstHashIdx);
		pushWithDecode(beforeHash, subpath);

		const qIdx = beforeHash.indexOf("?");
		if (qIdx > 0) {
			pushWithDecode(beforeHash.slice(0, qIdx), subpath);
		}
	}

	const lastHashIdx = rawTarget.lastIndexOf("#");
	if (lastHashIdx > firstHashIdx && lastHashIdx > 0) {
		const beforeLastHash = rawTarget.slice(0, lastHashIdx);
		const lastSubpath = rawTarget.slice(lastHashIdx);
		pushWithDecode(beforeLastHash, lastSubpath);

		const qIdx = beforeLastHash.indexOf("?");
		if (qIdx > 0) {
			pushWithDecode(beforeLastHash.slice(0, qIdx), lastSubpath);
		}
	}

	// 3. Split at '?' query string.
	const queryIdx = rawTarget.indexOf("?");
	if (queryIdx > 0 && (firstHashIdx < 0 || queryIdx < firstHashIdx)) {
		const beforeQ = rawTarget.slice(0, queryIdx);
		const subpath = firstHashIdx > queryIdx ? rawTarget.slice(firstHashIdx) : "";
		pushWithDecode(beforeQ, subpath);
	}

	// 4. Fallback for Markdown backslash-escaped punctuation/spaces (e.g. `diagram\ \(1\).png`).
	const baseCount = results.length;
	for (let idx = 0; idx < baseCount; idx++) {
		const item = results[idx];
		if (item.pathPart.includes("\\")) {
			const unescaped = item.pathPart.replace(MARKDOWN_ESCAPED_PUNCT_RE, "$1");
			if (unescaped !== item.pathPart) {
				push(unescaped, item.subpath);
			}
		}
	}

	return results;
}

function parseFileUri(uri: string): string | null {
	const sanitizedForUrl = uri
		.replace(/\\/g, "/")
		.replace(/ /g, "%20")
		.replace(/#/g, "%23")
		.replace(/\?/g, "%3F");

	try {
		return fileURLToPath(sanitizedForUrl);
	} catch {
		try {
			return fileURLToPath(uri);
		} catch {
			// Handle loosely formatted `file://C:/path`, `file:///C:/path`, or `file:/C:/path`.
			let stripped = uri.replace(/^file:(?:\/\/(?:localhost)?)?/i, "");
			if (/^\/+[a-zA-Z]:[\\/]/.test(stripped)) {
				stripped = stripped.replace(/^\/+/, "");
			}
			const decoded = safeDecodeURIComponent(stripped);
			if (!decoded) return null;
			return path.resolve(
				process.platform === "win32"
					? decoded.replace(/\//g, "\\")
					: decoded.replace(/\\/g, "/"),
			);
		}
	}
}

function hasValidAttachmentExtension(filePath: string): boolean {
	const lastSlash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
	const basename = lastSlash >= 0 ? filePath.slice(lastSlash + 1) : filePath;
	const lastDot = basename.lastIndexOf(".");
	if (lastDot <= 0 || lastDot === basename.length - 1) {
		return false;
	}
	const extWithDot = basename.slice(lastDot).toLowerCase();
	if (MARKDOWN_EXTENSIONS.has(extWithDot)) {
		return false;
	}
	const ext = extWithDot.slice(1);
	if (ext.length < 1 || ext.length > 12) {
		return false;
	}
	let hasLetter = false;
	for (let i = 0; i < ext.length; i++) {
		const code = ext.charCodeAt(i);
		const isLower = code >= 97 && code <= 122;
		const isDigit = code >= 48 && code <= 57;
		if (!isLower && !isDigit) {
			return false;
		}
		if (isLower) {
			hasLetter = true;
		}
	}
	return hasLetter;
}

function isLikelyMissingAttachment(
	rawTarget: string,
	isWikilink: boolean,
	isEmbed: boolean,
	isFrontmatterPath: boolean,
): boolean {
	const withoutHash = rawTarget.split("#")[0].split("?")[0];
	const decoded = safeDecodeURIComponent(withoutHash);
	if (!hasValidAttachmentExtension(decoded)) {
		return false;
	}

	if (isFrontmatterPath) {
		// In frontmatter, avoid treating bare dotted metadata values (e.g. "Vue.js") as missing files.
		const hasPathIndicator =
			decoded.includes("/") ||
			decoded.includes("\\") ||
			decoded.toLowerCase().startsWith("file:") ||
			WINDOWS_DRIVE_RE.test(decoded);
		if (hasPathIndicator) return true;
		const ext = path.extname(decoded).toLowerCase();
		return KNOWN_FRONTMATTER_ATTACHMENT_EXTS.has(ext);
	}

	// Bare wikilinks without path separators might refer to an existing file in the vault;
	// the importer checks vault existence before counting them as missing.
	if (isEmbed) return true;
	if (!isWikilink) return true;
	return decoded.includes("/") || decoded.includes("\\");
}

function isPathInsideDir(baseDir: string, candidatePath: string): boolean {
	const baseKey = normalizePathKey(baseDir);
	const candKey = normalizePathKey(candidatePath);
	const prefix = baseKey.endsWith(path.sep) ? baseKey : `${baseKey}${path.sep}`;
	return candKey.startsWith(prefix);
}

export function safeDecodeURIComponent(input: string): string {
	if (!input.includes("%")) return input;
	try {
		return decodeURIComponent(input);
	} catch {
		return input;
	}
}

export function normalizePathKey(filePath: string): string {
	const resolved = path.resolve(filePath);
	return process.platform === "win32" || process.platform === "darwin"
		? resolved.toLowerCase()
		: resolved;
}
