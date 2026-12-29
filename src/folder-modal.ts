import {
	App,
	Modal,
	SearchMatches,
	SearchResult,
	prepareFuzzySearch,
	prepareSimpleSearch,
	renderMatches,
	setIcon,
} from "obsidian";
import { Messages } from "./i18n";
import { normalizeVaultPath } from "./import-core";
import { FolderBrowseMode } from "./types";

const FOLDER_COLLATOR = new Intl.Collator(undefined, {
	numeric: true,
	sensitivity: "base",
});

const MAX_SEARCH_RESULTS = 100;
const SIMPLE_SEARCH_THRESHOLD = 2000;

export interface FolderChoice {
	/** Normalized vault folder path ("" for vault root). */
	path: string;
	badge?: "default" | "recent" | "create";
}

export interface FolderTreeNode {
	/** Normalized vault folder path (e.g. "Projects/2026/Paper"). */
	path: string;
	/** Folder display name (last path segment). */
	name: string;
	/** Normalized parent folder path ("" for top-level folders). */
	parentPath: string;
	/** Nesting depth starting at 0 for top-level folders. */
	depth: number;
	/** Naturally sorted direct child folders. */
	children: FolderTreeNode[];
}

export interface FolderTree {
	roots: FolderTreeNode[];
	byPath: Map<string, FolderTreeNode>;
}

export interface VisibleFolderRow {
	id: string;
	path: string;
	label: string;
	depth: number;
	section: "quick" | "tree" | "flat" | "search";
	hasChildren: boolean;
	isExpanded: boolean;
	parentPath: string | null;
	badge?: "default" | "recent" | "create";
	matches?: SearchMatches;
}

export type FolderMatcher = (text: string) => SearchResult | null;

export class TargetFolderModal extends Modal {
	private readonly messages: Messages;
	private readonly browseMode: FolderBrowseMode;
	private readonly tree: FolderTree;
	private readonly quickChoices: FolderChoice[];
	private readonly searchableChoices: FolderChoice[];
	private readonly existingPaths: Set<string>;
	private readonly badgeByPath: Map<string, "default" | "recent">;
	private readonly expandedPaths = new Set<string>();

	private visibleRows: VisibleFolderRow[] = [];
	private rowEls: HTMLElement[] = [];
	private activeIndex = 0;
	private query = "";
	private settled = false;
	private resolveSelection: ((folder: string | null) => void) | null = null;

	private inputEl: HTMLInputElement | null = null;
	private clearBtnEl: HTMLButtonElement | null = null;
	private listEl: HTMLElement | null = null;

	constructor(
		app: App,
		defaultFolder: string,
		recentFolders: string[],
		messages: Messages,
		browseMode: FolderBrowseMode = "tree",
	) {
		super(app);
		this.messages = messages;
		this.browseMode = browseMode;

		const allVaultFolders = app.vault
			.getAllFolders(true)
			.map((folder) => normalizeVaultPath(folder.path));

		this.existingPaths = new Set(allVaultFolders);
		this.tree = buildFolderTree(allVaultFolders);
		this.quickChoices = buildQuickFolderChoices(allVaultFolders, defaultFolder, recentFolders);
		this.searchableChoices = buildOrderedFolderChoices(
			allVaultFolders,
			defaultFolder,
			recentFolders,
		);
		this.badgeByPath = new Map();
		for (const item of this.quickChoices) {
			if (item.badge === "default" || item.badge === "recent") {
				this.badgeByPath.set(item.path, item.badge);
			}
		}
	}

	pick(): Promise<string | null> {
		return new Promise((resolve) => {
			this.resolveSelection = resolve;
			this.open();
		});
	}

