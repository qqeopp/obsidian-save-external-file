import {
	App,
	FileView,
	TExternalFile,
	TFile,
	TextFileView,
	WorkspaceLeaf,
	normalizePath,
} from "obsidian";
import {
	findLeavesForExternalFile,
	getExternalRealPath,
	getVaultRelativePathIfInside,
	isExternalFile,
	trashExternalFile,
} from "./external-file";
import {
	ExternalFileSource,
	VaultAdapter,
	VaultFileRef,
	importExternalFileCore,
} from "./import-core";
import { ImportSummary, PluginSettings } from "./types";

interface ObsidianFileRef extends VaultFileRef {
	tfile: TFile;
}

function wrapTFile(file: TFile): ObsidianFileRef {
	return {
		path: file.path,
		name: file.name,
		basename: file.basename,
		extension: file.extension,
		size: file.stat.size,
		tfile: file,
	};
}

function createObsidianVaultAdapter(app: App): VaultAdapter {
	return {
		getVaultPathIfInside(realPath: string): string | null {
			return getVaultRelativePathIfInside(app, realPath);
		},

		async exists(vaultPath: string): Promise<boolean> {
			const norm = normalizePath(vaultPath);
			if (app.vault.getAbstractFileByPath(norm) !== null) {
				return true;
			}
			return app.vault.adapter.exists(norm);
		},

		getFileByPath(vaultPath: string): VaultFileRef | null {
			const file = app.vault.getFileByPath(normalizePath(vaultPath));
			return file ? wrapTFile(file) : null;
		},

		resolveVaultLink(linkpath: string, sourcePath: string): VaultFileRef | null {
			const file = app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
			return file ? wrapTFile(file) : null;
		},

		async ensureFolder(folderPath: string): Promise<void> {
			const norm = normalizePath(folderPath);
			if (!norm || norm === "/") return;
			if (app.vault.getFolderByPath(norm)) return;

			const segments = norm.split("/").filter(Boolean);
			let current = "";
			for (const segment of segments) {
				current = current ? `${current}/${segment}` : segment;
				if (app.vault.getFolderByPath(current)) continue;
				if (app.vault.getFileByPath(current)) {
					throw new Error(`Cannot create folder because a file exists at path: ${current}`);
				}
				try {
					await app.vault.createFolder(current);
				} catch {
					// Folder may already exist on disk or have been created concurrently.
					if (!app.vault.getFolderByPath(current)) {
						const stat = await app.vault.adapter.stat(current);
						if (stat?.type !== "folder") {
							throw new Error(`Unable to create folder: ${current}`);
						}
					}
				}
			}
		},

		async readBinary(file: VaultFileRef): Promise<ArrayBuffer> {
			return app.vault.readBinary((file as ObsidianFileRef).tfile);
		},

		async createText(vaultPath: string, data: string): Promise<VaultFileRef> {
			const created = await app.vault.create(normalizePath(vaultPath), data);
			return wrapTFile(created);
		},

		async modifyText(file: VaultFileRef, data: string): Promise<VaultFileRef> {
			const tfile = (file as ObsidianFileRef).tfile;
			await app.vault.modify(tfile, data);
			return wrapTFile(tfile);
		},

		async createBinary(vaultPath: string, data: ArrayBuffer): Promise<VaultFileRef> {
			const created = await app.vault.createBinary(normalizePath(vaultPath), data);
			return wrapTFile(created);
		},

		async modifyBinary(file: VaultFileRef, data: ArrayBuffer): Promise<VaultFileRef> {
			const tfile = (file as ObsidianFileRef).tfile;
			await app.vault.modifyBinary(tfile, data);
			return wrapTFile(tfile);
		},

		async getAvailablePathForAttachment(filename: string, sourcePath: string): Promise<string> {
			return app.fileManager.getAvailablePathForAttachment(filename, sourcePath);
		},

		generateMarkdownLink(
			file: VaultFileRef,
			sourcePath: string,
			subpath?: string,
			alias?: string,
		): string {
			return app.fileManager.generateMarkdownLink(
				(file as ObsidianFileRef).tfile,
				sourcePath,
				subpath,
				alias,
			);
		},

		fileToLinktext(file: VaultFileRef, sourcePath: string): string {
			return app.metadataCache.fileToLinktext(
				(file as ObsidianFileRef).tfile,
				sourcePath,
				false,
			);
		},
	};
}

