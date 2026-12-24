export type ReferenceKind =
	| "markdown-embed"
	| "markdown-link"
	| "reference-def"
	| "wikilink-embed"
	| "wikilink"
	| "html-tag"
	| "frontmatter-wikilink"
	| "frontmatter-path";

export interface HtmlTagInfo {
	tagName: string;
	attrName: string;
	alt?: string;
	width?: string;
	height?: string;
	innerText?: string;
	isSelfContained: boolean;
}

export interface MarkdownReference {
	kind: ReferenceKind;
	start: number;
	end: number;
	targetStart: number;
	targetEnd: number;
	rawTarget: string;
	isEmbed: boolean;
	label?: string;
	title?: string;
	angleBracketed?: boolean;
	hasNestedReference?: boolean;
	insideLinkLabel?: boolean;
	escapedPipe?: boolean;
	htmlTag?: HtmlTagInfo;
	frontmatterQuote?: '"' | "'" | "";
}

const HTML_BLOCK_CONTAINERS = new Set([
	"table",
	"thead",
	"tbody",
	"tfoot",
	"tr",
	"td",
	"th",
	"div",
	"figure",
	"picture",
	"details",
	"svg",
	"section",
	"article",
	"header",
	"footer",
	"aside",
	"nav",
	"p",
	"center",
	"span",
	"figcaption",
	"blockquote",
	"ul",
	"ol",
	"li",
	"a",
]);

const HTML_TARGET_ATTRS: Record<string, { attr: string; isEmbed: boolean }> = {
	img: { attr: "src", isEmbed: true },
	video: { attr: "src", isEmbed: true },
	audio: { attr: "src", isEmbed: true },
	source: { attr: "src", isEmbed: true },
	embed: { attr: "src", isEmbed: true },
	object: { attr: "data", isEmbed: true },
	iframe: { attr: "src", isEmbed: true },
	a: { attr: "href", isEmbed: false },
};

const IGNORED_FRONTMATTER_KEYS = new Set([
	"title",
	"id",
	"uid",
	"uuid",
	"date",
	"created",
	"updated",
	"modified",
	"published",
	"tags",
	"tag",
	"aliases",
	"alias",
	"cssclass",
	"cssclasses",
	"email",
	"version",
	"doi",
	"isbn",
	"issn",
	"permalink",
	"slug",
]);