	override onOpen(): void {
		this.setTitle(this.messages.folderModalTitle);
		this.modalEl.addClass("sef-folder-modal");
		this.contentEl.empty();
		this.contentEl.addClass("sef-folder-modal-content");

		const searchWrap = this.contentEl.createDiv({ cls: "sef-search-wrap" });
		const searchIcon = searchWrap.createSpan({ cls: "sef-search-icon" });
		searchIcon.setAttribute("aria-hidden", "true");
		setIcon(searchIcon, "search");

		const inputEl = searchWrap.createEl("input", {
			type: "text",
			cls: "sef-search-input",
			attr: {
				placeholder: this.messages.folderModalPlaceholder,
				spellcheck: "false",
				autocomplete: "off",
			},
		});
		this.inputEl = inputEl;

		const clearBtn = searchWrap.createEl("button", {
			type: "button",
			cls: "sef-search-clear sef-is-hidden",
			attr: {
				"aria-label": this.messages.folderClearSearchAriaLabel,
				tabindex: "-1",
			},
		});
		setIcon(clearBtn, "x");
		this.clearBtnEl = clearBtn;

		clearBtn.addEventListener("click", () => {
			this.query = "";
			inputEl.value = "";
			this.updateClearButton();
			this.renderList(true);
			inputEl.focus();
		});

		inputEl.addEventListener("input", () => {
			this.query = inputEl.value;
			this.updateClearButton();
			this.renderList(true);
		});

		inputEl.addEventListener("keydown", (evt) => {
			this.handleKeyDown(evt);
		});

		const listEl = this.contentEl.createDiv({
			cls: "sef-folder-list",
			attr: { role: this.browseMode === "tree" ? "tree" : "listbox" },
		});
		this.listEl = listEl;

		const footerEl = this.contentEl.createDiv({ cls: "sef-modal-instructions" });
		this.addInstruction(footerEl, "↑↓", this.messages.folderInstructionNavigate);
		if (this.browseMode === "tree") {
			this.addInstruction(footerEl, "←→", this.messages.folderInstructionToggle);
		}
		this.addInstruction(footerEl, "↵", this.messages.folderInstructionSave);
		this.addInstruction(footerEl, "esc", this.messages.folderInstructionCancel);

		this.renderList(true);
		window.requestAnimationFrame(() => {
			inputEl.focus();
		});
	}

	override onClose(): void {
		this.contentEl.empty();
		this.inputEl = null;
		this.clearBtnEl = null;
		this.listEl = null;
		this.rowEls = [];
		this.visibleRows = [];
		this.settle(null);
	}

	private addInstruction(container: HTMLElement, command: string, purpose: string): void {
		const item = container.createDiv({ cls: "sef-instruction" });
		item.createSpan({ cls: "sef-instruction-key", text: command });
		item.createSpan({ text: purpose });
	}

	private updateClearButton(): void {
		this.clearBtnEl?.toggleClass("sef-is-hidden", this.query.length === 0);
	}

	private isSearchMode(): boolean {
		return this.query.trim().length > 0;
	}

	private renderList(resetSelection: boolean, preserveRowId?: string): void {
		const listEl = this.listEl;
		if (!listEl) return;

		const scrollTop = listEl.scrollTop;
		const previousRowId = preserveRowId ?? this.visibleRows[this.activeIndex]?.id;
		const searching = this.isSearchMode();

		if (searching) {
			const cleanQuery = normalizeSearchQuery(this.query);
			const matcher =
				cleanQuery.length > 0
					? this.searchableChoices.length > SIMPLE_SEARCH_THRESHOLD
						? prepareSimpleSearch(cleanQuery)
						: prepareFuzzySearch(cleanQuery)
					: null;
			this.visibleRows = buildSearchRows(
				this.searchableChoices,
				this.existingPaths,
				this.badgeByPath,
				this.query,
				this.messages.folderRootLabel,
				matcher,
				MAX_SEARCH_RESULTS,
			);
			listEl.setAttribute("role", "listbox");
		} else {
			this.visibleRows = flattenBrowseRows(
				this.tree,
				this.quickChoices,
				this.expandedPaths,
				this.messages.folderRootLabel,
				this.browseMode,
			);
			listEl.setAttribute("role", this.browseMode === "tree" ? "tree" : "listbox");
		}

		if (this.visibleRows.length === 0) {
			this.activeIndex = -1;
		} else if (resetSelection) {
			this.activeIndex = 0;
		} else if (previousRowId) {
			const foundIdx = this.visibleRows.findIndex((row) => row.id === previousRowId);
			this.activeIndex =
				foundIdx >= 0
					? foundIdx
					: Math.min(Math.max(this.activeIndex, 0), this.visibleRows.length - 1);
		} else {
			this.activeIndex = Math.min(Math.max(this.activeIndex, 0), this.visibleRows.length - 1);
		}

		listEl.empty();
		this.rowEls = [];

		if (this.visibleRows.length === 0) {
			listEl.createDiv({
				cls: "sef-folder-empty",
				text: this.messages.folderEmptyState,
			});
			return;
		}

		let renderedQuickHeading = false;
		let renderedAllHeading = false;
		const hasQuick = !searching && this.visibleRows.some((row) => row.section === "quick");
		const hasAll =
			!searching &&
			this.visibleRows.some((row) => row.section === "tree" || row.section === "flat");

		for (let idx = 0; idx < this.visibleRows.length; idx++) {
			const row = this.visibleRows[idx];

			if (hasQuick && hasAll && row.section === "quick" && !renderedQuickHeading) {
				renderedQuickHeading = true;
				listEl.createDiv({
					cls: "sef-section-heading",
					text: this.messages.folderSectionQuick,
				});
			} else if (
				hasQuick &&
				hasAll &&
				(row.section === "tree" || row.section === "flat") &&
				!renderedAllHeading
			) {
				renderedAllHeading = true;
				listEl.createDiv({
					cls: "sef-section-heading",
					text: this.messages.folderSectionAll,
				});
			}

			const rowEl = this.createRowElement(listEl, row, idx);
			this.rowEls.push(rowEl);
		}

		if (!resetSelection) {
			listEl.scrollTop = scrollTop;
		} else {
			listEl.scrollTop = 0;
		}
		this.syncActiveRowClass(false);
	}

