import * as fs from "fs/promises";
import * as path from "path";
import { AttachmentResolver, safeDecodeURIComponent } from "./attachment-resolver.ts";
import { parseMarkdownReferences, type MarkdownReference } from "./markdown-parser.ts";
import type { ImportSummary, PluginSettings } from "./types.ts";

const MARKDOWN_EXTS = new Set(["md", "markdown"]);
const YAML_NEEDS_QUOTING_RE = /(?:^[\s&*!|>'"%@`?,-]|[:#[\]{}]|\s$)/;
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const IMAGE_DIMENSION_RE = /^\d+(?:x\d+)?$/;
const MAX_REUSE_SLOT_PROBES = 50;

export interface VaultFileRef {
	path: string;
	name: string;
	basename: string;
	extension: string;
	size: number;
}

export interface VaultAdapter {
	/** Returns the vault-relative path if realPath is already inside the vault, else null. */
	getVaultPathIfInside(realPath: string): string | null;
	/** Checks whether a file or folder exists at the normalized vault path. */
	exists(vaultPath: string): Promise<boolean>;
	/** Looks up an existing file by exact normalized vault path. */
	getFileByPath(vaultPath: string): VaultFileRef | null;
	/** Resolves an Obsidian linkpath inside the vault to check whether a target already exists. */
	resolveVaultLink(linkpath: string, sourcePath: string): VaultFileRef | null;
	/** Ensures a vault folder path exists (recursively). */
	ensureFolder(folderPath: string): Promise<void>;
	/** Reads binary contents of an existing vault file. */
	readBinary(file: VaultFileRef): Promise<ArrayBuffer>;
	/** Creates a text file in the vault. */
	createText(vaultPath: string, data: string): Promise<VaultFileRef>;
	/** Overwrites an existing text file in the vault. */
	modifyText(file: VaultFileRef, data: string): Promise<VaultFileRef>;
	/** Creates a binary file in the vault. */
	createBinary(vaultPath: string, data: ArrayBuffer): Promise<VaultFileRef>;
	/** Overwrites an existing binary file in the vault. */
	modifyBinary(file: VaultFileRef, data: ArrayBuffer): Promise<VaultFileRef>;
	/** Resolves an available attachment path according to vault settings. */
	getAvailablePathForAttachment(filename: string, sourcePath: string): Promise<string>;
	/** Formats a link using Obsidian's link preferences. */
	generateMarkdownLink(
		file: VaultFileRef,
		sourcePath: string,
		subpath?: string,
		alias?: string,
	): string;
	/** Formats a wikilink target string via Obsidian's shortest/relative link rules. */
	fileToLinktext(file: VaultFileRef, sourcePath: string): string;
}

export interface ExternalFileSource {
	realPath: string;
	name: string;
	extension: string;
	/** Optional live in-memory text (captures unsaved editor edits). */
	liveText?: string;
	/** Fallback binary reader if direct disk access fails. */
	readBinaryFallback?: () => Promise<ArrayBuffer>;
	/** Fallback text reader if direct disk access fails. */
	readTextFallback?: () => Promise<string>;
}

export interface CoreImportResult {
	file: VaultFileRef;
	summary: ImportSummary;
}

interface TextEdit {
	start: number;
	end: number;
	replacement: string;
}

/**
 * Core import pipeline for both Markdown (with attachment detection and link rewriting)
 * and binary/basic files (PDF, images, audio, video, canvas, text, etc.).
 */
export async function importExternalFileCore(
	vault: VaultAdapter,
	source: ExternalFileSource,
	targetFolder: string,
	settings: PluginSettings,
): Promise<CoreImportResult> {
	const realPath = path.resolve(source.realPath);

	// If the file physically resides inside the current vault already, return it directly.
	const existingInsidePath = vault.getVaultPathIfInside(realPath);
	if (existingInsidePath) {
		const existingFile = vault.getFileByPath(existingInsidePath);
		if (existingFile) {
			return {
				file: existingFile,
				summary: {
					savedPath: existingFile.path,
					attachmentsImported: 0,
					attachmentsReused: 0,
					attachmentsMissing: 0,
					alreadyInVault: true,
					trashFailed: false,
				},
			};
		}
	}

	const normalizedFolder = normalizeVaultPath(targetFolder);
	if (normalizedFolder) {
		await vault.ensureFolder(normalizedFolder);
	}

	const fileName = sanitizeFileName(source.name || path.basename(realPath));
	const targetPath = await resolveTargetFilePath(
		vault,
		normalizedFolder,
		fileName,
		settings.conflictPolicy,
	);

	const ext = (source.extension || path.extname(fileName).replace(/^\./, "")).toLowerCase();

	if (MARKDOWN_EXTS.has(ext)) {
		return importMarkdownFile(vault, source, realPath, targetPath, settings);
	}

	// Non-Markdown text views with live edits (e.g. .txt, .canvas) vs binary files (.pdf, images, media).
	let savedFile: VaultFileRef;
	if (source.liveText !== undefined) {
		savedFile = await writeOrOverwriteText(
			vault,
			targetPath,
			source.liveText,
			settings.conflictPolicy,
		);
	} else {
		const bytes = await readExternalBinary(realPath, source.readBinaryFallback);
		savedFile = await writeOrOverwriteBinary(vault, targetPath, bytes, settings.conflictPolicy);
	}

	return {
		file: savedFile,
		summary: {
			savedPath: savedFile.path,
			attachmentsImported: 0,
			attachmentsReused: 0,
			attachmentsMissing: 0,
			alreadyInVault: false,
			trashFailed: false,
		},
	};
}

async function importMarkdownFile(
	vault: VaultAdapter,
	source: ExternalFileSource,
	realPath: string,
	targetNotePath: string,
	settings: PluginSettings,
): Promise<CoreImportResult> {
	const content =
		source.liveText !== undefined
			? source.liveText
			: await readExternalText(realPath, source.readTextFallback);

	let finalContent = content;
	let attachmentsImported = 0;
	let attachmentsReused = 0;
	const missingKeys = new Set<string>();

	if (settings.importAttachments) {
		const refs = parseMarkdownReferences(content);
		if (refs.length > 0) {
			const resolver = new AttachmentResolver(realPath);
			const importedByCanonical = new Map<string, VaultFileRef>();
			const unreadableCanonicals = new Set<string>();
			const reservedPaths = new Set<string>([targetNotePath.toLowerCase()]);
			const edits: TextEdit[] = [];

			for (const ref of refs) {
				const isWiki =
					ref.kind === "wikilink" ||
					ref.kind === "wikilink-embed" ||
					ref.kind === "frontmatter-wikilink";
				const resolution = await resolver.resolve(
					ref.rawTarget,
					isWiki,
					ref.isEmbed,
					ref.kind === "frontmatter-path",
				);

				if (resolution.status === "ignored") {
					continue;
				}

				if (resolution.status === "missing") {
					// If the link already resolves to a file inside the vault, leave it untouched.
					const cleanLinkpath = ref.rawTarget.split("#")[0].split("?")[0];
					const decodedLinkpath = safeDecodeURIComponent(cleanLinkpath);
					if (
						vault.resolveVaultLink(decodedLinkpath, targetNotePath) ||
						(decodedLinkpath !== cleanLinkpath &&
							vault.resolveVaultLink(cleanLinkpath, targetNotePath))
					) {
						continue;
					}
					missingKeys.add(decodedLinkpath.toLowerCase());
					continue;
				}

				const { attachment } = resolution;
				if (unreadableCanonicals.has(attachment.canonicalKey)) {
					continue;
				}

				let vaultAttachment = importedByCanonical.get(attachment.canonicalKey);

				if (!vaultAttachment) {
					// Check if the referenced attachment is already physically inside the vault.
					const insidePath = vault.getVaultPathIfInside(attachment.realPath);
					const existingInside = insidePath ? vault.getFileByPath(insidePath) : null;
					if (existingInside) {
						vaultAttachment = existingInside;
						attachmentsReused++;
					} else {
						const imported = await importAttachmentFile(
							vault,
							attachment.realPath,
							targetNotePath,
							settings,
							reservedPaths,
						);
						if (!imported) {
							unreadableCanonicals.add(attachment.canonicalKey);
							missingKeys.add(attachment.canonicalKey);
							continue;
						}
						vaultAttachment = imported.file;
						if (imported.reused) {
							attachmentsReused++;
						} else {
							attachmentsImported++;
						}
					}
					importedByCanonical.set(attachment.canonicalKey, vaultAttachment);
				}

				const edit = buildRewriteEdit(
					vault,
					content,
					ref,
					vaultAttachment,
					targetNotePath,
					attachment.subpath,
					settings,
				);
				if (edit) {
					edits.push(edit);
				}
			}

			if (edits.length > 0) {
				finalContent = applyTextEdits(content, edits);
			}
		}
	}

	const savedFile = await writeOrOverwriteText(
		vault,
		targetNotePath,
		finalContent,
		settings.conflictPolicy,
	);

	return {
		file: savedFile,
		summary: {
			savedPath: savedFile.path,
			attachmentsImported,
			attachmentsReused,
			attachmentsMissing: missingKeys.size,
			alreadyInVault: false,
			trashFailed: false,
		},
	};
}

async function importAttachmentFile(
	vault: VaultAdapter,
	attachmentRealPath: string,
	targetNotePath: string,
	settings: PluginSettings,
	reservedPaths: Set<string>,
): Promise<{ file: VaultFileRef; reused: boolean } | null> {
	let srcBuffer: Buffer;
	try {
		srcBuffer = await fs.readFile(attachmentRealPath);
	} catch {
		return null;
	}

	const filename = sanitizeFileName(path.basename(attachmentRealPath));
	const noteDir = getParentDirPosix(targetNotePath);
	const noteBasename = path.posix.basename(targetNotePath, path.posix.extname(targetNotePath));

	let desiredDir = "";
	let suggestedPath: string | null = null;

	switch (settings.attachmentLocationMode) {
		case "vault": {
			suggestedPath = normalizeVaultPath(
				await vault.getAvailablePathForAttachment(filename, targetNotePath),
			);
			desiredDir = getParentDirPosix(suggestedPath);
			break;
		}
		case "same-folder": {
			desiredDir = noteDir;
			break;
		}
		case "subfolder": {
			const rawSub = (settings.attachmentSubfolder || "assets")
				.replace(/\{\{\s*filename\s*\}\}/gi, noteBasename)
				.trim();
			const safeSub = sanitizeRelativeSubfolder(rawSub) || "assets";
			desiredDir = joinVaultPath(noteDir, safeSub);
			break;
		}
		case "specified": {
			desiredDir = sanitizeRelativeSubfolder(settings.attachmentFolder || "");
			break;
		}
	}

	// Deterministically reuse an identical existing attachment (checking byte size before reading binary).
	if (settings.reuseIdenticalAttachments) {
		const reusable = await findIdenticalExistingAttachment(
			vault,
			desiredDir,
			filename,
			srcBuffer,
		);
		if (reusable) {
			reservedPaths.add(reusable.path.toLowerCase());
			return { file: reusable, reused: true };
		}
	}

	let finalPath: string;
	if (suggestedPath && !reservedPaths.has(suggestedPath.toLowerCase())) {
		finalPath = suggestedPath;
	} else {
		finalPath = await allocateUniqueVaultPath(vault, desiredDir, filename, reservedPaths);
	}

	reservedPaths.add(finalPath.toLowerCase());
	const finalDir = getParentDirPosix(finalPath);
	if (finalDir) {
		await vault.ensureFolder(finalDir);
	}

	const created = await vault.createBinary(finalPath, bufferToArrayBuffer(srcBuffer));
	return { file: created, reused: false };
}

async function findIdenticalExistingAttachment(
	vault: VaultAdapter,
	desiredDir: string,
	filename: string,
	srcBuffer: Buffer,
): Promise<VaultFileRef | null> {
	const ext = path.posix.extname(filename);
	const base = ext ? filename.slice(0, -ext.length) : filename;

	for (let slot = 0; slot <= MAX_REUSE_SLOT_PROBES; slot++) {
		const candidateName = slot === 0 ? filename : `${base} ${slot}${ext}`;
		const candidatePath = joinVaultPath(desiredDir, candidateName);
		const existing = vault.getFileByPath(candidatePath);
		if (!existing) {
			// Stop at the first unused slot (continue past non-file entries such as folders).
			if (!(await vault.exists(candidatePath))) {
				return null;
			}
			continue;
		}

		// Compare byte size first before incurring any binary read.
		if (existing.size !== srcBuffer.byteLength) {
			continue;
		}

		try {
			const existingAb = await vault.readBinary(existing);
			if (buffersEqual(srcBuffer, existingAb)) {
				return existing;
			}
		} catch {
			// Skip unreadable candidate and continue.
		}
	}

	return null;
}

function buildRewriteEdit(
	vault: VaultAdapter,
	content: string,
	ref: MarkdownReference,
	attFile: VaultFileRef,
	notePath: string,
	subpath: string,
	settings: PluginSettings,
): TextEdit | null {
	const inTable = isInsideMarkdownTableLine(content, ref.start);

	if (ref.kind === "frontmatter-path") {
		const targetValue = `${attFile.path}${subpath}`;
		const replacement = formatFrontmatterScalarValue(targetValue, ref.frontmatterQuote ?? "");
		return { start: ref.targetStart, end: ref.targetEnd, replacement };
	}

	if (ref.kind === "frontmatter-wikilink") {
		const linktext = `${vault.fileToLinktext(attFile, notePath)}${subpath}`;
		const replacement = escapeInsideYamlQuote(linktext, ref.frontmatterQuote ?? "");
		return {
			start: ref.targetStart,
			end: ref.targetEnd,
			replacement,
		};
	}

	if (ref.kind === "reference-def") {
		const dest = formatMarkdownDestination(
			notePath,
			attFile.path,
			subpath,
			Boolean(ref.angleBracketed),
		);
		return { start: ref.targetStart, end: ref.targetEnd, replacement: dest };
	}

	if (ref.kind === "html-tag") {
		const html = ref.htmlTag;
		if (html && html.isSelfContained && settings.linkRewriteMode === "vault") {
			const alias =
				html.tagName === "img"
					? buildHtmlImageAlias(html.alt, html.width, html.height)
					: html.innerText || undefined;
			const generated = formatObsidianLink(
				vault,
				attFile,
				notePath,
				subpath,
				alias,
				ref.isEmbed,
				inTable,
			);
			return { start: ref.start, end: ref.end, replacement: generated };
		}
		const relDest = formatEncodedRelativePath(notePath, attFile.path, subpath);
		return { start: ref.targetStart, end: ref.targetEnd, replacement: relDest };
	}

	// Markdown link whose label itself contains a nested embed/image, or a Markdown embed nested
	// inside another link's label: rewrite only the destination to keep bracket nesting valid.
	if (ref.hasNestedReference || (ref.insideLinkLabel && ref.kind === "markdown-embed")) {
		const dest = formatMarkdownDestination(
			notePath,
			attFile.path,
			subpath,
			Boolean(ref.angleBracketed),
		);
		return { start: ref.targetStart, end: ref.targetEnd, replacement: dest };
	}

	if (settings.linkRewriteMode === "preserve") {
		if (ref.kind === "wikilink" || ref.kind === "wikilink-embed") {
			const linktext = vault.fileToLinktext(attFile, notePath);
			return {
				start: ref.targetStart,
				end: ref.targetEnd,
				replacement: `${linktext}${subpath}`,
			};
		}
		const dest = formatMarkdownDestination(
			notePath,
			attFile.path,
			subpath,
			Boolean(ref.angleBracketed),
		);
		return { start: ref.targetStart, end: ref.targetEnd, replacement: dest };
	}

	// Follow vault link settings.
	const alias = chooseCleanAlias(ref, attFile);
	const generated = formatObsidianLink(
		vault,
		attFile,
		notePath,
		subpath,
		alias,
		ref.isEmbed,
		inTable || Boolean(ref.escapedPipe),
	);
	return { start: ref.start, end: ref.end, replacement: generated };
}

function formatFrontmatterScalarValue(value: string, quote: '"' | "'" | ""): string {
	if (quote === "") {
		return YAML_NEEDS_QUOTING_RE.test(value)
			? `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
			: value;
	}
	return escapeInsideYamlQuote(value, quote);
}

function escapeInsideYamlQuote(value: string, quote: '"' | "'" | ""): string {
	if (quote === "'") {
		return value.replace(/'/g, "''");
	}
	if (quote === '"') {
		return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
	}
	return value;
}

function chooseCleanAlias(ref: MarkdownReference, attFile: VaultFileRef): string | undefined {
	const label = ref.label;
	if (!label) return undefined;

	if (ref.kind === "markdown-embed") {
		// Avoid redundant alias like ![[image.png|image.png]] when Markdown alt duplicated filename.
		if (label === attFile.name || label === attFile.basename) {
			return undefined;
		}
		// Simplify ![image.png|200](image.png) -> "200" while keeping ![Alt|200](image.png) intact.
		const pipeIdx = label.lastIndexOf("|");
		if (pipeIdx >= 0) {
			const altPart = label.slice(0, pipeIdx);
			const sizePart = label.slice(pipeIdx + 1);
			if (
				IMAGE_DIMENSION_RE.test(sizePart) &&
				(altPart === "" || altPart === attFile.name || altPart === attFile.basename)
			) {
				return sizePart;
			}
		}
	}

	return label;
}

/**
 * Escapes every unescaped `|` character without using regex lookbehinds,
 * preserving already-escaped `\|` while escaping `\\|` (even number of backslashes).
 */
export function escapeUnescapedPipes(text: string): string {
	if (!text.includes("|")) return text;
	let out = "";
	let backslashes = 0;

	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (ch === "\\") {
			backslashes++;
			out += ch;
		} else if (ch === "|") {
			out += backslashes % 2 === 0 ? "\\|" : "|";
			backslashes = 0;
		} else {
			backslashes = 0;
			out += ch;
		}
	}

	return out;
}

function formatObsidianLink(
	vault: VaultAdapter,
	attFile: VaultFileRef,
	notePath: string,
	subpath: string,
	alias: string | undefined,
	isEmbed: boolean,
	escapePipeForTable: boolean,
): string {
	const safeAlias = escapePipeForTable && alias ? escapeUnescapedPipes(alias) : alias;
	let link = vault.generateMarkdownLink(attFile, notePath, subpath || undefined, safeAlias);

	// Obsidian's generateMarkdownLink may automatically prepend "!" for embeddable file types.
	if (link.startsWith("!")) {
		link = link.slice(1);
	}

	if (escapePipeForTable && link.startsWith("[[") && link.endsWith("]]")) {
		const inner = escapeUnescapedPipes(link.slice(2, -2));
		link = `[[${inner}]]`;
	}

	return isEmbed ? `!${link}` : link;
}

function buildHtmlImageAlias(
	alt: string | undefined,
	width: string | undefined,
	height: string | undefined,
): string | undefined {
	const size = width && height ? `${width}x${height}` : width || undefined;
	const cleanAlt = alt?.trim();
	if (cleanAlt && size) return `${cleanAlt}|${size}`;
	if (size) return size;
	if (cleanAlt) return cleanAlt;
	return undefined;
}

function formatMarkdownDestination(
	notePath: string,
	attPath: string,
	subpath: string,
	preferAngleBrackets: boolean,
): string {
	const rel = computeRelativePosixPath(notePath, attPath);
	if (preferAngleBrackets) {
		return `<${rel}${subpath}>`;
	}
	return `${encodeMarkdownPath(rel)}${subpath}`;
}

function formatEncodedRelativePath(notePath: string, attPath: string, subpath: string): string {
	const rel = computeRelativePosixPath(notePath, attPath);
	return `${encodeMarkdownPath(rel)}${subpath}`;
}

export function computeRelativePosixPath(fromNotePath: string, toFilePath: string): string {
	const fromDir = getParentDirPosix(fromNotePath);
	if (!fromDir) {
		return toFilePath;
	}
	const rel = path.posix.relative(fromDir, toFilePath);
	return rel || path.posix.basename(toFilePath);
}

export function encodeMarkdownPath(posixPath: string): string {
	return posixPath
		.split("/")
		.map((segment) =>
			segment
				.replace(/%/g, "%25")
				.replace(/ /g, "%20")
				.replace(/\(/g, "%28")
				.replace(/\)/g, "%29")
				.replace(/#/g, "%23")
				.replace(/\?/g, "%3F"),
		)
		.join("/");
}

/**
 * Applies non-overlapping text edits cleanly in a single linear pass.
 */
export function applyTextEdits(source: string, edits: TextEdit[]): string {
	if (edits.length === 0) return source;
	const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
	const parts: string[] = [];
	let cursor = 0;

	for (const edit of sorted) {
		if (edit.start < cursor) {
			// Skip overlapping edit defensively.
			continue;
		}
		if (edit.start > cursor) {
			parts.push(source.slice(cursor, edit.start));
		}
		parts.push(edit.replacement);
		cursor = edit.end;
	}

	if (cursor < source.length) {
		parts.push(source.slice(cursor));
	}
	return parts.join("");
}

function isInsideMarkdownTableLine(content: string, pos: number): boolean {
	let lineStart = pos;
	while (lineStart > 0 && content[lineStart - 1] !== "\n" && content[lineStart - 1] !== "\r") {
		lineStart--;
	}
	const prefix = content.slice(lineStart, pos);
	return /^\s*(?:>\s*)*\|/.test(prefix);
}

async function resolveTargetFilePath(
	vault: VaultAdapter,
	folder: string,
	filename: string,
	policy: PluginSettings["conflictPolicy"],
): Promise<string> {
	const initial = joinVaultPath(folder, filename);
	if (policy === "overwrite") {
		// Overwrite directly only when the target path is either free or an existing file (not a folder).
		if (vault.getFileByPath(initial)) {
			return initial;
		}
		if (!(await vault.exists(initial))) {
			return initial;
		}
	}
	return allocateUniqueVaultPath(vault, folder, filename, new Set());
}

async function allocateUniqueVaultPath(
	vault: VaultAdapter,
	folder: string,
	filename: string,
	reservedPaths: Set<string>,
): Promise<string> {
	const initial = joinVaultPath(folder, filename);
	if (!reservedPaths.has(initial.toLowerCase()) && !(await vault.exists(initial))) {
		return initial;
	}

	const ext = path.posix.extname(filename);
	const base = ext ? filename.slice(0, -ext.length) : filename;

	for (let counter = 1; counter < 10000; counter++) {
		const candidate = joinVaultPath(folder, `${base} ${counter}${ext}`);
		if (!reservedPaths.has(candidate.toLowerCase()) && !(await vault.exists(candidate))) {
			return candidate;
		}
	}

	return joinVaultPath(folder, `${base} ${Date.now()}${ext}`);
}

async function writeOrOverwriteText(
	vault: VaultAdapter,
	targetPath: string,
	data: string,
	policy: PluginSettings["conflictPolicy"],
): Promise<VaultFileRef> {
	if (policy === "overwrite") {
		const existing = vault.getFileByPath(targetPath);
		if (existing) {
			return vault.modifyText(existing, data);
		}
	}
	return vault.createText(targetPath, data);
}

async function writeOrOverwriteBinary(
	vault: VaultAdapter,
	targetPath: string,
	data: ArrayBuffer,
	policy: PluginSettings["conflictPolicy"],
): Promise<VaultFileRef> {
	if (policy === "overwrite") {
		const existing = vault.getFileByPath(targetPath);
		if (existing) {
			return vault.modifyBinary(existing, data);
		}
	}
	return vault.createBinary(targetPath, data);
}

async function readExternalText(
	realPath: string,
	fallback?: () => Promise<string>,
): Promise<string> {
	try {
		return await fs.readFile(realPath, "utf8");
	} catch (err) {
		if (fallback) return fallback();
		throw err;
	}
}

async function readExternalBinary(
	realPath: string,
	fallback?: () => Promise<ArrayBuffer>,
): Promise<ArrayBuffer> {
	try {
		const buf = await fs.readFile(realPath);
		return bufferToArrayBuffer(buf);
	} catch (err) {
		if (fallback) return fallback();
		throw err;
	}
}

export function bufferToArrayBuffer(buf: Buffer): ArrayBuffer {
	if (buf.buffer instanceof ArrayBuffer) {
		if (buf.byteOffset === 0 && buf.byteLength === buf.buffer.byteLength) {
			return buf.buffer;
		}
		return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
	}
	const copy = new Uint8Array(buf.byteLength);
	copy.set(buf);
	return copy.buffer;
}

function buffersEqual(nodeBuf: Buffer, arrayBuffer: ArrayBuffer): boolean {
	if (nodeBuf.byteLength !== arrayBuffer.byteLength) return false;
	return nodeBuf.equals(Buffer.from(arrayBuffer));
}

export function normalizeVaultPath(rawPath: string): string {
	const cleaned = rawPath
		.trim()
		.replace(/\\/g, "/")
		.replace(/\/+/g, "/")
		.replace(/^\/+/, "")
		.replace(/\/+$/, "")
		.trim();
	return cleaned === "." ? "" : cleaned;
}

function joinVaultPath(dir: string, name: string): string {
	const d = normalizeVaultPath(dir);
	const n = normalizeVaultPath(name);
	if (!d) return n;
	if (!n) return d;
	return `${d}/${n}`;
}

function getParentDirPosix(vaultPath: string): string {
	const idx = vaultPath.lastIndexOf("/");
	return idx < 0 ? "" : vaultPath.slice(0, idx);
}

function stripControlAndInvalidChars(input: string): string {
	let out = "";
	for (let i = 0; i < input.length; i++) {
		const code = input.charCodeAt(i);
		const ch = input[i];
		if (
			code <= 0x1f ||
			code === 0x7f ||
			ch === "\\" ||
			ch === "/" ||
			ch === ":" ||
			ch === "*" ||
			ch === "?" ||
			ch === '"' ||
			ch === "<" ||
			ch === ">" ||
			ch === "|"
		) {
			out += "_";
		} else {
			out += ch;
		}
	}
	return out;
}

function sanitizeRelativeSubfolder(rawSub: string): string {
	const normalized = normalizeVaultPath(rawSub);
	if (!normalized) return "";
	const safeSegments: string[] = [];
	for (const seg of normalized.split("/")) {
		const trimmed = seg.trim();
		if (!trimmed || trimmed === "." || trimmed === "..") {
			continue;
		}
		const cleaned = stripControlAndInvalidChars(trimmed)
			.replace(/[. ]+$/, "")
			.trim();
		if (!cleaned || cleaned === "." || cleaned === "..") {
			continue;
		}
		safeSegments.push(WINDOWS_RESERVED_NAME_RE.test(cleaned) ? `${cleaned}_` : cleaned);
	}
	return safeSegments.join("/");
}

/**
 * Sanitizes a filename so it is safe on Windows, macOS, and Linux vaults
 * while preserving Unicode characters and interior spaces.
 */
export function sanitizeFileName(name: string): string {
	let cleaned = stripControlAndInvalidChars(name).trim();
	// Strip trailing dots and spaces, which are invalid on Windows.
	cleaned = cleaned.replace(/[. ]+$/, "").trim();

	if (!cleaned || cleaned === "." || cleaned === "..") {
		return "Untitled";
	}

	// Extension-only names like ".png" -> "Untitled.png".
	if (cleaned.startsWith(".") && cleaned.indexOf(".", 1) < 0) {
		const rest = cleaned.slice(1).trim();
		return rest ? `Untitled.${rest}` : "Untitled";
	}

	const firstDot = cleaned.indexOf(".");
	const stem = firstDot >= 0 ? cleaned.slice(0, firstDot) : cleaned;
	const suffix = firstDot >= 0 ? cleaned.slice(firstDot) : "";
	const cleanStem = stem.replace(/[. ]+$/, "");

	if (!cleanStem) {
		return suffix ? `Untitled${suffix}` : "Untitled";
	}

	if (WINDOWS_RESERVED_NAME_RE.test(cleanStem)) {
		return `${cleanStem}_${suffix}`;
	}

	return `${cleanStem}${suffix}`;
}
