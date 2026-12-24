import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseMarkdownReferences } from "../src/markdown-parser.ts";

describe("parseMarkdownReferences", () => {
	it("handles UTF-8 BOM and CRLF line endings consistently", () => {
		const md = [
			"\uFEFF---",
			"title: Report",
			"cover: ./images/cover.png",
			"---",
			"",
			"![Chart](./assets/chart.png)",
			"![[diagram.svg|300]]",
			'<img src="./fig.jpg" width="240" />',
		].join("\r\n");

		const refs = parseMarkdownReferences(md);
		assert.equal(refs.length, 4);
		assert.equal(refs[0].kind, "frontmatter-path");
		assert.equal(refs[0].rawTarget, "./images/cover.png");
		assert.equal(md.slice(refs[0].targetStart, refs[0].targetEnd), "./images/cover.png");

		assert.equal(refs[1].kind, "markdown-embed");
		assert.equal(refs[1].rawTarget, "./assets/chart.png");
		assert.equal(md.slice(refs[1].targetStart, refs[1].targetEnd), "./assets/chart.png");

		assert.equal(refs[2].kind, "wikilink-embed");
		assert.equal(refs[2].rawTarget, "diagram.svg");
		assert.equal(refs[2].label, "300");

		assert.equal(refs[3].kind, "html-tag");
		assert.equal(refs[3].rawTarget, "./fig.jpg");
		assert.equal(md.slice(refs[3].targetStart, refs[3].targetEnd), "./fig.jpg");
	});

	it("parses markdown images, links, angle-bracketed paths, balanced parens, titles, fragments, and Obsidian sizes", () => {
		const md = [
			'![Alt text](./assets/photo%201.png "Figure 1")',
			"[Read PDF](<./my docs/study (2026).pdf#page=3> 'Ref')",
			"![](imgs/diagram(1).svg)",
			"![Nested parens](imgs/a(b(c)).png (Paren Title))",
			"![Diagram|200](./obs-size.png) and ![Wide|320x180](./obs-both.png?v=1#top)",
			'![Escaped title](./t.png "He said \\"ok\\"")',
		].join("\n");

		const refs = parseMarkdownReferences(md);
		assert.equal(refs.length, 7);

		assert.equal(refs[0].kind, "markdown-embed");
		assert.equal(refs[0].rawTarget, "./assets/photo%201.png");
		assert.equal(refs[0].label, "Alt text");
		assert.equal(refs[0].title, '"Figure 1"');

		assert.equal(refs[1].kind, "markdown-link");
		assert.equal(refs[1].rawTarget, "./my docs/study (2026).pdf#page=3");
		assert.equal(refs[1].angleBracketed, true);
		assert.equal(refs[1].label, "Read PDF");
		assert.equal(refs[1].title, "'Ref'");

		assert.equal(refs[2].kind, "markdown-embed");
		assert.equal(refs[2].rawTarget, "imgs/diagram(1).svg");
		assert.equal(refs[2].label, "");

		assert.equal(refs[3].rawTarget, "imgs/a(b(c)).png");
		assert.equal(refs[3].title, "(Paren Title)");

		assert.equal(refs[4].rawTarget, "./obs-size.png");
		assert.equal(refs[4].label, "Diagram|200");

		assert.equal(refs[5].rawTarget, "./obs-both.png?v=1#top");
		assert.equal(refs[5].label, "Wide|320x180");

		assert.equal(refs[6].rawTarget, "./t.png");
		assert.equal(refs[6].title, '"He said \\"ok\\""');
	});

	it("respects backslash escapes and ignores unclosed links", () => {
		const md = [
			"\\!\\[escaped-both](./nope0.png)",
			"\\![escaped-bang](./link-not-embed.pdf)",
			"\\[escaped-link](./nope2.pdf)",
			"![unclosed(./nope3.png)",
			"![real](./yes.png)",
		].join("\n");

		const refs = parseMarkdownReferences(md);
		assert.equal(refs.length, 2);
		assert.equal(refs[0].kind, "markdown-link");
		assert.equal(refs[0].rawTarget, "./link-not-embed.pdf");
		assert.equal(refs[1].kind, "markdown-embed");
		assert.equal(refs[1].rawTarget, "./yes.png");
	});

	it("parses nested images inside links without losing either reference", () => {
		const md = "[![thumb](./thumb.png)](./full-paper.pdf)";
		const refs = parseMarkdownReferences(md);
		assert.equal(refs.length, 2);

		const outer = refs.find((r) => r.kind === "markdown-link");
		const inner = refs.find((r) => r.kind === "markdown-embed");
		assert.ok(outer);
		assert.ok(inner);
		assert.equal(outer.rawTarget, "./full-paper.pdf");
		assert.equal(outer.hasNestedReference, true);
		assert.equal(inner.rawTarget, "./thumb.png");
		assert.equal(inner.insideLinkLabel, true);
		assert.ok(inner.end <= outer.targetStart);
	});

	it("parses reference-style link definitions and ignores callouts, checkboxes, and footnotes", () => {
		const md = [
			"See ![Chart][chart-1] and [Manual][doc].",
			"",
			'[chart-1]: ./charts/result.png "Results"',
			"   [doc]: <./files/user guide.pdf>",
			"> [quoted-ref]: ./quoted/diagram.png",
			"> [!note] Callout title",
			"> [!note]: ./callout-colon.png",
			"[ ]: ./empty-checkbox.png",
			"- [ ] Todo item: ./not-a-ref.png",
			"[^1]: ./footnote-text.png",
			"[^note]: Some footnote explanation",
		].join("\n");

		const refs = parseMarkdownReferences(md);
		assert.equal(refs.length, 3);
		assert.equal(refs[0].kind, "reference-def");
		assert.equal(refs[0].rawTarget, "./charts/result.png");
		assert.equal(refs[1].kind, "reference-def");
		assert.equal(refs[1].rawTarget, "./files/user guide.pdf");
		assert.equal(refs[1].angleBracketed, true);
		assert.equal(refs[2].kind, "reference-def");
		assert.equal(refs[2].rawTarget, "./quoted/diagram.png");
	});

	it("parses wikilinks, embeds, aliases, subpaths, table-escaped pipes, and whitespace spans accurately", () => {
		const md = [
			"![[image.png|400]]",
			"[[papers/study.pdf#page=2|Study]]",
			"| Cell | ![[table-img.png\\|250]] |",
			"[[  spaced-target.pdf  | Custom Alias ]]",
			"![[  padded.png  ]]",
			"Unclosed [[ before ![[after-unclosed.png]]",
			"Unencoded spaces: ![pic](./my folder/image 1.png)",
		].join("\n");

		const refs = parseMarkdownReferences(md);
		assert.equal(refs.length, 7);

		assert.equal(refs[0].kind, "wikilink-embed");
		assert.equal(refs[0].rawTarget, "image.png");
		assert.equal(refs[0].label, "400");

		assert.equal(refs[1].kind, "wikilink");
		assert.equal(refs[1].rawTarget, "papers/study.pdf#page=2");
		assert.equal(refs[1].label, "Study");

		assert.equal(refs[2].kind, "wikilink-embed");
		assert.equal(refs[2].rawTarget, "table-img.png");
		assert.equal(refs[2].label, "250");
		assert.equal(refs[2].escapedPipe, true);

		// Replacing targetStart..targetEnd must replace the full target slice cleanly without trailing chars.
		assert.equal(refs[3].rawTarget, "spaced-target.pdf");
		const replaced3 =
			md.slice(refs[3].start, refs[3].targetStart) +
			"Attachments/spaced-target.pdf" +
			md.slice(refs[3].targetEnd, refs[3].end);
		assert.equal(replaced3, "[[Attachments/spaced-target.pdf| Custom Alias ]]");

		assert.equal(refs[4].rawTarget, "padded.png");
		const replaced4 =
			md.slice(refs[4].start, refs[4].targetStart) +
			"Attachments/padded.png" +
			md.slice(refs[4].targetEnd, refs[4].end);
		assert.equal(replaced4, "![[Attachments/padded.png]]");

		assert.equal(refs[5].kind, "wikilink-embed");
		assert.equal(refs[5].rawTarget, "after-unclosed.png");

		assert.equal(refs[6].kind, "markdown-embed");
		assert.equal(refs[6].rawTarget, "./my folder/image 1.png");
	});

	it("parses all supported HTML media and link tags, attribute styles, multiline tags, and containers", () => {
		const md = [
			'<img src="./note.assets/pic.png" alt="Diagram" width="480" height="320px" />',
			'<img src=\'chart.png\' style="max-width: 900px; width: 320px; height: 180px;">',
			"<img\n  alt='Multi'\n  src=./unquoted.webp\n  width=200\n>",
			'<VIDEO src="./demo.mp4" controls></VIDEO>',
			'<audio src="./clip.mp3"></audio>',
			'<video controls><source src="./stream.webm" type="video/webm"></video>',
			'<embed src="./sheet.pdf" type="application/pdf" />',
			'<object data="./vec.svg" type="image/svg+xml"></object>',
			'<iframe src="./slides.pdf"></iframe>',
			'<a href="./handout.pdf">Handout</a>',
			'<table><tr><td><img src="cell.png"></td></tr></table>',
			'<div><img src="in-div.png"></div>',
			'<figure><img src="in-figure.png"><figcaption>Cap</figcaption></figure>',
			'<p align="center"><img src="in-p.png" width="300"></p>',
			'<a href="./full.pdf"><img src="./thumb-html.png"></a>',
		].join("\n");

		const refs = parseMarkdownReferences(md);
		assert.equal(refs.length, 16);

		assert.equal(refs[0].rawTarget, "./note.assets/pic.png");
		assert.equal(refs[0].htmlTag?.alt, "Diagram");
		assert.equal(refs[0].htmlTag?.width, "480");
		assert.equal(refs[0].htmlTag?.height, "320");
		assert.equal(refs[0].htmlTag?.isSelfContained, true);

		// Must read width/height from style while ignoring max-width.
		assert.equal(refs[1].rawTarget, "chart.png");
		assert.equal(refs[1].htmlTag?.width, "320");
		assert.equal(refs[1].htmlTag?.height, "180");
		assert.equal(refs[1].htmlTag?.isSelfContained, true);

		// Multiline + unquoted attribute values.
		assert.equal(refs[2].rawTarget, "./unquoted.webp");
		assert.equal(refs[2].htmlTag?.alt, "Multi");
		assert.equal(refs[2].htmlTag?.width, "200");

		// Uppercase <VIDEO>...</VIDEO>
		assert.equal(refs[3].rawTarget, "./demo.mp4");
		assert.equal(refs[3].htmlTag?.tagName, "video");
		assert.equal(refs[3].htmlTag?.isSelfContained, true);
		assert.ok(md.slice(refs[3].start, refs[3].end).endsWith("</VIDEO>"));

		// <audio>
		assert.equal(refs[4].rawTarget, "./clip.mp3");
		assert.equal(refs[4].htmlTag?.tagName, "audio");
		assert.equal(refs[4].htmlTag?.isSelfContained, true);

		// <source> inside <video> is never self-contained.
		assert.equal(refs[5].rawTarget, "./stream.webm");
		assert.equal(refs[5].htmlTag?.tagName, "source");
		assert.equal(refs[5].htmlTag?.isSelfContained, false);

		// <embed>, <object>, <iframe>
		assert.equal(refs[6].rawTarget, "./sheet.pdf");
		assert.equal(refs[6].htmlTag?.tagName, "embed");
		assert.equal(refs[7].rawTarget, "./vec.svg");
		assert.equal(refs[7].htmlTag?.tagName, "object");
		assert.equal(refs[7].htmlTag?.attrName, "data");

		assert.equal(refs[8].rawTarget, "./slides.pdf");
		assert.equal(refs[8].htmlTag?.tagName, "iframe");
		if (refs[8].htmlTag?.isSelfContained) {
			// If self-contained, full span must include </iframe> so no closing tag is orphaned.
			assert.ok(md.slice(refs[8].start, refs[8].end).endsWith("</iframe>"));
		}

		// Self-contained <a>
		assert.equal(refs[9].rawTarget, "./handout.pdf");
		assert.equal(refs[9].htmlTag?.tagName, "a");
		assert.equal(refs[9].htmlTag?.innerText, "Handout");
		assert.equal(refs[9].htmlTag?.isSelfContained, true);

		// Inside <table>, <div>, <figure>, <p>, and <a><img></a> -> NOT self-contained
		assert.equal(refs[10].rawTarget, "cell.png");
		assert.equal(refs[10].htmlTag?.isSelfContained, false);
		assert.equal(refs[11].rawTarget, "in-div.png");
		assert.equal(refs[11].htmlTag?.isSelfContained, false);
		assert.equal(refs[12].rawTarget, "in-figure.png");
		assert.equal(refs[12].htmlTag?.isSelfContained, false);
		assert.equal(refs[13].rawTarget, "in-p.png");
		assert.equal(refs[13].htmlTag?.isSelfContained, false);
		assert.equal(refs[14].rawTarget, "./full.pdf");
		assert.equal(refs[14].htmlTag?.isSelfContained, false);
		assert.equal(refs[15].rawTarget, "./thumb-html.png");
		assert.equal(refs[15].htmlTag?.isSelfContained, false);
	});

	it("parses YAML frontmatter paths, lists, comments, and wikilinks while ignoring non-file metadata", () => {
		const md = [
			"---",
			"# cover: ./commented-out.png",
			"title: Anatomy Paper v1.2",
			"version: 1.0.0",
			"rating: 4.5",
			"date: 2026-12-23",
			"email: author@example.com",
			"site: example.com",
			"url: https://example.com/file.pdf",
			"description: |",
			"  ./ignored-in-block-scalar.png",
			"tag: #notes",
			"cover: ./images/cover.png # inline comment",
			'"封面图片": \'./it\'\'s-hero.png\'',
			'banner: "![[hero.jpg]]"',
			"thumb: './thumbs/small.webp'",
			'gallery: ["./flow-1.png", "[[flow-2.pdf]]"]',
			"attachments:",
			"  - ./slides.pdf # deck",
			'  - "[[appendix.pdf#page=2|Appendix]]"',
			"...",
			"",
			"Body text.",
		].join("\n");

		const refs = parseMarkdownReferences(md);
		assert.equal(refs.length, 8);
		assert.equal(refs[0].kind, "frontmatter-path");
		assert.equal(refs[0].rawTarget, "./images/cover.png");
		assert.equal(refs[1].kind, "frontmatter-path");
		assert.equal(refs[1].rawTarget, "./it's-hero.png");
		assert.equal(refs[2].kind, "frontmatter-wikilink");
		assert.equal(refs[2].rawTarget, "hero.jpg");
		assert.equal(refs[2].isEmbed, true);
		assert.equal(refs[3].kind, "frontmatter-path");
		assert.equal(refs[3].rawTarget, "./thumbs/small.webp");
		assert.equal(refs[3].frontmatterQuote, "'");
		assert.equal(refs[4].kind, "frontmatter-path");
		assert.equal(refs[4].rawTarget, "./flow-1.png");
		assert.equal(refs[5].kind, "frontmatter-wikilink");
		assert.equal(refs[5].rawTarget, "flow-2.pdf");
		assert.equal(refs[6].kind, "frontmatter-path");
		assert.equal(refs[6].rawTarget, "./slides.pdf");
		assert.equal(refs[7].kind, "frontmatter-wikilink");
		assert.equal(refs[7].rawTarget, "appendix.pdf#page=2");
		assert.equal(refs[7].label, "Appendix");
	});

	it("skips fenced code blocks, inline code, HTML comments, and math, while preserving links around currency", () => {
		const md = [
			"````markdown",
			"```",
			"![ignored-nested-fence](nested.png)",
			"```",
			"````",
			"",
			"   ~~~html",
			'   <img src="ignored-tilde.png">',
			"   ~~~",
			"",
			"> ```",
			"> ![ignored-quoted](quoted-code.png)",
			"> ```",
			"",
			"Inline `![ignored](inline.png)` and ``![[double.png]]`` and ```![ignored](triple.png)```.",
			"Unclosed `backtick does not hide ![visible](./after-unclosed-tick.png)",
			"<!--",
			"  ![ignored-multiline-comment](comment.png)",
			"  <img src='comment2.png'>",
			"-->",
			"$$",
			"![ignored-display-block](math-block.png)",
			"$$",
			"Inline display $$![ignored-inline-display](math-inline-block.png)$$ and inline $![ignored](inline-math.png)$.",
			"Budget is $100 to $200.",
			"![receipt](./receipt.png)",
			"Later formula $E = mc^2$ and same-line $50 with ![real](./ok.png) plus $x + y$.",
		].join("\n");

		const refs = parseMarkdownReferences(md);
		const targets = refs.map((r) => r.rawTarget);
		assert.deepEqual(targets, ["./after-unclosed-tick.png", "./receipt.png", "./ok.png"]);
	});
});