	private createRowElement(parentEl: HTMLElement, row: VisibleFolderRow, index: number): HTMLElement {
		const rowEl = parentEl.createDiv({ cls: "sef-folder-row" });
		if (row.section === "tree") {
			rowEl.addClass("sef-folder-row-tree");
			rowEl.setCssProps({ "--sef-depth": String(row.depth) });
			rowEl.setAttribute("role", "treeitem");
			if (row.hasChildren) {
				rowEl.setAttribute("aria-expanded", row.isExpanded ? "true" : "false");
			}
		} else {
			rowEl.setAttribute("role", "option");
		}
		rowEl.setAttribute("title", row.path === "" ? this.messages.folderRootLabel : row.path);

		if (row.section === "tree") {
			if (row.hasChildren) {
				const toggleBtn = rowEl.createEl("button", {
					type: "button",
					cls: "sef-tree-toggle",
					attr: {
						"aria-label": this.messages.folderToggleAriaLabel,
						tabindex: "-1",
					},
				});
				if (row.isExpanded) {
					toggleBtn.addClass("sef-is-expanded");
				}
				setIcon(toggleBtn, "chevron-right");
				toggleBtn.addEventListener("click", (evt) => {
					evt.preventDefault();
					evt.stopPropagation();
					this.toggleExpand(row.path, row.id);
					this.inputEl?.focus();
				});
			} else {
				const spacer = rowEl.createSpan({ cls: "sef-tree-spacer" });
				spacer.setAttribute("aria-hidden", "true");
			}
		}

		const iconEl = rowEl.createSpan({ cls: "sef-folder-icon" });
		iconEl.setAttribute("aria-hidden", "true");
		const iconName =
			row.badge === "create"
				? "folder-plus"
				: row.section === "tree" && row.isExpanded
					? "folder-open"
					: "folder";
		setIcon(iconEl, iconName);

		const labelEl = rowEl.createSpan({ cls: "sef-folder-path" });
		if (row.matches && row.matches.length > 0) {
			renderMatches(labelEl, row.label, row.matches);
		} else {
			labelEl.setText(row.label);
		}

		if (row.badge === "default") {
			rowEl.createSpan({ cls: "sef-folder-badge", text: this.messages.folderBadgeDefault });
		} else if (row.badge === "recent") {
			rowEl.createSpan({ cls: "sef-folder-badge", text: this.messages.folderBadgeRecent });
		} else if (row.badge === "create") {
			rowEl.createSpan({ cls: "sef-folder-badge", text: this.messages.folderBadgeCreate });
		}

		rowEl.addEventListener("click", () => {
			this.choosePath(row.path);
		});

		rowEl.addEventListener("mouseenter", () => {
			if (this.activeIndex !== index) {
				this.activeIndex = index;
				this.syncActiveRowClass(false);
			}
		});

		return rowEl;
	}

