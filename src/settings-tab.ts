import {
	App,
	Debouncer,
	PluginSettingTab,
	SettingDefinitionItem,
	debounce,
} from "obsidian";
import { getMessages } from "./i18n";
import { normalizeVaultPath } from "./import-core";
import type SaveExternalFilePlugin from "./main";
import {
	AttachmentLocationMode,
	ConflictPolicy,
	DEFAULT_SETTINGS,
	FolderBrowseMode,
	LinkRewriteMode,
	MAX_RECENT_FOLDERS_LIMIT,
	MIN_RECENT_FOLDERS,
	OpenAfterSave,
	PluginSettings,
	clampMaxRecentFolders,
} from "./types";

const TEXT_SAVE_DEBOUNCE_MS = 300;

const FOLDER_BROWSE_MODES: readonly FolderBrowseMode[] = ["tree", "flat"];

const CONFLICT_POLICIES: readonly ConflictPolicy[] = ["rename", "overwrite"];
const OPEN_AFTER_SAVE_MODES: readonly OpenAfterSave[] = ["replace", "new-tab", "none"];
const ATTACHMENT_LOCATIONS: readonly AttachmentLocationMode[] = [
	"vault",
	"same-folder",
	"subfolder",
	"specified",
];
const LINK_REWRITE_MODES: readonly LinkRewriteMode[] = ["vault", "preserve"];

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
	return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

export class SaveExternalFileSettingTab extends PluginSettingTab {
	override icon = "folder-input";
	private readonly plugin: SaveExternalFilePlugin;
	private readonly debouncedSave: Debouncer<[], void>;

	constructor(app: App, plugin: SaveExternalFilePlugin) {
		super(app, plugin);
		this.plugin = plugin;
		this.debouncedSave = debounce(
			() => {
				void this.saveSettingsNow();
			},
			TEXT_SAVE_DEBOUNCE_MS,
			true,
		);
	}

	override hide(): void {
		this.cleanup();
		super.hide();
	}

	cleanup(): void {
		this.debouncedSave.run();
	}

	private saveSettingsNow(): Promise<void> {
		this.debouncedSave.cancel();
		return this.plugin.saveSettings().catch((error: unknown) => {
			console.error("[save-external-file] failed to save settings:", error);
		});
	}

	override getSettingDefinitions(): SettingDefinitionItem[] {
		const msg = getMessages();

		return [
			{
				name: msg.settingDefaultFolderName,
				desc: msg.settingDefaultFolderDesc,
				control: {
					type: "folder",
					key: "defaultFolder",
					defaultValue: DEFAULT_SETTINGS.defaultFolder,
					placeholder: msg.settingDefaultFolderPlaceholder,
					includeRoot: true,
				},
			},
			{
				name: msg.settingAskForFolderName,
				desc: msg.settingAskForFolderDesc,
				control: {
					type: "toggle",
					key: "askForFolder",
					defaultValue: DEFAULT_SETTINGS.askForFolder,
				},
			},
			{
				name: msg.settingFolderBrowseModeName,
				desc: msg.settingFolderBrowseModeDesc,
				visible: () => this.plugin.settings.askForFolder,
				control: {
					type: "dropdown",
					key: "folderBrowseMode",
					defaultValue: DEFAULT_SETTINGS.folderBrowseMode,
					options: {
						tree: msg.settingFolderBrowseModeTree,
						flat: msg.settingFolderBrowseModeFlat,
					},
				},
			},
			{
				name: msg.settingMaxRecentFoldersName,
				desc: msg.settingMaxRecentFoldersDesc,
				visible: () => this.plugin.settings.askForFolder,
				control: {
					type: "slider",
					key: "maxRecentFolders",
					defaultValue: DEFAULT_SETTINGS.maxRecentFolders,
					min: MIN_RECENT_FOLDERS,
					max: MAX_RECENT_FOLDERS_LIMIT,
					step: 1,
				},
			},
			{
				name: msg.settingConflictPolicyName,
				desc: msg.settingConflictPolicyDesc,
				control: {
					type: "dropdown",
					key: "conflictPolicy",
					defaultValue: DEFAULT_SETTINGS.conflictPolicy,
					options: {
						rename: msg.settingConflictRename,
						overwrite: msg.settingConflictOverwrite,
					},
				},
			},
			{
				name: msg.settingOpenAfterSaveName,
				desc: msg.settingOpenAfterSaveDesc,
				control: {
					type: "dropdown",
					key: "openAfterSave",
					defaultValue: DEFAULT_SETTINGS.openAfterSave,
					options: {
						replace: msg.settingOpenReplace,
						"new-tab": msg.settingOpenNewTab,
						none: msg.settingOpenNone,
					},
				},
			},
			{
				name: msg.settingShowRibbonName,
				desc: msg.settingShowRibbonDesc,
				control: {
					type: "toggle",
					key: "showRibbonIcon",
					defaultValue: DEFAULT_SETTINGS.showRibbonIcon,
				},
			},
			{
				type: "group",
				heading: msg.settingSectionAttachments,
				items: [
					{
						name: msg.settingImportAttachmentsName,
						desc: msg.settingImportAttachmentsDesc,
						control: {
							type: "toggle",
							key: "importAttachments",
							defaultValue: DEFAULT_SETTINGS.importAttachments,
						},
					},
					{
						name: msg.settingAttachmentLocationName,
						desc: msg.settingAttachmentLocationDesc,
						visible: () => this.plugin.settings.importAttachments,
						control: {
							type: "dropdown",
							key: "attachmentLocationMode",
							defaultValue: DEFAULT_SETTINGS.attachmentLocationMode,
							options: {
								vault: msg.settingAttachmentLocVault,
								"same-folder": msg.settingAttachmentLocSameFolder,
								subfolder: msg.settingAttachmentLocSubfolder,
								specified: msg.settingAttachmentLocSpecified,
							},
						},
					},
					{
						name: msg.settingAttachmentSubfolderName,
						desc: msg.settingAttachmentSubfolderDesc,
						visible: () =>
							this.plugin.settings.importAttachments &&
							this.plugin.settings.attachmentLocationMode === "subfolder",
						control: {
							type: "text",
							key: "attachmentSubfolder",
							defaultValue: DEFAULT_SETTINGS.attachmentSubfolder,
							placeholder: "assets",
						},
					},
					{
						name: msg.settingAttachmentFolderName,
						desc: msg.settingAttachmentFolderDesc,
						visible: () =>
							this.plugin.settings.importAttachments &&
							this.plugin.settings.attachmentLocationMode === "specified",
						control: {
							type: "folder",
							key: "attachmentFolder",
							defaultValue: DEFAULT_SETTINGS.attachmentFolder,
							placeholder: "Attachments",
							includeRoot: false,
						},
					},
					{
						name: msg.settingLinkRewriteName,
						desc: msg.settingLinkRewriteDesc,
						visible: () => this.plugin.settings.importAttachments,
						control: {
							type: "dropdown",
							key: "linkRewriteMode",
							defaultValue: DEFAULT_SETTINGS.linkRewriteMode,
							options: {
								vault: msg.settingLinkRewriteVault,
								preserve: msg.settingLinkRewritePreserve,
							},
						},
					},
					{
						name: msg.settingReuseAttachmentsName,
						desc: msg.settingReuseAttachmentsDesc,
						visible: () => this.plugin.settings.importAttachments,
						control: {
							type: "toggle",
							key: "reuseIdenticalAttachments",
							defaultValue: DEFAULT_SETTINGS.reuseIdenticalAttachments,
						},
					},
				],
			},
		];
	}

