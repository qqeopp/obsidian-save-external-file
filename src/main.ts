import { FileView, Notice, Plugin, TExternalFile, WorkspaceLeaf } from "obsidian";
import { normalizePathKey } from "./attachment-resolver";
import {
	OpenExternalTarget,
	findActiveExternalTarget,
	findAllOpenExternalTargets,
	getExternalRealPath,
	isExternalFile,
} from "./external-file";
import { TargetFolderModal } from "./folder-modal";
import { getMessages } from "./i18n";
import { normalizeVaultPath } from "./import-core";
import { saveExternalFileToVault } from "./importer";
import { SaveExternalFileSettingTab } from "./settings-tab";
import {
	DEFAULT_SETTINGS,
	ImportSummary,
	PluginSettings,
	clampMaxRecentFolders,
} from "./types";

type ImportExecutionResult =
	| { status: "saved"; summary: ImportSummary }
	| { status: "in-flight" }
	| { status: "failed" };

export default class SaveExternalFilePlugin extends Plugin {
	settings: PluginSettings = { ...DEFAULT_SETTINGS };
	private readonly viewActions = new Map<FileView, HTMLElement>();
	private readonly inFlightPaths = new Set<string>();
	private ribbonIconEl: HTMLElement | null = null;
	private settingTab: SaveExternalFileSettingTab | null = null;
	private refreshRafId: number | null = null;
	private folderModalOpen = false;
	private unloaded = false;

	async onload(): Promise<void> {
		this.unloaded = false;
		await this.loadSettings();
		const msg = getMessages();

		this.settingTab = new SaveExternalFileSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);
		this.syncRibbonIcon();

		this.addCommand({
			id: "save-current-external-file",
			name: msg.cmdSaveCurrent,
			checkCallback: (checking) => {
				const target = findActiveExternalTarget(this.app);
				if (!target) return false;
				if (!checking) {
					void this.saveTarget(target, this.settings.askForFolder);
				}
				return true;
			},
		});

		this.addCommand({
			id: "save-current-external-file-to-default",
			name: msg.cmdSaveCurrentDefault,
			checkCallback: (checking) => {
				const target = findActiveExternalTarget(this.app);
				if (!target) return false;
				if (!checking) {
					void this.saveTarget(target, false);
				}
				return true;
			},
		});

