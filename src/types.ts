export type ConflictPolicy = "rename" | "overwrite";
export type SourceFileAction = "keep" | "trash";
export type OpenAfterSave = "replace" | "new-tab" | "none";
export type AttachmentLocationMode = "vault" | "same-folder" | "subfolder" | "specified";
export type LinkRewriteMode = "vault" | "preserve";

export interface PluginSettings {
	defaultFolder: string;
	askForFolder: boolean;
	conflictPolicy: ConflictPolicy;
	sourceFileAction: SourceFileAction;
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
	conflictPolicy: "rename",
	sourceFileAction: "keep",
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

export interface ImportSummary {
	savedPath: string;
	attachmentsImported: number;
	attachmentsReused: number;
	attachmentsMissing: number;
	alreadyInVault: boolean;
	trashFailed: boolean;
}
