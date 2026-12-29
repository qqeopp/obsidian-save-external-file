export type FolderBrowseMode = "tree" | "flat";
export type ConflictPolicy = "rename" | "overwrite";
export type OpenAfterSave = "replace" | "new-tab" | "none";
export type AttachmentLocationMode = "vault" | "same-folder" | "subfolder" | "specified";
export type LinkRewriteMode = "vault" | "preserve";

export const MIN_RECENT_FOLDERS = 0;
export const MAX_RECENT_FOLDERS_LIMIT = 20;
export const DEFAULT_MAX_RECENT_FOLDERS = 5;

export interface PluginSettings {
	defaultFolder: string;
	askForFolder: boolean;
	folderBrowseMode: FolderBrowseMode;
	maxRecentFolders: number;
	conflictPolicy: ConflictPolicy;
	openAfterSave: OpenAfterSave;
	showRibbonIcon: boolean;
	importAttachments: boolean;
	attachmentLocationMode: AttachmentLocationMode;
	attachmentSubfolder: string;
	attachmentFolder: string;
	linkRewriteMode: LinkRewriteMode;
	reuseIdenticalAttachments: boolean;
	recentFolders: string[];
}

export const DEFAULT_SETTINGS: PluginSettings = {
	defaultFolder: "",
	askForFolder: true,
	folderBrowseMode: "tree",
	maxRecentFolders: DEFAULT_MAX_RECENT_FOLDERS,
	conflictPolicy: "rename",
	openAfterSave: "replace",
	showRibbonIcon: false,
	importAttachments: true,
	attachmentLocationMode: "vault",
	attachmentSubfolder: "assets",
	attachmentFolder: "Attachments",
	linkRewriteMode: "vault",
	reuseIdenticalAttachments: true,
	recentFolders: [],
};

export function clampMaxRecentFolders(value: unknown): number {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		return DEFAULT_MAX_RECENT_FOLDERS;
	}
	return Math.min(
		MAX_RECENT_FOLDERS_LIMIT,
		Math.max(MIN_RECENT_FOLDERS, Math.round(value)),
	);
}

export interface ImportSummary {
	savedPath: string;
	attachmentsImported: number;
	attachmentsReused: number;
	attachmentsMissing: number;
	alreadyInVault: boolean;
}