function captureLiveText(
	preferredView: FileView | null,
	matchingLeaves: WorkspaceLeaf[],
	externalFile: TExternalFile,
): string | undefined {
	if (preferredView instanceof TextFileView && preferredView.file === externalFile) {
		return preferredView.getViewData();
	}

	let fallbackText: string | undefined;
	for (const matchingLeaf of matchingLeaves) {
		if (!(matchingLeaf.view instanceof TextFileView)) continue;
		if (!isExternalFile(matchingLeaf.view.file)) continue;

		const currentData = matchingLeaf.view.getViewData();
		// Prefer a view with unsaved modifications over clean views.
		if (currentData !== matchingLeaf.view.data) {
			return currentData;
		}
		if (fallbackText === undefined) {
			fallbackText = currentData;
		}
	}

	return fallbackText;
}

function suppressExternalUnsavedFlush(targetLeaf: WorkspaceLeaf): void {
	if (targetLeaf.view instanceof TextFileView) {
		try {
			targetLeaf.view.data = targetLeaf.view.getViewData();
		} catch {
			// Ignore views that are not yet initialized.
		}
	}
}

export async function saveExternalFileToVault(
	app: App,
	externalFile: TExternalFile,
	targetFolder: string,
	settings: PluginSettings,
	leaf: WorkspaceLeaf | null,
	view: FileView | null,
): Promise<ImportSummary> {
	const realPath = getExternalRealPath(externalFile);
	const vaultAdapter = createObsidianVaultAdapter(app);

	const matchingLeaves = findLeavesForExternalFile(app, realPath);
	if (leaf && !matchingLeaves.includes(leaf)) {
		matchingLeaves.push(leaf);
	}

	const liveText = captureLiveText(view, matchingLeaves, externalFile);

	const source: ExternalFileSource = {
		realPath,
		name: externalFile.name,
		extension: externalFile.extension,
		liveText,
		readTextFallback: () => app.vault.read(externalFile),
		readBinaryFallback: () => app.vault.readBinary(externalFile),
	};

	const { file, summary } = await importExternalFileCore(
		vaultAdapter,
		source,
		targetFolder,
		settings,
	);
	const savedTFile = (file as ObsidianFileRef).tfile;
	const willTrashSource = !summary.alreadyInVault && settings.sourceFileAction === "trash";

	// Switch all workspace leaves displaying this external file before trashing so OS file locks
	// (such as Windows PDF viewer handles across split panes) are released cleanly.
	if (settings.openAfterSave === "replace") {
		const leavesToReplace =
			matchingLeaves.length > 0 ? matchingLeaves : [app.workspace.getLeaf(false)];
		const primaryLeaf = leaf ?? leavesToReplace[0];
		const secondaryLeaves = leavesToReplace.filter((candidate) => candidate !== primaryLeaf);

		for (const secondaryLeaf of secondaryLeaves) {
			if (willTrashSource) {
				suppressExternalUnsavedFlush(secondaryLeaf);
			}
			await secondaryLeaf.openFile(savedTFile, { active: false });
		}

		if (willTrashSource) {
			suppressExternalUnsavedFlush(primaryLeaf);
		}
		await primaryLeaf.openFile(savedTFile);
	} else if (settings.openAfterSave === "new-tab") {
		const newLeaf = app.workspace.getLeaf("tab");
		await newLeaf.openFile(savedTFile);
	}

	if (willTrashSource) {
		const trashed = await trashExternalFile(realPath);
		if (!trashed) {
			summary.trashFailed = true;
		}
	}

	return summary;
}