const COMMON_DOMAIN_TLDS = new Set([
	"com",
	"org",
	"net",
	"io",
	"edu",
	"gov",
	"dev",
	"app",
	"ai",
	"co",
	"cn",
	"uk",
	"de",
	"jp",
	"fr",
	"me",
	"info",
	"biz",
	"xyz",
	"gg",
	"tv",
	"cc",
]);

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const EMAIL_RE = /^[^\s@/\\]+@[^\s@/\\]+\.[^\s@/\\]+$/;
const BLOCK_SCALAR_RE = /^[|>][+-]?\d?[+-]?(?:\s+#.*)?$/;
const ATTR_DIMENSION_RE = /^\s*(\d+)(?:\.\d+)?\s*(?:px)?\s*$/i;
const STYLE_WIDTH_RE = /(?:^|;)\s*width\s*:\s*(\d+)(?:\.\d+)?\s*px\b/i;
const STYLE_HEIGHT_RE = /(?:^|;)\s*height\s*:\s*(\d+)(?:\.\d+)?\s*px\b/i;

const MAX_LINK_LABEL_SCAN = 4096;

interface ScanState {
	unmatchedBacktickLengths: Set<number>;
	noMoreDoubleDollar: boolean;
	noMoreHtmlCommentClose: boolean;
}

/**
 * Parses a Markdown document in linear time and returns all candidate local file
 * references while skipping fenced code blocks, inline code spans, HTML comments,
 * and LaTeX math spans.
 */
export function parseMarkdownReferences(content: string): MarkdownReference[] {
	const refs: MarkdownReference[] = [];
	const len = content.length;
	let pos = 0;

	if (content.charCodeAt(0) === 0xfeff) {
		pos = 1;
	}

	const fmEnd = parseFrontmatter(content, pos, refs);
	if (fmEnd > pos) {
		pos = fmEnd;
	}

	const state: ScanState = {
		unmatchedBacktickLengths: new Set<number>(),
		noMoreDoubleDollar: false,
		noMoreHtmlCommentClose: false,
	};
	scanBody(content, pos, len, refs, 0, state);
	refs.sort((a, b) => a.start - b.start || a.end - b.end);
	return refs;
}

function parseFrontmatter(content: string, start: number, refs: MarkdownReference[]): number {
	const len = content.length;
	if (!content.startsWith("---", start)) return start;
	const firstNl = readNewlineEnd(content, start + 3);
	if (firstNl < 0) return start;

	// Locate closing --- or ... on its own line.
	let cursor = firstNl;
	let closeStart = -1;
	let closeEnd = -1;
	while (cursor < len) {
		const lineEnd = findLineEnd(content, cursor);
		const rawLine = content.slice(cursor, lineEnd);
		const trimmed = rawLine.trim();
		if (trimmed === "---" || trimmed === "...") {
			closeStart = cursor;
			closeEnd = skipNewline(content, lineEnd);
			break;
		}
		cursor = skipNewline(content, lineEnd);
	}
	if (closeStart < 0) return start;

	// Scan frontmatter lines for wikilinks or local file paths, skipping block scalars and ignored keys.
	let lineCursor = firstNl;
	let currentTopKey = "";
	let blockScalarBaseIndent = -1;

	while (lineCursor < closeStart) {
		const lineEnd = findLineEnd(content, lineCursor);
		const line = content.slice(lineCursor, lineEnd);
		const trimmed = line.trim();
		const indent = countLeadingSpaces(line);

		if (blockScalarBaseIndent >= 0) {
			if (!trimmed || indent > blockScalarBaseIndent) {
				lineCursor = skipNewline(content, lineEnd);
				continue;
			}
			blockScalarBaseIndent = -1;
		}

		if (!trimmed || trimmed.startsWith("#")) {
			lineCursor = skipNewline(content, lineEnd);
			continue;
		}

		const parsedLine = parseFrontmatterLineStructure(line);
		if (parsedLine.kind === "key") {
			if (indent === 0) {
				currentTopKey = parsedLine.keyName;
			}
			const afterVal = line.slice(parsedLine.valueOffset).trim();
			if (BLOCK_SCALAR_RE.test(afterVal)) {
				blockScalarBaseIndent = indent;
				lineCursor = skipNewline(content, lineEnd);
				continue;
			}
			if (
				!IGNORED_FRONTMATTER_KEYS.has(parsedLine.keyName) &&
				!(indent > 0 && IGNORED_FRONTMATTER_KEYS.has(currentTopKey))
			) {
				parseFrontmatterValue(line, parsedLine.valueOffset, lineCursor, refs);
			}
		} else if (parsedLine.kind === "list-item") {
			const afterVal = line.slice(parsedLine.valueOffset).trim();
			if (BLOCK_SCALAR_RE.test(afterVal)) {
				blockScalarBaseIndent = indent;
				lineCursor = skipNewline(content, lineEnd);
				continue;
			}
			if (!IGNORED_FRONTMATTER_KEYS.has(currentTopKey)) {
				parseFrontmatterValue(line, parsedLine.valueOffset, lineCursor, refs);
			}
		}

		lineCursor = skipNewline(content, lineEnd);
	}

	return closeEnd;
}

type FrontmatterLineStructure =
	| { kind: "key"; keyName: string; valueOffset: number }
	| { kind: "list-item"; valueOffset: number }
	| { kind: "other" };

function parseFrontmatterLineStructure(line: string): FrontmatterLineStructure {
	const len = line.length;
	let i = 0;
	while (i < len && (line[i] === " " || line[i] === "\t")) i++;
	if (i >= len) return { kind: "other" };

	// YAML sequence item: `- value`
	if (line[i] === "-" && (i + 1 === len || line[i + 1] === " " || line[i + 1] === "\t")) {
		let valPos = i + 1;
		while (valPos < len && (line[valPos] === " " || line[valPos] === "\t")) valPos++;
		return { kind: "list-item", valueOffset: valPos };
	}

	// YAML mapping key: `key: value` or `"quoted key": value`
	let keyStart = i;
	let keyEnd = -1;
	let colonPos = -1;

	if (line[i] === '"' || line[i] === "'") {
		const closeQuote = findClosingQuote(line, i + 1, line[i] as '"' | "'");
		if (closeQuote < 0) return { kind: "other" };
		keyStart = i + 1;
		keyEnd = closeQuote;
		let afterQuote = closeQuote + 1;
		while (afterQuote < len && (line[afterQuote] === " " || line[afterQuote] === "\t")) {
			afterQuote++;
		}
		if (line[afterQuote] !== ":") return { kind: "other" };
		colonPos = afterQuote;
	} else {
		for (let j = i; j < len; j++) {
			if (line[j] === ":" && (j + 1 === len || line[j + 1] === " " || line[j + 1] === "\t")) {
				keyEnd = j;
				colonPos = j;
				break;
			}
		}
	}

	if (colonPos < 0 || keyEnd <= keyStart) return { kind: "other" };

	const keyName = line.slice(keyStart, keyEnd).trim().toLowerCase();
	let valPos = colonPos + 1;
	while (valPos < len && (line[valPos] === " " || line[valPos] === "\t")) valPos++;
	return { kind: "key", keyName, valueOffset: valPos };
}

function parseFrontmatterValue(
	line: string,
	valueOffsetInLine: number,
	lineOffset: number,
	refs: MarkdownReference[],
): void {
	let valStart = valueOffsetInLine;
	let valEnd = line.length;
	while (valEnd > valStart && (line[valEnd - 1] === " " || line[valEnd - 1] === "\t")) {
		valEnd--;
	}
	if (valStart >= valEnd) return;

	// Support inline YAML flow arrays such as `attachments: ["./a.png", "[[b.pdf]]"]`
	// while preserving unquoted wikilinks (`[[...]]`).
	if (line[valStart] === "[" && !line.startsWith("[[", valStart)) {
		const arrayEnd = findUnquotedCommentStrippedEnd(line, valStart, valEnd);
		if (arrayEnd > valStart + 1 && line[arrayEnd - 1] === "]") {
			parseFrontmatterFlowArray(line, valStart + 1, arrayEnd - 1, lineOffset, refs);
			return;
		}
	}

	parseFrontmatterScalar(line, valStart, valEnd, lineOffset, refs);
}

function parseFrontmatterFlowArray(
	line: string,
	start: number,
	end: number,
	lineOffset: number,
	refs: MarkdownReference[],
): void {
	let itemStart = start;
	let i = start;
	let quote: '"' | "'" | null = null;
	let bracketDepth = 0;

	while (i <= end) {
		if (i === end || (!quote && bracketDepth === 0 && line[i] === ",")) {
			parseFrontmatterScalar(line, itemStart, i, lineOffset, refs);
			itemStart = i + 1;
			i++;
			continue;
		}

		const ch = line[i];
		if (quote) {
			if (quote === '"' && ch === "\\" && i + 1 < end) {
				i += 2;
				continue;
			}
			if (quote === "'" && ch === "'" && line[i + 1] === "'") {
				i += 2;
				continue;
			}
			if (ch === quote) {
				quote = null;
			}
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === "[") {
			bracketDepth++;
		} else if (ch === "]" && bracketDepth > 0) {
			bracketDepth--;
		}
		i++;
	}
}

function parseFrontmatterScalar(
	line: string,
	rawStart: number,
	rawEnd: number,
	lineOffset: number,
	refs: MarkdownReference[],
): void {
	let valStart = rawStart;
	let valEnd = rawEnd;

	while (valStart < valEnd && (line[valStart] === " " || line[valStart] === "\t")) valStart++;
	while (valEnd > valStart && (line[valEnd - 1] === " " || line[valEnd - 1] === "\t")) valEnd--;
	if (valStart >= valEnd) return;

	let quote: '"' | "'" | "" = "";
	const firstCh = line[valStart];
	if (firstCh === '"' || firstCh === "'") {
		const closing = findClosingQuote(line, valStart + 1, firstCh);
		if (closing < 0 || closing >= valEnd) return;
		const trailing = line.slice(closing + 1, valEnd).trim();
		if (trailing && !trailing.startsWith("#")) return;
		quote = firstCh;
		valStart += 1;
		valEnd = closing;
	} else {
		valEnd = findUnquotedCommentStrippedEnd(line, valStart, valEnd);
	}

	if (valStart >= valEnd) return;
	const rawVal = line.slice(valStart, valEnd);
	const decodedVal = unescapeYamlString(rawVal, quote);

	// Check for wikilink inside frontmatter value: [[...]] or ![[...]]
	if (
		(rawVal.startsWith("[[") || rawVal.startsWith("![[")) &&
		rawVal.endsWith("]]")
	) {
		const isEmbed = rawVal.startsWith("![[");
		const openLen = isEmbed ? 3 : 2;
		const inner = rawVal.slice(openLen, -2);
		if (!inner.includes("]") && !inner.includes("\r") && !inner.includes("\n")) {
			const split = splitWikilinkInner(inner);
			if (split.rawTarget) {
				const absStart = lineOffset + valStart;
				const absEnd = lineOffset + valEnd;
				refs.push({
					kind: "frontmatter-wikilink",
					start: absStart,
					end: absEnd,
					targetStart: absStart + openLen + split.targetStartOffset,
					targetEnd: absStart + openLen + split.targetEndOffset,
					rawTarget: unescapeYamlString(split.rawTarget, quote),
					isEmbed,
					label: split.label,
					escapedPipe: split.escapedPipe,
					frontmatterQuote: quote,
				});
			}
			return;
		}
	}

	if (isCandidateFrontmatterPath(decodedVal)) {
		const absStart = lineOffset + valStart;
		const absEnd = lineOffset + valEnd;
		refs.push({
			kind: "frontmatter-path",
			start: absStart,
			end: absEnd,
			targetStart: absStart,
			targetEnd: absEnd,
			rawTarget: decodedVal,
			isEmbed: false,
			frontmatterQuote: quote,
		});
	}
}

function findUnquotedCommentStrippedEnd(line: string, valStart: number, valEnd: number): number {
	let end = valEnd;
	for (let i = valStart + 1; i < valEnd; i++) {
		if (line[i] === "#" && (line[i - 1] === " " || line[i - 1] === "\t")) {
			end = i;
			break;
		}
	}
	while (end > valStart && (line[end - 1] === " " || line[end - 1] === "\t")) {
		end--;
	}
	return end;
}

function unescapeYamlString(value: string, quote: '"' | "'" | ""): string {
	if (quote === "'" && value.includes("''")) {
		return value.replace(/''/g, "'");
	}
	if (quote === '"' && value.includes("\\")) {
		return value.replace(/\\(["\\])/g, "$1");
	}
	return value;
}

function isCandidateFrontmatterPath(value: string): boolean {
	if (!value) return false;
	if (
		value.startsWith("#") ||
		value.startsWith("^") ||
		value.startsWith("@") ||
		value.startsWith("[") ||
		value.startsWith("{")
	) {
		return false;
	}
	const lower = value.toLowerCase();
	if (lower.startsWith("http://") || lower.startsWith("https://")) {
		return false;
	}
	if (lower.startsWith("file://")) return true;
	if (SCHEME_RE.test(value) && !WINDOWS_DRIVE_RE.test(value)) return false;
	if (EMAIL_RE.test(value)) return false;

	const clean = value.split("#")[0].split("?")[0];
	if (!hasValidFileExtension(clean)) {
		return false;
	}

	// Reject bare domain names (e.g. "example.com" or "www.obsidian.md") that have no path separator.
	if (!clean.includes("/") && !clean.includes("\\")) {
		const lastDot = clean.lastIndexOf(".");
		const tld = clean.slice(lastDot + 1).toLowerCase();
		if (COMMON_DOMAIN_TLDS.has(tld)) {
			return false;
		}
	}

	return true;
}

function hasValidFileExtension(pathStr: string): boolean {
	const lastSlash = Math.max(pathStr.lastIndexOf("/"), pathStr.lastIndexOf("\\"));
	const basename = lastSlash >= 0 ? pathStr.slice(lastSlash + 1) : pathStr;
	const lastDot = basename.lastIndexOf(".");
	if (lastDot <= 0 || lastDot === basename.length - 1) {
		return false;
	}
	const ext = basename.slice(lastDot + 1);
	if (ext.length < 1 || ext.length > 12) {
		return false;
	}
	let hasLetter = false;
	for (let i = 0; i < ext.length; i++) {
		const code = ext.charCodeAt(i);
		const isUpper = code >= 65 && code <= 90;
		const isLower = code >= 97 && code <= 122;
		const isDigit = code >= 48 && code <= 57;
		if (!isUpper && !isLower && !isDigit) {
			return false;
		}
		if (isUpper || isLower) {
			hasLetter = true;
		}
	}
	return hasLetter;
}

function scanBody(
	content: string,
	start: number,
	end: number,
	refs: MarkdownReference[],
	initialHtmlDepth: number,
	state: ScanState,
): void {
	let i = start;
	let atLineStart = true;
	let htmlContainerDepth = initialHtmlDepth;

	while (i < end) {
		if (atLineStart) {
			atLineStart = false;
			const lineStart = i;
			const lineEnd = findLineEnd(content, i);
			const prefix = skipBlockquotePrefix(content, lineStart, lineEnd);
			const probe = prefix.pos;

			// 1. Fenced code block (``` or ~~~), including indented fences inside lists.
			const fenceChar = content[probe];
			if (fenceChar === "`" || fenceChar === "~") {
				let fenceLen = 0;
				while (probe + fenceLen < lineEnd && content[probe + fenceLen] === fenceChar) {
					fenceLen++;
				}
				if (fenceLen >= 3) {
					const rest = content.slice(probe + fenceLen, lineEnd);
					// Backtick info strings cannot contain backticks in CommonMark.
					if (fenceChar === "~" || !rest.includes("`")) {
						const afterOpenLine = skipNewline(content, lineEnd);
						const closedPos = skipFencedCodeBlock(
							content,
							afterOpenLine,
							end,
							fenceChar,
							fenceLen,
							prefix.quoteDepth,
							prefix.leadingSpaces >= 4,
						);
						if (closedPos >= 0) {
							i = closedPos;
							atLineStart = true;
							continue;
						}
					}
				}
			}

			// 2. Display math block ($$ on its own line)
			if (prefix.leadingSpaces < 4 && content.startsWith("$$", probe)) {
				const after = content.slice(probe + 2, lineEnd).trim();
				if (after === "") {
					i = skipDisplayMathBlock(
						content,
						skipNewline(content, lineEnd),
						end,
						prefix.quoteDepth,
					);
					atLineStart = true;
					continue;
				}
			}

			// 3. Reference-style link definition: [label]: dest "title"
			if (prefix.leadingSpaces < 4 && content[probe] === "[" && content[probe + 1] !== "[") {
				const refDef = tryParseReferenceDefinition(content, probe, lineEnd, prefix.quoteDepth);
				if (refDef) {
					refs.push(refDef);
					i = skipNewline(content, lineEnd);
					atLineStart = true;
					continue;
				}
			}
		}

		const ch = content[i];

		if (ch === "\n") {
			i++;
			atLineStart = true;
			continue;
		}
		if (ch === "\r") {
			i = content[i + 1] === "\n" ? i + 2 : i + 1;
			atLineStart = true;
			continue;
		}

		// Backslash escape
		if (ch === "\\" && i + 1 < end && content[i + 1] !== "\n" && content[i + 1] !== "\r") {
			i += 2;
			continue;
		}

		// Inline code span
		if (ch === "`") {
			i = skipInlineCodeSpan(content, i, end, state);
			continue;
		}

		// Inline/display math ($...$ or $$...$$)
		if (ch === "$") {
			const mathEnd = trySkipMathSpan(content, i, end, state);
			if (mathEnd > i) {
				i = mathEnd;
				continue;
			}
		}

		// HTML comments & tags
		if (ch === "<") {
			if (content.startsWith("<!--", i)) {
				if (state.noMoreHtmlCommentClose) {
					i = end;
					continue;
				}
				const closeIdx = content.indexOf("-->", i + 4);
				if (closeIdx >= 0 && closeIdx + 3 <= end) {
					i = closeIdx + 3;
				} else {
					state.noMoreHtmlCommentClose = true;
					i = end;
				}
				continue;
			}
			const tagResult = tryParseHtmlTag(content, i, end, htmlContainerDepth);
			if (tagResult) {
				htmlContainerDepth = tagResult.nextHtmlDepth;
				if (tagResult.ref) {
					refs.push(tagResult.ref);
				}
				i = tagResult.nextPos;
				continue;
			}
		}

		// Wikilink embed ![[...]] or Markdown embed ![...](...)
		if (ch === "!" && i + 1 < end && content[i + 1] === "[") {
			if (i + 2 < end && content[i + 2] === "[") {
				const wiki = tryParseWikilink(content, i, end, true);
				if (wiki) {
					refs.push(wiki.ref);
					i = wiki.nextPos;
					continue;
				}
			} else {
				const md = tryParseMarkdownLink(content, i, end, true, refs, htmlContainerDepth, state);
				if (md) {
					refs.push(md.ref);
					i = md.nextPos;
					continue;
				}
			}
		}

		// Wikilink [[...]] or Markdown link [...](...)
		if (ch === "[") {
			if (i + 1 < end && content[i + 1] === "[") {
				const wiki = tryParseWikilink(content, i, end, false);
				if (wiki) {
					refs.push(wiki.ref);
					i = wiki.nextPos;
					continue;
				}
			} else {
				const md = tryParseMarkdownLink(content, i, end, false, refs, htmlContainerDepth, state);
				if (md) {
					refs.push(md.ref);
					i = md.nextPos;
					continue;
				}
			}
		}

		i++;
	}
}

function skipBlockquotePrefix(
	content: string,
	lineStart: number,
	lineEnd: number,
): { pos: number; quoteDepth: number; leadingSpaces: number } {
	let probe = lineStart;
	let quoteDepth = 0;

	while (probe < lineEnd) {
		let spaces = 0;
		while (probe + spaces < lineEnd && content[probe + spaces] === " " && spaces < 3) {
			spaces++;
		}
		if (probe + spaces < lineEnd && content[probe + spaces] === ">") {
			quoteDepth++;
			probe += spaces + 1;
			if (probe < lineEnd && content[probe] === " ") {
				probe++;
			}
		} else {
			break;
		}
	}

	let leadingSpaces = 0;
	while (probe < lineEnd && (content[probe] === " " || content[probe] === "\t")) {
		leadingSpaces += content[probe] === "\t" ? 4 : 1;
		probe++;
	}

	return { pos: probe, quoteDepth, leadingSpaces };
}

function skipFencedCodeBlock(
	content: string,
	start: number,
	end: number,
	fenceChar: string,
	minLen: number,
	fenceQuoteDepth: number,
	requireClosingFence: boolean,
): number {
	let cursor = start;
	while (cursor < end) {
		const lineEnd = findLineEnd(content, cursor);
		const prefix = skipBlockquotePrefix(content, cursor, lineEnd);

		// A fenced code block inside a blockquote ends if the blockquote terminates.
		if (fenceQuoteDepth > 0 && prefix.quoteDepth < fenceQuoteDepth) {
			return cursor;
		}

		const probe = prefix.pos;
		let count = 0;
		while (probe + count < lineEnd && content[probe + count] === fenceChar) {
			count++;
		}
		if (count >= minLen && content.slice(probe + count, lineEnd).trim() === "") {
			return skipNewline(content, lineEnd);
		}
		cursor = skipNewline(content, lineEnd);
	}
	return requireClosingFence ? -1 : end;
}

function skipDisplayMathBlock(
	content: string,
	start: number,
	end: number,
	quoteDepth: number,
): number {
	let cursor = start;
	while (cursor < end) {
		const lineEnd = findLineEnd(content, cursor);
		const prefix = skipBlockquotePrefix(content, cursor, lineEnd);
		if (quoteDepth > 0 && prefix.quoteDepth < quoteDepth) {
			return cursor;
		}
		if (content.slice(prefix.pos, lineEnd).trim() === "$$") {
			return skipNewline(content, lineEnd);
		}
		cursor = skipNewline(content, lineEnd);
	}
	return end;
}

function skipInlineCodeSpan(
	content: string,
	start: number,
	end: number,
	state: ScanState,
): number {
	let ticks = 0;
	while (start + ticks < end && content[start + ticks] === "`") {
		ticks++;
	}
	if (state.unmatchedBacktickLengths.has(ticks)) {
		return start + ticks;
	}

	let cursor = start + ticks;
	while (cursor < end) {
		if (content[cursor] === "`") {
			let run = 0;
			while (cursor + run < end && content[cursor + run] === "`") {
				run++;
			}
			if (run === ticks) {
				return cursor + run;
			}
			cursor += run;
		} else {
			cursor++;
		}
	}

	// No matching closing backticks anywhere ahead in this scan window.
	state.unmatchedBacktickLengths.add(ticks);
	return start + ticks;
}

function isMathOpeningDelimiterBeforeDollar(ch: string): boolean {
	return (
		ch === " " ||
		ch === "\t" ||
		ch === "\n" ||
		ch === "\r" ||
		ch === "(" ||
		ch === "[" ||
		ch === '"' ||
		ch === "'" ||
		ch === "\u201c" ||
		ch === "\u2018" ||
		ch === "\uff08" ||
		ch === "\u3010"
	);
}

function trySkipMathSpan(
	content: string,
	start: number,
	end: number,
	state: ScanState,
): number {
	// Display inline $$...$$
	if (start + 1 < end && content[start + 1] === "$") {
		if (state.noMoreDoubleDollar) {
			return start;
		}
		let cursor = start + 2;
		while (cursor + 1 < end) {
			if (content[cursor] === "\\" && cursor + 1 < end) {
				cursor += 2;
				continue;
			}
			if (content[cursor] === "$" && content[cursor + 1] === "$") {
				return cursor + 2;
			}
			cursor++;
		}
		state.noMoreDoubleDollar = true;
		return start;
	}

	// Single-dollar inline math $...$ (single line, cannot swallow currency amounts).
	const nextCh = content[start + 1];
	if (!nextCh || nextCh === " " || nextCh === "\t" || nextCh === "\n" || nextCh === "\r") {
		return start;
	}

	let cursor = start + 1;
	while (cursor < end) {
		const ch = content[cursor];
		if (ch === "\n" || ch === "\r") {
			return start;
		}
		if (ch === "\\" && cursor + 1 < end) {
			cursor += 2;
			continue;
		}
		if (ch === "$") {
			const prev = content[cursor - 1];
			const after = content[cursor + 1];
			if (
				!isMathOpeningDelimiterBeforeDollar(prev) &&
				!(after && after >= "0" && after <= "9")
			) {
				return cursor + 1;
			}
			// An unescaped '$' that cannot close math means the earlier '$' was not math (e.g. "$100").
			return start;
		}
		cursor++;
	}
	return start;
}

function tryParseReferenceDefinition(
	content: string,
	start: number,
	lineEnd: number,
	quoteDepth: number,
): MarkdownReference | null {
	// Skip footnote definitions `[^id]: ...` and callout headers `> [!note]: ...`.
	if (content[start + 1] === "^") {
		return null;
	}
	if (quoteDepth > 0 && content[start + 1] === "!") {
		return null;
	}

	let i = start + 1;
	while (i < lineEnd) {
		if (content[i] === "\\" && i + 1 < lineEnd) {
			i += 2;
			continue;
		}
		if (content[i] === "]") break;
		if (content[i] === "[") return null;
		i++;
	}
	if (i >= lineEnd || i === start + 1 || content[i] !== "]" || content[i + 1] !== ":") {
		return null;
	}

	// CommonMark link reference labels must contain at least one non-whitespace character (excludes `[ ]: ...`).
	if (!content.slice(start + 1, i).trim()) {
		return null;
	}

	let cursor = i + 2;
	while (cursor < lineEnd && (content[cursor] === " " || content[cursor] === "\t")) {
		cursor++;
	}
	if (cursor >= lineEnd) return null;

	const dest = parseDestination(content, cursor, lineEnd, false);
	if (!dest || !dest.rawTarget) return null;

	let restCursor = dest.afterDest;
	while (restCursor < lineEnd && (content[restCursor] === " " || content[restCursor] === "\t")) {
		restCursor++;
	}
	let title: string | undefined;
	if (restCursor < lineEnd) {
		const parsedTitle = parseOptionalTitle(content, restCursor, lineEnd);
		if (!parsedTitle) return null;
		title = parsedTitle.title;
		restCursor = parsedTitle.nextPos;
		while (restCursor < lineEnd && (content[restCursor] === " " || content[restCursor] === "\t")) {
			restCursor++;
		}
		if (restCursor < lineEnd) return null;
	}

	return {
		kind: "reference-def",
		start,
		end: lineEnd,
		targetStart: dest.targetStart,
		targetEnd: dest.targetEnd,
		rawTarget: dest.rawTarget,
		isEmbed: false,
		title,
		angleBracketed: dest.angleBracketed,
	};
}

function tryParseWikilink(
	content: string,
	start: number,
	end: number,
	isEmbed: boolean,
): { ref: MarkdownReference; nextPos: number } | null {
	const openLen = isEmbed ? 3 : 2;
	let i = start + openLen;
	while (i + 1 < end) {
		const ch = content[i];
		if (ch === "\n" || ch === "\r") return null;
		// Abort if another `[[` starts before closing `]]` so unclosed `[[` never swallows later wikilinks.
		if (ch === "[" && content[i + 1] === "[") return null;
		if (ch === "]" && content[i + 1] === "]") {
			const inner = content.slice(start + openLen, i);
			if (!inner.trim()) return null;
			const split = splitWikilinkInner(inner);
			if (!split.rawTarget) return null;
			return {
				ref: {
					kind: isEmbed ? "wikilink-embed" : "wikilink",
					start,
					end: i + 2,
					targetStart: start + openLen + split.targetStartOffset,
					targetEnd: start + openLen + split.targetEndOffset,
					rawTarget: split.rawTarget,
					isEmbed,
					label: split.label,
					escapedPipe: split.escapedPipe,
				},
				nextPos: i + 2,
			};
		}
		i++;
	}
	return null;
}

function splitWikilinkInner(inner: string): {
	rawTarget: string;
	targetStartOffset: number;
	targetEndOffset: number;
	label?: string;
	escapedPipe: boolean;
} {
	let targetSliceEnd = inner.length;
	let label: string | undefined;
	let escapedPipe = false;

	for (let i = 0; i < inner.length; i++) {
		if (inner[i] === "\\" && inner[i + 1] === "|") {
			targetSliceEnd = i;
			label = inner.slice(i + 2);
			escapedPipe = true;
			break;
		}
		if (inner[i] === "|") {
			targetSliceEnd = i;
			label = inner.slice(i + 1);
			escapedPipe = false;
			break;
		}
	}

	let startOff = 0;
	let endOff = targetSliceEnd;
	while (startOff < endOff && (inner[startOff] === " " || inner[startOff] === "\t")) {
		startOff++;
	}
	while (endOff > startOff && (inner[endOff - 1] === " " || inner[endOff - 1] === "\t")) {
		endOff--;
	}

	return {
		rawTarget: inner.slice(startOff, endOff),
		targetStartOffset: 0,
		targetEndOffset: targetSliceEnd,
		label,
		escapedPipe,
	};
}

function tryParseMarkdownLink(
	content: string,
	start: number,
	end: number,
	isEmbed: boolean,
	refs: MarkdownReference[],
	htmlDepth: number,
	state: ScanState,
): { ref: MarkdownReference; nextPos: number } | null {
	const labelStart = start + (isEmbed ? 2 : 1);
	const scanLimit = Math.min(end, labelStart + MAX_LINK_LABEL_SCAN);
	let i = labelStart;
	let bracketDepth = 1;

	while (i < scanLimit && bracketDepth > 0) {
		const ch = content[i];
		if (ch === "\\" && i + 1 < scanLimit) {
			i += 2;
			continue;
		}
		if (ch === "`") {
			i = skipInlineCodeSpan(content, i, scanLimit, state);
			continue;
		}
		if (ch === "\n" && isBlankLineAhead(content, i + 1, scanLimit)) {
			return null;
		}
		if (ch === "[") {
			bracketDepth++;
		} else if (ch === "]") {
			bracketDepth--;
			if (bracketDepth === 0) break;
		}
		i++;
	}

	if (bracketDepth !== 0 || i + 1 >= end || content[i + 1] !== "(") {
		return null;
	}

	const labelEnd = i;
	let cursor = i + 2;
	while (cursor < end && (content[cursor] === " " || content[cursor] === "\t")) {
		cursor++;
	}

	let dest = parseDestination(content, cursor, end, true);
	let title: string | undefined;
	let closeParenPos = -1;

	if (dest && dest.rawTarget) {
		let after = dest.afterDest;
		while (after < end && (content[after] === " " || content[after] === "\t")) {
			after++;
		}
		if (after < end && content[after] !== ")") {
			const parsedTitle = parseOptionalTitle(content, after, end);
			if (parsedTitle) {
				title = parsedTitle.title;
				after = parsedTitle.nextPos;
				while (after < end && (content[after] === " " || content[after] === "\t")) {
					after++;
				}
			}
		}
		if (after < end && content[after] === ")") {
			closeParenPos = after;
		}
	}

	// Fallback for Obsidian/Typora links with unencoded spaces inside `(...)` on a single line.
	if (closeParenPos < 0 && content[cursor] !== "<") {
		const spaced = tryParseSpacedDestination(content, cursor, end);
		if (spaced) {
			dest = spaced.dest;
			title = spaced.title;
			closeParenPos = spaced.closeParenPos;
		}
	}

	if (closeParenPos < 0 || !dest || !dest.rawTarget) {
		return null;
	}

	// Scan inside link label for nested images/embeds (e.g. [![badge](a.png)](b.pdf)).
	const beforeCount = refs.length;
	if (!isEmbed && labelEnd > labelStart) {
		const labelState: ScanState = {
			unmatchedBacktickLengths: new Set<number>(),
			noMoreDoubleDollar: false,
			noMoreHtmlCommentClose: false,
		};
		scanBody(content, labelStart, labelEnd, refs, htmlDepth, labelState);
		for (let idx = beforeCount; idx < refs.length; idx++) {
			refs[idx].insideLinkLabel = true;
		}
	}
	const hasNestedReference = refs.length > beforeCount;

	return {
		ref: {
			kind: isEmbed ? "markdown-embed" : "markdown-link",
			start,
			end: closeParenPos + 1,
			targetStart: dest.targetStart,
			targetEnd: dest.targetEnd,
			rawTarget: dest.rawTarget,
			isEmbed,
			label: content.slice(labelStart, labelEnd),
			title,
			angleBracketed: dest.angleBracketed,
			hasNestedReference,
		},
		nextPos: closeParenPos + 1,
	};
}

interface ParsedDestination {
	targetStart: number;
	targetEnd: number;
	rawTarget: string;
	afterDest: number;
	angleBracketed: boolean;
}

function parseDestination(
	content: string,
	start: number,
	end: number,
	stopAtParen: boolean,
): ParsedDestination | null {
	if (start >= end) return null;

	// Angle-bracketed destination: <path with spaces.png>
	if (content[start] === "<") {
		let i = start + 1;
		while (i < end) {
			const ch = content[i];
			if (ch === "\\" && i + 1 < end) {
				i += 2;
				continue;
			}
			if (ch === "\n" || ch === "\r" || ch === "<") return null;
			if (ch === ">") {
				const rawTarget = content.slice(start + 1, i).trim();
				return {
					targetStart: start,
					targetEnd: i + 1,
					rawTarget,
					afterDest: i + 1,
					angleBracketed: true,
				};
			}
			i++;
		}
		return null;
	}

	// Unbracketed destination with balanced parentheses support.
	let i = start;
	let parenDepth = 0;
	while (i < end) {
		const ch = content[i];
		if (ch === "\\" && i + 1 < end) {
			i += 2;
			continue;
		}
		if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
			break;
		}
		if (ch === "(") {
			parenDepth++;
		} else if (ch === ")") {
			if (stopAtParen && parenDepth === 0) break;
			if (parenDepth > 0) parenDepth--;
		}
		i++;
	}

	if (i === start) return null;
	return {
		targetStart: start,
		targetEnd: i,
		rawTarget: content.slice(start, i),
		afterDest: i,
		angleBracketed: false,
	};
}

function tryParseSpacedDestination(
	content: string,
	start: number,
	end: number,
): { dest: ParsedDestination; title?: string; closeParenPos: number } | null {
	let i = start;
	let parenDepth = 0;
	let quote: '"' | "'" | null = null;
	let closeParenPos = -1;

	while (i < end) {
		const ch = content[i];
		if (ch === "\n" || ch === "\r") return null;
		if (ch === "\\" && i + 1 < end) {
			i += 2;
			continue;
		}
		if (quote) {
			if (ch === quote) quote = null;
			i++;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			i++;
			continue;
		}
		if (ch === "(") {
			parenDepth++;
		} else if (ch === ")") {
			if (parenDepth === 0) {
				closeParenPos = i;
				break;
			}
			parenDepth--;
		}
		i++;
	}

	if (closeParenPos <= start) return null;

	let targetEnd = closeParenPos;
	while (targetEnd > start && (content[targetEnd - 1] === " " || content[targetEnd - 1] === "\t")) {
		targetEnd--;
	}
	if (targetEnd <= start) return null;

	let title: string | undefined;
	const lastChar = content[targetEnd - 1];
	if (lastChar === '"' || lastChar === "'") {
		// Check if trailing quoted string is an optional title preceded by whitespace.
		let titleStart = targetEnd - 2;
		while (titleStart > start) {
			if (content[titleStart] === lastChar && content[titleStart - 1] !== "\\") {
				break;
			}
			titleStart--;
		}
		if (
			titleStart > start &&
			content[titleStart] === lastChar &&
			(content[titleStart - 1] === " " || content[titleStart - 1] === "\t")
		) {
			title = content.slice(titleStart, targetEnd);
			targetEnd = titleStart - 1;
			while (
				targetEnd > start &&
				(content[targetEnd - 1] === " " || content[targetEnd - 1] === "\t")
			) {
				targetEnd--;
			}
		}
	}

	const rawTarget = content.slice(start, targetEnd);
	if (!rawTarget || !rawTarget.includes(" ")) return null;

	// Require the unencoded-space target to look like a real path/file so prose like `[a](b c)` is not matched.
	const clean = rawTarget.split("#")[0].split("?")[0];
	const looksLikePath =
		hasValidFileExtension(clean) ||
		clean.startsWith("./") ||
		clean.startsWith("../") ||
		clean.startsWith("/") ||
		clean.toLowerCase().startsWith("file://") ||
		WINDOWS_DRIVE_RE.test(clean);

	if (!looksLikePath) return null;

	return {
		dest: {
			targetStart: start,
			targetEnd,
			rawTarget,
			afterDest: targetEnd,
			angleBracketed: false,
		},
		title,
		closeParenPos,
	};
}

function parseOptionalTitle(
	content: string,
	start: number,
	end: number,
): { title: string; nextPos: number } | null {
	const quote = content[start];
	const closeChar = quote === '"' ? '"' : quote === "'" ? "'" : quote === "(" ? ")" : "";
	if (!closeChar) return null;

	let i = start + 1;
	while (i < end) {
		if (content[i] === "\\" && i + 1 < end) {
			i += 2;
			continue;
		}
		if (content[i] === "\n" || content[i] === "\r") return null;
		if (content[i] === closeChar) {
			return {
				title: content.slice(start, i + 1),
				nextPos: i + 1,
			};
		}
		i++;
	}
	return null;
}

function tryParseHtmlTag(
	content: string,
	start: number,
	end: number,
	htmlDepth: number,
): { ref?: MarkdownReference; nextPos: number; nextHtmlDepth: number } | null {
	if (start + 2 >= end) return null;

	const isClosing = content[start + 1] === "/";
	const nameStart = isClosing ? start + 2 : start + 1;
	const firstNameChar = content[nameStart];
	if (!firstNameChar || !isAsciiLetter(firstNameChar.charCodeAt(0))) {
		return null;
	}

	let nameEnd = nameStart + 1;
	while (nameEnd < end && isHtmlTagNameChar(content.charCodeAt(nameEnd))) {
		nameEnd++;
	}
	const tagName = content.slice(nameStart, nameEnd).toLowerCase();

	// Tag name must be followed by whitespace, /, or >.
	const afterName = content[nameEnd];
	if (
		afterName !== ">" &&
		afterName !== "/" &&
		afterName !== " " &&
		afterName !== "\t" &&
		afterName !== "\n" &&
		afterName !== "\r"
	) {
		return null;
	}

	// Find tag end '>' respecting quoted attribute values.
	let i = nameEnd;
	let quote: string | null = null;
	while (i < end) {
		const ch = content[i];
		if (quote) {
			if (ch === quote) quote = null;
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === ">") {
			break;
		}
		i++;
	}
	if (i >= end || content[i] !== ">") return null;
	const tagEnd = i + 1;
	const selfClosing = content[i - 1] === "/";

	const isContainer = HTML_BLOCK_CONTAINERS.has(tagName);
	if (isClosing) {
		const nextHtmlDepth = isContainer ? Math.max(0, htmlDepth - 1) : htmlDepth;
		return { nextPos: tagEnd, nextHtmlDepth };
	}

	const spec = HTML_TARGET_ATTRS[tagName];
	if (!spec) {
		const nextHtmlDepth = isContainer && !selfClosing ? htmlDepth + 1 : htmlDepth;
		return { nextPos: tagEnd, nextHtmlDepth };
	}

	const attrSection = content.slice(nameEnd, selfClosing ? i - 1 : i);
	const attrs = parseHtmlAttributes(attrSection, nameEnd);
	const targetAttr = attrs.get(spec.attr);
	if (!targetAttr || !targetAttr.value.trim()) {
		const nextHtmlDepth = isContainer && !selfClosing ? htmlDepth + 1 : htmlDepth;
		return { nextPos: tagEnd, nextHtmlDepth };
	}

	let fullEnd = tagEnd;
	let innerText: string | undefined;
	let isSelfContained = htmlDepth === 0;
	let consumedClosingTag = false;

	if (tagName === "a" && !selfClosing) {
		const closed = findImmediateClosingHtmlTag(content, "a", tagEnd, end, false);
		if (closed) {
			fullEnd = closed.closeEnd;
			innerText = content.slice(tagEnd, closed.closeStart).trim();
			consumedClosingTag = true;
		} else {
			isSelfContained = false;
		}
	} else if (
		(tagName === "video" ||
			tagName === "audio" ||
			tagName === "object" ||
			tagName === "iframe") &&
		!selfClosing
	) {
		const closed = findImmediateClosingHtmlTag(content, tagName, tagEnd, end, true);
		if (closed) {
			fullEnd = closed.closeEnd;
			consumedClosingTag = true;
		} else {
			isSelfContained = false;
		}
	} else if (tagName === "source") {
		isSelfContained = false;
	}

	// Only increment container depth if this opening tag was not already closed and consumed.
	const nextHtmlDepth =
		isContainer && !selfClosing && !consumedClosingTag ? htmlDepth + 1 : htmlDepth;

	const width = extractDimension(attrs.get("width")?.value, attrs.get("style")?.value, "width");
	const height = extractDimension(attrs.get("height")?.value, attrs.get("style")?.value, "height");
	const alt = attrs.get("alt")?.value;

	return {
		ref: {
			kind: "html-tag",
			start,
			end: fullEnd,
			targetStart: targetAttr.valueStart,
			targetEnd: targetAttr.valueEnd,
			rawTarget: targetAttr.value.trim(),
			isEmbed: spec.isEmbed,
			label: alt ?? innerText,
			htmlTag: {
				tagName,
				attrName: spec.attr,
				alt,
				width,
				height,
				innerText,
				isSelfContained,
			},
		},
		nextPos: fullEnd,
		nextHtmlDepth,
	};
}

/**
 * Scans forward from `fromPos` without allocating lowercased copies of `content`,
 * matching an immediate `</tagName>` closing tag with no nested `<` tags in between.
 */
function findImmediateClosingHtmlTag(
	content: string,
	tagName: string,
	fromPos: number,
	end: number,
	allowNewlines: boolean,
): { closeStart: number; closeEnd: number } | null {
	let pos = fromPos;
	while (pos < end) {
		const ch = content[pos];
		if (!allowNewlines && (ch === "\n" || ch === "\r")) {
			return null;
		}
		if (ch === "<") {
			if (content[pos + 1] !== "/") {
				return null;
			}
			const nameStart = pos + 2;
			const nameEnd = nameStart + tagName.length;
			if (nameEnd >= end) {
				return null;
			}
			if (content.slice(nameStart, nameEnd).toLowerCase() !== tagName) {
				return null;
			}
			let closeCursor = nameEnd;
			while (
				closeCursor < end &&
				(content[closeCursor] === " " ||
					content[closeCursor] === "\t" ||
					content[closeCursor] === "\n" ||
					content[closeCursor] === "\r")
			) {
				closeCursor++;
			}
			if (closeCursor < end && content[closeCursor] === ">") {
				return { closeStart: pos, closeEnd: closeCursor + 1 };
			}
			return null;
		}
		pos++;
	}
	return null;
}

interface ParsedHtmlAttr {
	value: string;
	valueStart: number;
	valueEnd: number;
}

function parseHtmlAttributes(section: string, baseOffset: number): Map<string, ParsedHtmlAttr> {
	const map = new Map<string, ParsedHtmlAttr>();
	const len = section.length;
	let i = 0;

	while (i < len) {
		while (i < len && isWhitespaceCode(section.charCodeAt(i))) i++;
		if (i >= len) break;

		const nameStart = i;
		while (i < len && isHtmlAttrNameChar(section.charCodeAt(i))) i++;
		const name = section.slice(nameStart, i).toLowerCase();
		if (!name) {
			i++;
			continue;
		}

		while (i < len && isWhitespaceCode(section.charCodeAt(i))) i++;
		if (section[i] !== "=") {
			continue;
		}
		i++;
		while (i < len && isWhitespaceCode(section.charCodeAt(i))) i++;
		if (i >= len) break;

		let valueStart: number;
		let valueEnd: number;
		const quote = section[i];
		if (quote === '"' || quote === "'") {
			valueStart = i + 1;
			i++;
			while (i < len && section[i] !== quote) i++;
			valueEnd = i;
			if (i < len) i++;
		} else {
			valueStart = i;
			while (i < len && !isWhitespaceCode(section.charCodeAt(i))) i++;
			valueEnd = i;
		}

		map.set(name, {
			value: section.slice(valueStart, valueEnd),
			valueStart: baseOffset + valueStart,
			valueEnd: baseOffset + valueEnd,
		});
	}

	return map;
}

function extractDimension(
	attrVal: string | undefined,
	styleVal: string | undefined,
	prop: "width" | "height",
): string | undefined {
	if (attrVal) {
		const m = ATTR_DIMENSION_RE.exec(attrVal);
		if (m) return m[1];
	}
	if (styleVal) {
		const re = prop === "width" ? STYLE_WIDTH_RE : STYLE_HEIGHT_RE;
		const m = re.exec(styleVal);
		if (m) return m[1];
	}
	return undefined;
}

function countLeadingSpaces(line: string): number {
	let spaces = 0;
	for (let i = 0; i < line.length; i++) {
		if (line[i] === " ") spaces++;
		else if (line[i] === "\t") spaces += 2;
		else break;
	}
	return spaces;
}

function isBlankLineAhead(content: string, pos: number, end: number): boolean {
	let i = pos;
	while (i < end && (content[i] === " " || content[i] === "\t")) {
		i++;
	}
	return i < end && (content[i] === "\n" || content[i] === "\r");
}

function isAsciiLetter(code: number): boolean {
	return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isHtmlTagNameChar(code: number): boolean {
	return isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 45;
}

function isHtmlAttrNameChar(code: number): boolean {
	return (
		isAsciiLetter(code) ||
		(code >= 48 && code <= 57) ||
		code === 45 ||
		code === 58 ||
		code === 95
	);
}

function isWhitespaceCode(code: number): boolean {
	return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function findLineEnd(content: string, start: number): number {
	let i = start;
	const len = content.length;
	while (i < len && content[i] !== "\n" && content[i] !== "\r") {
		i++;
	}
	return i;
}

function skipNewline(content: string, pos: number): number {
	if (content[pos] === "\r" && content[pos + 1] === "\n") return pos + 2;
	if (content[pos] === "\n" || content[pos] === "\r") return pos + 1;
	return pos;
}

function readNewlineEnd(content: string, pos: number): number {
	let i = pos;
	while (i < content.length && (content[i] === " " || content[i] === "\t")) i++;
	if (content[i] === "\r" && content[i + 1] === "\n") return i + 2;
	if (content[i] === "\n" || content[i] === "\r") return i + 1;
	return -1;
}

function findClosingQuote(line: string, start: number, quote: '"' | "'"): number {
	for (let i = start; i < line.length; i++) {
		if (quote === '"' && line[i] === "\\" && i + 1 < line.length) {
			i++;
			continue;
		}
		if (quote === "'" && line[i] === "'" && line[i + 1] === "'") {
			i++;
			continue;
		}
		if (line[i] === quote) return i;
	}
	return -1;
}