	private handleKeyDown(evt: KeyboardEvent): void {
		if (evt.isComposing) return;

		if (evt.key === "ArrowDown") {
			if (this.visibleRows.length === 0) return;
			evt.preventDefault();
			this.activeIndex = (this.activeIndex + 1) % this.visibleRows.length;
			this.syncActiveRowClass(true);
			return;
		}

		if (evt.key === "ArrowUp") {
			if (this.visibleRows.length === 0) return;
			evt.preventDefault();
			this.activeIndex =
				(this.activeIndex - 1 + this.visibleRows.length) % this.visibleRows.length;
			this.syncActiveRowClass(true);
			return;
		}

		if (evt.key === "Enter") {
			const current = this.visibleRows[this.activeIndex];
			if (!current) return;
			evt.preventDefault();
			this.choosePath(current.path);
			return;
		}

		if (this.isSearchMode()) {
			return;
		}

		if (evt.key === "ArrowRight") {
			const current = this.visibleRows[this.activeIndex];
			if (!current || current.section !== "tree" || !current.hasChildren) return;
			evt.preventDefault();
			if (!current.isExpanded) {
				this.expandedPaths.add(current.path);
				this.renderList(false, current.id);
			} else if (this.activeIndex + 1 < this.visibleRows.length) {
				this.activeIndex += 1;
				this.syncActiveRowClass(true);
			}
			return;
		}

		if (evt.key === "ArrowLeft") {
			const current = this.visibleRows[this.activeIndex];
			if (!current || current.section !== "tree") return;
			evt.preventDefault();
			if (current.hasChildren && current.isExpanded) {
				this.expandedPaths.delete(current.path);
				this.renderList(false, current.id);
			} else if (current.parentPath !== null) {
				const parentId = makeTreeRowId(current.parentPath);
				const parentIdx = this.visibleRows.findIndex((row) => row.id === parentId);
				if (parentIdx >= 0) {
					this.activeIndex = parentIdx;
					this.syncActiveRowClass(true);
				}
			}
		}
	}

	private toggleExpand(folderPath: string, anchorRowId: string): void {
		if (this.expandedPaths.has(folderPath)) {
			this.expandedPaths.delete(folderPath);
		} else {
			this.expandedPaths.add(folderPath);
		}
		this.renderList(false, anchorRowId);
	}

	private syncActiveRowClass(scrollIntoView: boolean): void {
		for (let i = 0; i < this.rowEls.length; i++) {
			const isSelected = i === this.activeIndex;
			this.rowEls[i].toggleClass("sef-is-selected", isSelected);
			this.rowEls[i].setAttribute("aria-selected", isSelected ? "true" : "false");
		}
		if (scrollIntoView && this.activeIndex >= 0 && this.rowEls[this.activeIndex]) {
			this.rowEls[this.activeIndex].scrollIntoView({ block: "nearest" });
		}
	}

	private choosePath(folderPath: string): void {
		this.settle(folderPath);
		this.close();
	}

	private settle(folder: string | null): void {
		if (this.settled) return;
		this.settled = true;
		const resolve = this.resolveSelection;
		this.resolveSelection = null;
		resolve?.(folder);
	}
}

function makeQuickRowId(folderPath: string): string {
	return `quick:${folderPath}`;
}

function makeTreeRowId(folderPath: string): string {
	return `tree:${folderPath}`;
}

function makeFlatRowId(folderPath: string): string {
	return `flat:${folderPath}`;
}

function makeSearchRowId(folderPath: string, isCreate: boolean): string {
	return `${isCreate ? "create" : "search"}:${folderPath}`;
}

function normalizeSearchQuery(rawQuery: string): string {
	const slashQuery = rawQuery.trim().replace(/\\/g, "/").replace(/\/+/g, "/");
	if (slashQuery === "/") return "";
	return slashQuery.replace(/^\/+|\/+$/g, "");
}

/**
 * Builds a naturally sorted hierarchical folder tree from normalized vault folder paths.
 */
