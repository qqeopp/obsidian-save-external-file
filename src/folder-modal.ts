import { App, FuzzyMatch, FuzzySuggestModal, renderMatches } from "obsidian";
import { Messages } from "./i18n";
import { normalizeVaultPath } from "./import-core";

const FOLDER_COLLATOR = new Intl.Collator(undefined, {
	numeric: true,
	sensitivity: "base",
});

export interface FolderChoice {
	/** Normalized vault folder path ("" for vault root). */
	path: string;
	badge?: "default" | "recent" | "create";
}

export class TargetFolderModal extends FuzzySuggestModal<FolderChoice> {
	private readonly items: FolderChoice[];
	private readonly listedPaths: Set<string>;
	private readonly rootChoice: FolderChoice;
	private readonly messages: Messages;
	private settled = false;
	private closeTimer: number | null = null;
	private resolveSelection: ((folder: string | null) => void) | null = null;

	constructor(
		app: App,
		defaultFolder: string,
		recentFolders: string[],
		messages: Messages,
	) {
		super(app);
		this.messages = messages;
		this.setPlaceholder(messages.folderModalPlaceholder);
		this.setInstructions([
			{ command: "↑↓", purpose: messages.folderInstructionNavigate },
			{ command: "↵", purpose: messages.folderInstructionSave },
			{ command: "esc", purpose: messages.folderInstructionCancel },
		]);

		const allVaultFolders = app.vault
			.getAllFolders(true)
			.map((folder) => normalizeVaultPath(folder.path));

		this.items = buildOrderedFolderChoices(allVaultFolders, defaultFolder, recentFolders);
		this.listedPaths = new Set(this.items.map((item) => item.path));
		this.rootChoice = this.items.find((item) => item.path === "") ?? { path: "" };
	}

	pick(): Promise<string | null> {
		return new Promise((resolve) => {
			this.resolveSelection = resolve;
			this.open();
		});
	}

	getItems(): FolderChoice[] {
		return this.items;
	}

	getItemText(item: FolderChoice): string {
		return item.path === "" ? "/" : item.path;
	}

	override getSuggestions(query: string): FuzzyMatch<FolderChoice>[] {
		const trimmed = query.trim();
		const maxResults = this.limit > 0 ? this.limit : this.items.length;

		if (!trimmed) {
			return this.items.slice(0, maxResults).map((item) => ({
				item,
				match: { score: 0, matches: [] },
			}));
		}

		const slashQuery = trimmed.replace(/\\/g, "/").replace(/\/+/g, "/");
		if (slashQuery === "/") {
			const rest = super
				.getSuggestions("/")
				.filter((entry) => entry.item.path !== "")
				.slice(0, Math.max(0, maxResults - 1));
			return [
				{ item: this.rootChoice, match: { score: 0, matches: [[0, 1]] } },
				...rest,
			];
		}

		const searchQuery = slashQuery.replace(/^\/+|\/+$/g, "");
		const matches = searchQuery ? super.getSuggestions(searchQuery) : [];
		const normalized = normalizeVaultPath(trimmed);
		const canCreate =
			normalized.length > 0 &&
			!this.listedPaths.has(normalized) &&
			!isInvalidFolderPath(normalized);

		if (canCreate) {
			const limited = matches.slice(0, Math.max(0, maxResults - 1));
			limited.push({
				item: { path: normalized, badge: "create" },
				match: { score: -1, matches: [] },
			});
			return limited;
		}

		return matches.length > maxResults ? matches.slice(0, maxResults) : matches;
	}

	override renderSuggestion(match: FuzzyMatch<FolderChoice>, el: HTMLElement): void {
		const item = match.item;
		const row = el.createDiv({ cls: "sef-folder-suggestion" });
		const label = item.path === "" ? this.messages.folderRootLabel : item.path;
		const pathEl = row.createSpan({ cls: "sef-folder-path" });
		renderMatches(pathEl, label, match.match.matches);

		if (item.badge === "default") {
			row.createSpan({ cls: "sef-folder-badge", text: this.messages.folderBadgeDefault });
		} else if (item.badge === "recent") {
			row.createSpan({ cls: "sef-folder-badge", text: this.messages.folderBadgeRecent });
		} else if (item.badge === "create") {
			row.createSpan({ cls: "sef-folder-badge", text: this.messages.folderBadgeCreate });
		}
	}

	onChooseItem(item: FolderChoice): void {
		this.settle(item.path);
	}

	override onClose(): void {
		super.onClose();
		if (!this.settled && this.closeTimer === null) {
			this.closeTimer = window.setTimeout(() => {
				this.closeTimer = null;
				this.settle(null);
			}, 0);
		}
	}

	private settle(folder: string | null): void {
		if (this.closeTimer !== null) {
			window.clearTimeout(this.closeTimer);
			this.closeTimer = null;
		}
		if (this.settled) return;
		this.settled = true;
		const resolve = this.resolveSelection;
		this.resolveSelection = null;
		resolve?.(folder);
	}
}

export function buildOrderedFolderChoices(
	allVaultFolders: string[],
	defaultFolder: string,
	recentFolders: string[],
): FolderChoice[] {
	const choices: FolderChoice[] = [];
	const seen = new Set<string>();
	const existing = new Set(allVaultFolders);

	const push = (folderPath: string, badge?: FolderChoice["badge"]) => {
		const norm = normalizeVaultPath(folderPath);
		if (seen.has(norm)) return;
		seen.add(norm);
		choices.push({ path: norm, badge });
	};

	// 1. Default target folder first (even if not created yet, as long as valid).
	const normDefault = normalizeVaultPath(defaultFolder);
	if (normDefault === "" || !isInvalidFolderPath(normDefault)) {
		push(normDefault, "default");
	}

	// 2. Recently used folders that still exist (or root).
	for (const recent of recentFolders) {
		const norm = normalizeVaultPath(recent);
		if (norm === "" || existing.has(norm)) {
			push(norm, "recent");
		}
	}

	// 3. Vault root if not already included.
	push("");

	// 4. Remaining vault folders in natural alphabetical order.
	const remaining = allVaultFolders
		.filter((folder) => !seen.has(folder))
		.sort((a, b) => FOLDER_COLLATOR.compare(a, b));

	for (const folder of remaining) {
		push(folder);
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
