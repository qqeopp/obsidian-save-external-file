import { getLanguage } from "obsidian";

export type Locale = "zh" | "en";

export interface Messages {
	actionSaveToVault: string;
	menuSaveToVault: string;
	cmdSaveCurrent: string;
	cmdSaveCurrentDefault: string;
	cmdSaveAll: string;
	ribbonTooltip: string;

	folderModalPlaceholder: string;
	folderRootLabel: string;
	folderBadgeDefault: string;
	folderBadgeRecent: string;
	folderBadgeCreate: string;
	folderInstructionNavigate: string;
	folderInstructionSave: string;
	folderInstructionCancel: string;

	noticeNoExternalFile: string;
	noticeNoExternalFiles: string;
	noticeAlreadyInVault: (path: string) => string;
	noticeSaved: (path: string) => string;
	noticeSavedWithAttachments: (path: string, imported: number) => string;
	noticeSavedWithMissing: (path: string, imported: number, missing: number) => string;
	noticeTrashFailed: (path: string) => string;
	noticeBatchSaved: (saved: number, failed: number, attachments: number) => string;
	noticeSaveFailed: (reason: string) => string;

	settingDefaultFolderName: string;
	settingDefaultFolderDesc: string;
	settingDefaultFolderPlaceholder: string;
	settingAskForFolderName: string;
	settingAskForFolderDesc: string;
	settingConflictPolicyName: string;
	settingConflictPolicyDesc: string;
	settingConflictRename: string;
	settingConflictOverwrite: string;
	settingSourceActionName: string;
	settingSourceActionDesc: string;
	settingSourceKeep: string;
	settingSourceTrash: string;
	settingOpenAfterSaveName: string;
	settingOpenAfterSaveDesc: string;
	settingOpenReplace: string;
	settingOpenNewTab: string;
	settingOpenNone: string;
	settingShowRibbonName: string;
	settingShowRibbonDesc: string;

	settingSectionAttachments: string;
	settingImportAttachmentsName: string;
	settingImportAttachmentsDesc: string;
	settingAttachmentLocationName: string;
	settingAttachmentLocationDesc: string;
	settingAttachmentLocVault: string;
	settingAttachmentLocSameFolder: string;
	settingAttachmentLocSubfolder: string;
	settingAttachmentLocSpecified: string;
	settingAttachmentSubfolderName: string;
	settingAttachmentSubfolderDesc: string;
	settingAttachmentFolderName: string;
	settingAttachmentFolderDesc: string;
	settingLinkRewriteName: string;
	settingLinkRewriteDesc: string;
	settingLinkRewriteVault: string;
	settingLinkRewritePreserve: string;
	settingReuseAttachmentsName: string;
	settingReuseAttachmentsDesc: string;
}