export function buildFolderTree(allVaultFolders: string[]): FolderTree {
	const byPath = new Map<string, FolderTreeNode>();
	const roots: FolderTreeNode[] = [];

	const ensureNode = (rawPath: string): FolderTreeNode | null => {
		const norm = normalizeVaultPath(rawPath);
		if (!norm) return null;

		const existing = byPath.get(norm);
		if (existing) return existing;

		const lastSlash = norm.lastIndexOf("/");
		const parentPath = lastSlash < 0 ? "" : norm.slice(0, lastSlash);
		const name = lastSlash < 0 ? norm : norm.slice(lastSlash + 1);

		const parentNode = parentPath ? ensureNode(parentPath) : null;
		const node: FolderTreeNode = {
			path: norm,
			name,
			parentPath,
			depth: parentNode ? parentNode.depth + 1 : 0,
			children: [],
		};

		byPath.set(norm, node);
		if (parentNode) {
			parentNode.children.push(node);
		} else {
			roots.push(node);
		}
		return node;
	};

	for (const folder of allVaultFolders) {
		ensureNode(folder);
	}

	const sortNodes = (nodes: FolderTreeNode[]) => {
		nodes.sort((a, b) => FOLDER_COLLATOR.compare(a.name, b.name));
		for (const node of nodes) {
			if (node.children.length > 0) {
				sortNodes(node.children);
			}
		}
	};
	sortNodes(roots);

	return { roots, byPath };
}

/**
 * Builds the quick-access choices displayed at the top of the folder picker:
 * default folder, valid recent folders, and vault root.
 */
export function buildQuickFolderChoices(
	allVaultFolders: string[],
	defaultFolder: string,
	recentFolders: string[],
): FolderChoice[] {
	const choices: FolderChoice[] = [];
	const seen = new Set<string>();
	const existing = new Set(allVaultFolders.map((folder) => normalizeVaultPath(folder)));

	const push = (folderPath: string, badge?: FolderChoice["badge"]) => {
		const norm = normalizeVaultPath(folderPath);
		if (seen.has(norm)) return;
		seen.add(norm);
		choices.push({ path: norm, badge });
	};

	const normDefault = normalizeVaultPath(defaultFolder);
	if (normDefault === "" || !isInvalidFolderPath(normDefault)) {
		push(normDefault, "default");
	}

	for (const recent of recentFolders) {
		const norm = normalizeVaultPath(recent);
		if (norm === "" || existing.has(norm)) {
			push(norm, "recent");
		}
	}

	push("");
	return choices;
}

/**
 * Produces the currently visible browse rows: quick-access choices followed by
 * either lazily flattened tree nodes or a flat list of full folder paths.
 */
export function flattenBrowseRows(
	tree: FolderTree,
	quickChoices: FolderChoice[],
	expandedPaths: ReadonlySet<string>,
	rootLabel: string,
	browseMode: FolderBrowseMode = "tree",
): VisibleFolderRow[] {
	const rows: VisibleFolderRow[] = [];

	for (const item of quickChoices) {
		rows.push({
			id: makeQuickRowId(item.path),
			path: item.path,
			label: item.path === "" ? rootLabel : item.path,
			depth: 0,
			section: "quick",
			hasChildren: false,
			isExpanded: false,
			parentPath: null,
			badge: item.badge,
		});
	}

	if (browseMode === "flat") {
		const visitFlat = (nodes: FolderTreeNode[]) => {
			for (const node of nodes) {
				rows.push({
					id: makeFlatRowId(node.path),
					path: node.path,
					label: node.path,
					depth: 0,
					section: "flat",
					hasChildren: false,
					isExpanded: false,
					parentPath: null,
				});
				if (node.children.length > 0) {
					visitFlat(node.children);
				}
			}
		};

		visitFlat(tree.roots);
		return rows;
	}

	const visitTree = (nodes: FolderTreeNode[]) => {
		for (const node of nodes) {
			const hasChildren = node.children.length > 0;
			const isExpanded = hasChildren && expandedPaths.has(node.path);
			rows.push({
				id: makeTreeRowId(node.path),
				path: node.path,
				label: node.name,
				depth: node.depth,
				section: "tree",
				hasChildren,
				isExpanded,
				parentPath: node.parentPath || null,
			});
			if (isExpanded) {
				visitTree(node.children);
			}
		}
	};

	visitTree(tree.roots);
	return rows;
}