		this.addCommand({
			id: "save-all-external-files",
			name: msg.cmdSaveAll,
			checkCallback: (checking) => {
				const targets = findAllOpenExternalTargets(this.app);
				if (targets.length === 0) return false;
				if (!checking) {
					void this.saveAllTargets(targets);
				}
				return true;
			},
		});

		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file, _source, leaf) => {
				if (!isExternalFile(file)) return;
				const currentMsg = getMessages();
				const view = leaf?.view instanceof FileView ? leaf.view : null;
				menu.addItem((item) => {
					item
						.setTitle(currentMsg.menuSaveToVault)
						.setIcon("folder-input")
						.onClick(() => {
							void this.saveTarget(
								{ file, leaf: leaf ?? null, view },
								this.settings.askForFolder,
							);
						});
				});
			}),
		);

		this.registerEvent(
			this.app.workspace.on("active-leaf-change", (leaf) => {
				this.syncLeafAction(leaf);
			}),
		);

		this.registerEvent(
			this.app.workspace.on("file-open", () => {
				this.scheduleRefreshViewActions();
			}),
		);

		this.registerEvent(
			this.app.workspace.on("layout-change", () => {
				this.scheduleRefreshViewActions();
			}),
		);

		this.app.workspace.onLayoutReady(() => {
			if (!this.unloaded) {
				this.refreshAllViewActions();
			}
		});
	}

	onunload(): void {
		this.unloaded = true;
		if (this.refreshRafId !== null) {
			window.cancelAnimationFrame(this.refreshRafId);
			this.refreshRafId = null;
		}
		this.settingTab?.cleanup();
		this.settingTab = null;

		for (const actionEl of this.viewActions.values()) {
			actionEl.remove();
		}
		this.viewActions.clear();
		this.ribbonIconEl?.remove();
		this.ribbonIconEl = null;
	}

	async loadSettings(): Promise<void> {
		const loaded = (await this.loadData()) as Record<string, unknown> | null;
		const maxRecentFolders = clampMaxRecentFolders(loaded?.maxRecentFolders);
		const recentFolders =
			maxRecentFolders > 0 && Array.isArray(loaded?.recentFolders)
				? loaded.recentFolders
						.filter((item): item is string => typeof item === "string")
						.map((item) => normalizeVaultPath(item))
						.slice(0, maxRecentFolders)
				: [];

		this.settings = {
			defaultFolder:
				typeof loaded?.defaultFolder === "string"
					? normalizeVaultPath(loaded.defaultFolder)
					: DEFAULT_SETTINGS.defaultFolder,
			askForFolder:
				typeof loaded?.askForFolder === "boolean"
					? loaded.askForFolder
					: DEFAULT_SETTINGS.askForFolder,
			folderBrowseMode:
				loaded?.folderBrowseMode === "flat" || loaded?.folderBrowseMode === "tree"
					? loaded.folderBrowseMode
					: DEFAULT_SETTINGS.folderBrowseMode,
			maxRecentFolders,
			conflictPolicy:
				loaded?.conflictPolicy === "overwrite" || loaded?.conflictPolicy === "rename"
					? loaded.conflictPolicy
					: DEFAULT_SETTINGS.conflictPolicy,
			openAfterSave:
				loaded?.openAfterSave === "replace" ||
				loaded?.openAfterSave === "new-tab" ||
				loaded?.openAfterSave === "none"
					? loaded.openAfterSave
					: DEFAULT_SETTINGS.openAfterSave,
			showRibbonIcon:
				typeof loaded?.showRibbonIcon === "boolean"
					? loaded.showRibbonIcon
					: DEFAULT_SETTINGS.showRibbonIcon,
			importAttachments:
				typeof loaded?.importAttachments === "boolean"
					? loaded.importAttachments
					: DEFAULT_SETTINGS.importAttachments,
			attachmentLocationMode:
				loaded?.attachmentLocationMode === "vault" ||
				loaded?.attachmentLocationMode === "same-folder" ||
				loaded?.attachmentLocationMode === "subfolder" ||
				loaded?.attachmentLocationMode === "specified"
					? loaded.attachmentLocationMode
					: DEFAULT_SETTINGS.attachmentLocationMode,
			attachmentSubfolder:
				typeof loaded?.attachmentSubfolder === "string" &&
				normalizeVaultPath(loaded.attachmentSubfolder)
					? normalizeVaultPath(loaded.attachmentSubfolder)
					: DEFAULT_SETTINGS.attachmentSubfolder,
			attachmentFolder:
				typeof loaded?.attachmentFolder === "string"
					? normalizeVaultPath(loaded.attachmentFolder)
					: DEFAULT_SETTINGS.attachmentFolder,
			linkRewriteMode:
				loaded?.linkRewriteMode === "vault" || loaded?.linkRewriteMode === "preserve"
					? loaded.linkRewriteMode
					: DEFAULT_SETTINGS.linkRewriteMode,
			reuseIdenticalAttachments:
				typeof loaded?.reuseIdenticalAttachments === "boolean"
					? loaded.reuseIdenticalAttachments
					: DEFAULT_SETTINGS.reuseIdenticalAttachments,
			recentFolders,
		};
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	syncRibbonIcon(): void {
		if (this.unloaded) return;
		if (this.settings.showRibbonIcon) {
			if (!this.ribbonIconEl) {
				const msg = getMessages();
				this.ribbonIconEl = this.addRibbonIcon("folder-input", msg.ribbonTooltip, () => {
					const target = findActiveExternalTarget(this.app);
					if (!target) {
						new Notice(getMessages().noticeNoExternalFile);
						return;
					}
					void this.saveTarget(target, this.settings.askForFolder);
				});
			}
		} else if (this.ribbonIconEl) {
			this.ribbonIconEl.remove();
			this.ribbonIconEl = null;
		}
	}

	private scheduleRefreshViewActions(): void {
		if (this.unloaded || this.refreshRafId !== null) return;
		this.refreshRafId = window.requestAnimationFrame(() => {
			this.refreshRafId = null;
			this.refreshAllViewActions();
		});
	}

	private refreshAllViewActions(): void {
		if (this.unloaded) return;
		const liveViews = new Set<FileView>();
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (leaf.view instanceof FileView) {
				liveViews.add(leaf.view);
				this.syncLeafAction(leaf);
			}
		});

		for (const [view, actionEl] of this.viewActions.entries()) {
			if (!liveViews.has(view) || !actionEl.isConnected) {
				actionEl.remove();
				this.viewActions.delete(view);
			}
		}
	}

	private syncLeafAction(leaf: WorkspaceLeaf | null): void {
		if (this.unloaded || !leaf || !(leaf.view instanceof FileView)) return;
		const view = leaf.view;
		const file = view.file;

		if (isExternalFile(file)) {
			let actionEl = this.viewActions.get(view);
			if (!actionEl || !actionEl.isConnected) {
				actionEl?.remove();
				const msg = getMessages();
				actionEl = view.addAction("folder-input", msg.actionSaveToVault, () => {
					if (isExternalFile(view.file)) {
						void this.saveTarget(
							{ file: view.file, leaf: view.leaf, view },
							this.settings.askForFolder,
						);
					}
				});
				this.viewActions.set(view, actionEl);
			}
			this.updateViewActionBusyState(view, actionEl);
		} else {
			const existing = this.viewActions.get(view);
			if (existing) {
				existing.remove();
				this.viewActions.delete(view);
			}
		}
	}

	private updateViewActionBusyState(view: FileView, actionEl: HTMLElement): void {
		const isBusy =
			isExternalFile(view.file) &&
			this.inFlightPaths.has(normalizePathKey(getExternalRealPath(view.file)));
		actionEl.toggleClass("sef-action-busy", isBusy);
		actionEl.setAttribute("aria-busy", isBusy ? "true" : "false");
	}

	private refreshBusyStates(): void {
		for (const [view, actionEl] of this.viewActions.entries()) {
			if (actionEl.isConnected) {
				this.updateViewActionBusyState(view, actionEl);
			}
		}
	}

	private async resolveDestinationFolder(promptUser: boolean): Promise<string | null> {
		if (!promptUser) {
			return normalizeVaultPath(this.settings.defaultFolder);
		}
		if (this.folderModalOpen) {
			return null;
		}
		this.folderModalOpen = true;
		try {
			const limit = clampMaxRecentFolders(this.settings.maxRecentFolders);
			const recentFolders = limit > 0 ? this.settings.recentFolders.slice(0, limit) : [];
			const modal = new TargetFolderModal(
				this.app,
				this.settings.defaultFolder,
				recentFolders,
				getMessages(),
				this.settings.folderBrowseMode,
			);
			return await modal.pick();
		} finally {
			this.folderModalOpen = false;
		}
	}

	private async recordRecentFolder(folder: string): Promise<void> {
		const limit = clampMaxRecentFolders(this.settings.maxRecentFolders);
		if (limit === 0) {
			if (this.settings.recentFolders.length > 0) {
				this.settings.recentFolders = [];
				await this.saveSettings();
			}
			return;
		}
		const norm = normalizeVaultPath(folder);
		const next = [norm, ...this.settings.recentFolders.filter((f) => f !== norm)].slice(
			0,
			limit,
		);
		this.settings.recentFolders = next;
		await this.saveSettings();
	}

	private async saveTarget(target: OpenExternalTarget, promptUser: boolean): Promise<void> {
		const key = normalizePathKey(getExternalRealPath(target.file));
		if (this.inFlightPaths.has(key)) return;

		const folder = await this.resolveDestinationFolder(promptUser);
		if (folder === null) return;

		const result = await this.executeImport(target.file, folder, target.leaf, target.view);
		if (result.status !== "saved") return;

		if (!result.summary.alreadyInVault) {
			await this.recordRecentFolder(folder);
		}
		this.showSingleImportNotice(result.summary);
		this.refreshAllViewActions();
	}

	private async saveAllTargets(targets: OpenExternalTarget[]): Promise<void> {
		const msg = getMessages();
		if (targets.length === 0) {
			new Notice(msg.noticeNoExternalFiles);
			return;
		}

		const folder = await this.resolveDestinationFolder(this.settings.askForFolder);
		if (folder === null) return;

		let saved = 0;
		let failed = 0;
		let totalAttachments = 0;

		for (const target of targets) {
			const result = await this.executeImport(
				target.file,
				folder,
				target.leaf,
				target.view,
				true,
			);
			if (result.status === "saved") {
				saved++;
				totalAttachments += result.summary.attachmentsImported;
			} else if (result.status === "failed") {
				failed++;
			}
		}

		if (saved > 0) {
			await this.recordRecentFolder(folder);
		}
		if (saved > 0 || failed > 0) {
			new Notice(getMessages().noticeBatchSaved(saved, failed, totalAttachments));
		}
		this.refreshAllViewActions();
	}

	private async executeImport(
		file: TExternalFile,
		folder: string,
		leaf: WorkspaceLeaf | null,
		view: FileView | null,
		silentError = false,
	): Promise<ImportExecutionResult> {
		const key = normalizePathKey(getExternalRealPath(file));
		if (this.inFlightPaths.has(key)) {
			return { status: "in-flight" };
		}

		this.inFlightPaths.add(key);
		this.refreshBusyStates();
		try {
			const summary = await saveExternalFileToVault(
				this.app,
				file,
				folder,
				this.settings,
				leaf,
				view,
			);
			return { status: "saved", summary };
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			console.error("[save-external-file] import failed:", error);
			if (!silentError) {
				new Notice(getMessages().noticeSaveFailed(reason));
			}
			return { status: "failed" };
		} finally {
			this.inFlightPaths.delete(key);
			this.refreshBusyStates();
		}
	}

	private showSingleImportNotice(summary: ImportSummary): void {
		const msg = getMessages();
		if (summary.alreadyInVault) {
			new Notice(msg.noticeAlreadyInVault(summary.savedPath));
			return;
		}
		if (summary.attachmentsMissing > 0) {
			new Notice(
				msg.noticeSavedWithMissing(
					summary.savedPath,
					summary.attachmentsImported,
					summary.attachmentsMissing,
				),
			);
			return;
		}
		if (summary.attachmentsImported > 0) {
			new Notice(
				msg.noticeSavedWithAttachments(summary.savedPath, summary.attachmentsImported),
			);
			return;
		}
		new Notice(msg.noticeSaved(summary.savedPath));
	}
}