export const MESSAGES: Record<Locale, Messages> = {
	zh: {
		actionSaveToVault: "存入当前仓库",
		menuSaveToVault: "存入当前仓库",
		cmdSaveCurrent: "将当前外部文件存入仓库",
		cmdSaveCurrentDefault: "将当前外部文件存入默认文件夹",
		cmdSaveAll: "将所有已打开的外部文件存入仓库",
		ribbonTooltip: "将当前外部文件存入仓库",

		folderModalPlaceholder: "选择或输入目标文件夹路径…",
		folderRootLabel: "/（仓库根目录）",
		folderBadgeDefault: "默认",
		folderBadgeRecent: "最近",
		folderBadgeCreate: "新建文件夹",
		folderInstructionNavigate: "选择",
		folderInstructionSave: "存入",
		folderInstructionCancel: "取消",

		noticeNoExternalFile: "当前没有打开的外部文件。",
		noticeNoExternalFiles: "当前没有已打开的外部文件。",
		noticeAlreadyInVault: (path: string) => `该文件已位于当前仓库中：“${path}”`,
		noticeSaved: (path: string) => `已存入“${path}”`,
		noticeSavedWithAttachments: (path: string, imported: number) =>
			`已存入“${path}”（含 ${imported} 个附件）`,
		noticeSavedWithMissing: (path: string, imported: number, missing: number) =>
			imported > 0
				? `已存入“${path}”（含 ${imported} 个附件，${missing} 个未找到）`
				: `已存入“${path}”（${missing} 个附件未找到）`,
		noticeTrashFailed: (path: string) => `已存入“${path}”，但原文件移至回收站失败。`,
		noticeBatchSaved: (saved: number, failed: number, attachments: number) => {
			if (saved === 0 && failed > 0) {
				return `${failed} 个外部文件存入失败。`;
			}
			const parts = [`已存入 ${saved} 个外部文件`];
			if (attachments > 0) parts.push(`含 ${attachments} 个附件`);
			if (failed > 0) parts.push(`${failed} 个失败`);
			return parts.join("，");
		},
		noticeSaveFailed: (reason: string) => `存入失败：${reason}`,

		settingDefaultFolderName: "默认目标文件夹",
		settingDefaultFolderDesc: "存入文件时的默认目标文件夹，留空表示仓库根目录。",
		settingDefaultFolderPlaceholder: "例如：notes/inbox",
		settingAskForFolderName: "每次选择文件夹",
		settingAskForFolderDesc: "存入前弹出文件夹选择器；关闭后直接存入默认目标文件夹。",
		settingConflictPolicyName: "重名处理方式",
		settingConflictPolicyDesc: "目标位置已存在同名文件时的处理方式。",
		settingConflictRename: "自动重命名",
		settingConflictOverwrite: "覆盖已有文件",
		settingSourceActionName: "原文件处理",
		settingSourceActionDesc: "存入仓库后对外部原文件的处理方式。",
		settingSourceKeep: "保留原文件",
		settingSourceTrash: "移至系统回收站",
		settingOpenAfterSaveName: "存入后打开方式",
		settingOpenAfterSaveDesc: "存入仓库后对当前标签页的处理方式。",
		settingOpenReplace: "在当前标签页打开",
		settingOpenNewTab: "在新标签页打开",
		settingOpenNone: "保持原标签页",
		settingShowRibbonName: "显示侧边栏图标",
		settingShowRibbonDesc: "在左侧功能区添加存入当前外部文件的按钮。",

		settingSectionAttachments: "Markdown 附件",
		settingImportAttachmentsName: "导入本地附件",
		settingImportAttachmentsDesc: "存入 Markdown 文件时，自动识别并复制引用的本地图片、PDF 等附件。",
		settingAttachmentLocationName: "附件存放位置",
		settingAttachmentLocationDesc: "导入的 Markdown 附件在仓库中的保存位置。",
		settingAttachmentLocVault: "跟随仓库附件设置",
		settingAttachmentLocSameFolder: "与笔记同文件夹",
		settingAttachmentLocSubfolder: "笔记下的子文件夹",
		settingAttachmentLocSpecified: "指定文件夹",
		settingAttachmentSubfolderName: "附件子文件夹名称",
		settingAttachmentSubfolderDesc: "支持使用 {{filename}} 表示当前笔记名。",
		settingAttachmentFolderName: "附件目标文件夹",
		settingAttachmentFolderDesc: "仓库内的附件保存路径。",
		settingLinkRewriteName: "链接重写格式",
		settingLinkRewriteDesc: "附件导入后更新 Markdown 链接的方式。",
		settingLinkRewriteVault: "跟随仓库链接设置",
		settingLinkRewritePreserve: "保留原链接语法",
		settingReuseAttachmentsName: "复用内容相同的已有附件",
		settingReuseAttachmentsDesc: "目标位置已存在同名且内容完全一致的附件时直接复用。",
	},
	en: {
		actionSaveToVault: "Save to vault",
		menuSaveToVault: "Save to vault",
		cmdSaveCurrent: "Save current external file to vault",
		cmdSaveCurrentDefault: "Save current external file to default folder",
		cmdSaveAll: "Save all open external files to vault",
		ribbonTooltip: "Save current external file to vault",

		folderModalPlaceholder: "Select or enter a target folder path...",
		folderRootLabel: "/ (vault root)",
		folderBadgeDefault: "Default",
		folderBadgeRecent: "Recent",
		folderBadgeCreate: "Create folder",
		folderInstructionNavigate: "to navigate",
		folderInstructionSave: "to save",
		folderInstructionCancel: "to cancel",

		noticeNoExternalFile: "No external file is currently open.",
		noticeNoExternalFiles: "No external files are currently open.",
		noticeAlreadyInVault: (path: string) => `File is already in the current vault: "${path}"`,
		noticeSaved: (path: string) => `Saved to "${path}"`,
		noticeSavedWithAttachments: (path: string, imported: number) =>
			`Saved to "${path}" (${imported} ${imported === 1 ? "attachment" : "attachments"})`,
		noticeSavedWithMissing: (path: string, imported: number, missing: number) =>
			imported > 0
				? `Saved to "${path}" (${imported} ${imported === 1 ? "attachment" : "attachments"}, ${missing} missing)`
				: `Saved to "${path}" (${missing} ${missing === 1 ? "attachment" : "attachments"} missing)`,
		noticeTrashFailed: (path: string) =>
			`Saved to "${path}", but failed to move the original file to trash.`,
		noticeBatchSaved: (saved: number, failed: number, attachments: number) => {
			if (saved === 0 && failed > 0) {
				return `Failed to save ${failed} external ${failed === 1 ? "file" : "files"}.`;
			}
			const parts = [`Saved ${saved} external ${saved === 1 ? "file" : "files"}`];
			if (attachments > 0) {
				parts.push(`${attachments} ${attachments === 1 ? "attachment" : "attachments"}`);
			}
			if (failed > 0) {
				parts.push(`${failed} failed`);
			}
			return parts.join(", ");
		},
		noticeSaveFailed: (reason: string) => `Failed to save file: ${reason}`,

		settingDefaultFolderName: "Default target folder",
		settingDefaultFolderDesc:
			"Default destination folder when saving files. Leave empty for the vault root.",
		settingDefaultFolderPlaceholder: "Example: notes/inbox",
		settingAskForFolderName: "Ask for destination folder",
		settingAskForFolderDesc:
			"Prompt for a destination folder before saving. Disable to save directly to the default folder.",
		settingConflictPolicyName: "On filename conflict",
		settingConflictPolicyDesc:
			"How to handle an existing file with the same name at the destination.",
		settingConflictRename: "Auto-rename",
		settingConflictOverwrite: "Overwrite existing file",
		settingSourceActionName: "Source file action",
		settingSourceActionDesc: "Action to take on the external source file after saving.",
		settingSourceKeep: "Keep original file",
		settingSourceTrash: "Move original file to trash",
		settingOpenAfterSaveName: "After saving",
		settingOpenAfterSaveDesc: "How to open the saved file in the workspace.",
		settingOpenReplace: "Replace current tab",
		settingOpenNewTab: "Open in new tab",
		settingOpenNone: "Keep current tab",
		settingShowRibbonName: "Show ribbon icon",
		settingShowRibbonDesc: "Add a button in the left ribbon to save the current external file.",

		settingSectionAttachments: "Markdown attachments",
		settingImportAttachmentsName: "Import local attachments",
		settingImportAttachmentsDesc:
			"Detect and copy local images, PDF files, and other attachments referenced in Markdown files.",
		settingAttachmentLocationName: "Attachment location",
		settingAttachmentLocationDesc: "Where to store imported Markdown attachments in the vault.",
		settingAttachmentLocVault: "Follow vault attachment settings",
		settingAttachmentLocSameFolder: "Same folder as note",
		settingAttachmentLocSubfolder: "Subfolder under note folder",
		settingAttachmentLocSpecified: "Specified folder",
		settingAttachmentSubfolderName: "Attachment subfolder name",
		settingAttachmentSubfolderDesc: "Supports {{filename}} as a placeholder for the note name.",
		settingAttachmentFolderName: "Attachment folder path",
		settingAttachmentFolderDesc: "Vault folder path for imported attachments.",
		settingLinkRewriteName: "Link rewrite format",
		settingLinkRewriteDesc: "Format used when updating attachment links after import.",
		settingLinkRewriteVault: "Follow vault link settings",
		settingLinkRewritePreserve: "Preserve original link syntax",
		settingReuseAttachmentsName: "Reuse identical existing attachments",
		settingReuseAttachmentsDesc:
			"Reuse an existing attachment at the target path if its contents are identical.",
	},
};

export function detectLocale(): Locale {
	try {
		const lang = getLanguage().trim();
		if (lang.length > 0) {
			return lang.toLowerCase().startsWith("zh") ? "zh" : "en";
		}
	} catch {
		// Fall through to navigator check.
	}
	if (typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("zh")) {
		return "zh";
	}
	return "en";
}

export function getMessages(locale: Locale = detectLocale()): Messages {
	return MESSAGES[locale];
}