/**
 * Computes ranked search rows when the user types a query, appending a
 * "Create folder" row if the query represents a valid non-existing path.
 */
export function buildSearchRows(
	searchableChoices: FolderChoice[],
	existingPaths: ReadonlySet<string>,
	badgeByPath: ReadonlyMap<string, "default" | "recent">,
	rawQuery: string,
	rootLabel: string,
	matcher: FolderMatcher | null,
	maxResults: number,
): VisibleFolderRow[] {
	const trimmed = rawQuery.trim();
	if (!trimmed) return [];

	const slashQuery = trimmed.replace(/\\/g, "/").replace(/\/+/g, "/");
	if (slashQuery === "/") {
		const rootRow: VisibleFolderRow = {
			id: makeSearchRowId("", false),
			path: "",
			label: rootLabel,
			depth: 0,
			section: "search",
			hasChildren: false,
			isExpanded: false,
			parentPath: null,
			badge: badgeByPath.get(""),
			matches: [[0, 1]],
		};
		return [rootRow];
	}

	const scored: Array<{ choice: FolderChoice; result: SearchResult; priority: number }> = [];
	if (matcher) {
		for (const choice of searchableChoices) {
			const target = choice.path === "" ? "/" : choice.path;
			const result = matcher(target);
			if (!result) continue;
			const badge = badgeByPath.get(choice.path);
			const priority = badge === "default" ? 2 : badge === "recent" ? 1 : 0;
			scored.push({ choice, result, priority });
		}

		scored.sort((a, b) => {
			if (b.result.score !== a.result.score) {
				return b.result.score - a.result.score;
			}
			if (b.priority !== a.priority) {
				return b.priority - a.priority;
			}
			return FOLDER_COLLATOR.compare(a.choice.path, b.choice.path);
		});
	}

	const normalized = normalizeVaultPath(trimmed);
	const canCreate =
		normalized.length > 0 &&
		!existingPaths.has(normalized) &&
		!isInvalidFolderPath(normalized) &&
		!scored.some((entry) => entry.choice.path === normalized);

	const limit = canCreate ? Math.max(0, maxResults - 1) : maxResults;
	const rows: VisibleFolderRow[] = scored.slice(0, limit).map(({ choice, result }) => ({
		id: makeSearchRowId(choice.path, false),
		path: choice.path,
		label: choice.path === "" ? rootLabel : choice.path,
		depth: 0,
		section: "search",
		hasChildren: false,
		isExpanded: false,
		parentPath: null,
		badge: badgeByPath.get(choice.path),
		matches: choice.path === "" ? undefined : result.matches,
	}));

	if (canCreate) {
		rows.push({
			id: makeSearchRowId(normalized, true),
			path: normalized,
			label: normalized,
			depth: 0,
			section: "search",
			hasChildren: false,
			isExpanded: false,
			parentPath: null,
			badge: "create",
		});
	}

	return rows;
}

export function buildOrderedFolderChoices(
	allVaultFolders: string[],
	defaultFolder: string,
	recentFolders: string[],
): FolderChoice[] {
	const choices = buildQuickFolderChoices(allVaultFolders, defaultFolder, recentFolders);
	const seen = new Set(choices.map((item) => item.path));

	const remaining = allVaultFolders
		.map((folder) => normalizeVaultPath(folder))
		.filter((folder) => !seen.has(folder))
		.sort((a, b) => FOLDER_COLLATOR.compare(a, b));

	for (const folder of remaining) {
		if (!seen.has(folder)) {
			seen.add(folder);
			choices.push({ path: folder, badge: undefined });
		}
	}

	return choices;
}

export function isInvalidFolderPath(normalized: string): boolean {
	if (/[\\:*?"<>|]/.test(normalized)) return true;
	for (let i = 0; i < normalized.length; i++) {
		const code = normalized.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) return true;
	}
	const segments = normalized.split("/");
	return segments.some(
		(seg) =>
			seg === "." ||
			seg === ".." ||
			seg.trim() === "" ||
			seg !== seg.trim() ||
			seg.endsWith("."),
	);
}