	override getControlValue(key: string): unknown {
		if (key in this.plugin.settings) {
			return this.plugin.settings[key as keyof PluginSettings];
		}
		return undefined;
	}

	override setControlValue(key: string, value: unknown): void | Promise<void> {
		const settings = this.plugin.settings;

		switch (key) {
			case "defaultFolder":
				settings.defaultFolder = typeof value === "string" ? normalizeVaultPath(value) : "";
				this.debouncedSave();
				return;
			case "askForFolder":
				settings.askForFolder = Boolean(value);
				this.refreshDomState();
				return this.saveSettingsNow();
			case "folderBrowseMode":
				if (isOneOf(value, FOLDER_BROWSE_MODES)) {
					settings.folderBrowseMode = value;
					return this.saveSettingsNow();
				}
				return;
			case "maxRecentFolders": {
				const nextLimit = clampMaxRecentFolders(value);
				settings.maxRecentFolders = nextLimit;
				settings.recentFolders =
					nextLimit > 0 ? settings.recentFolders.slice(0, nextLimit) : [];
				this.debouncedSave();
				return;
			}
			case "conflictPolicy":
				if (isOneOf(value, CONFLICT_POLICIES)) {
					settings.conflictPolicy = value;
					return this.saveSettingsNow();
				}
				return;
			case "openAfterSave":
				if (isOneOf(value, OPEN_AFTER_SAVE_MODES)) {
					settings.openAfterSave = value;
					return this.saveSettingsNow();
				}
				return;
			case "showRibbonIcon":
				settings.showRibbonIcon = Boolean(value);
				this.plugin.syncRibbonIcon();
				return this.saveSettingsNow();
			case "importAttachments":
				settings.importAttachments = Boolean(value);
				this.refreshDomState();
				return this.saveSettingsNow();
			case "attachmentLocationMode":
				if (isOneOf(value, ATTACHMENT_LOCATIONS)) {
					settings.attachmentLocationMode = value;
					this.refreshDomState();
					return this.saveSettingsNow();
				}
				return;
			case "attachmentSubfolder":
				settings.attachmentSubfolder =
					typeof value === "string"
						? normalizeVaultPath(value) || DEFAULT_SETTINGS.attachmentSubfolder
						: DEFAULT_SETTINGS.attachmentSubfolder;
				this.debouncedSave();
				return;
			case "attachmentFolder":
				settings.attachmentFolder =
					typeof value === "string" ? normalizeVaultPath(value) : "";
				this.debouncedSave();
				return;
			case "linkRewriteMode":
				if (isOneOf(value, LINK_REWRITE_MODES)) {
					settings.linkRewriteMode = value;
					return this.saveSettingsNow();
				}
				return;
			case "reuseIdenticalAttachments":
				settings.reuseIdenticalAttachments = Boolean(value);
				return this.saveSettingsNow();
			default:
				return;
		}
	}
}
