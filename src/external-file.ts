import * as fs from "fs";
import * as fsPromises from "fs/promises";
import * as path from "path";
import { fileURLToPath } from "url";
import {
	App,
	FileSystemAdapter,
	FileView,
	Platform,
	TAbstractFile,
	TExternalFile,
	TFile,
	WorkspaceLeaf,
	normalizePath,
} from "obsidian";
import { normalizePathKey } from "./attachment-resolver";

export interface OpenExternalTarget {
	file: TExternalFile;
	leaf: WorkspaceLeaf | null;
	view: FileView | null;
}

interface ElectronShell {
	trashItem?: (fullPath: string) => Promise<void>;
}

interface ElectronModule {
	shell?: ElectronShell;
}

interface DesktopWindow extends Window {
	require?: (moduleId: string) => unknown;
}

function isElectronModule(value: unknown): value is ElectronModule {
	return typeof value === "object" && value !== null && "shell" in value;
}

function hasGetRealPath(file: TFile): file is TExternalFile {
	return typeof (file as Partial<TExternalFile>).getRealPath === "function";
}

/**
 * Checks whether a vault/workspace file reference represents a file outside the vault.
 */
export function isExternalFile(file: TAbstractFile | null | undefined): file is TExternalFile {
	if (!file || !(file instanceof TFile)) {
		return false;
	}
	const isTExternalInstance =
		typeof (TExternalFile as unknown) === "function" && file instanceof TExternalFile;
	if (isTExternalInstance) {
		return hasGetRealPath(file) && file.getRealPath().trim().length > 0;
	}
	if (hasGetRealPath(file)) {
		const realPath = file.getRealPath().trim();
		if (
			realPath.length > 0 &&
			(file.path.startsWith("file:") ||
				path.isAbsolute(realPath) ||
				realPath.toLowerCase().startsWith("file://"))
		) {
			return true;
		}
	}
	return false;
}

/**
 * Returns the resolved physical filesystem path for an external file.
 */
export function getExternalRealPath(file: TExternalFile): string {
	const raw = file.getRealPath().trim();
	if (raw.toLowerCase().startsWith("file://")) {
		try {
			return path.resolve(fileURLToPath(raw));
		} catch {
			try {
				return path.resolve(fileURLToPath(raw.replace(/ /g, "%20")));
			} catch {
				// Fall through to path.resolve below.
			}
		}
	}
	return path.resolve(raw);
}

function resolveRealPathSafe(targetPath: string): string {
	const resolved = path.resolve(targetPath);
	try {
		return fs.realpathSync.native(resolved);
	} catch {
		try {
			return fs.realpathSync(resolved);
		} catch {
			try {
				const parentReal = fs.realpathSync.native(path.dirname(resolved));
				return path.join(parentReal, path.basename(resolved));
			} catch {
				return resolved;
			}
		}
	}
}

function canonicalExternalPathKey(realPath: string): string {
	return normalizePathKey(resolveRealPathSafe(realPath));
}

/**
 * Finds the currently active external file and its workspace leaf/view.
 */
export function findActiveExternalTarget(app: App): OpenExternalTarget | null {
	const activeView = app.workspace.getActiveViewOfType(FileView);
	if (activeView && isExternalFile(activeView.file)) {
		return {
			file: activeView.file,
			leaf: activeView.leaf,
			view: activeView,
		};
	}

	const activeFile = app.workspace.getActiveFile();
	if (!isExternalFile(activeFile)) {
		return null;
	}

	const activeKey = canonicalExternalPathKey(getExternalRealPath(activeFile));
	let matchedLeaf: WorkspaceLeaf | null = null;
	let matchedView: FileView | null = null;
	app.workspace.iterateAllLeaves((leaf) => {
		if (matchedLeaf || !(leaf.view instanceof FileView)) return;
		const leafFile = leaf.view.file;
		if (
			leafFile === activeFile ||
			(isExternalFile(leafFile) &&
				canonicalExternalPathKey(getExternalRealPath(leafFile)) === activeKey)
		) {
			matchedLeaf = leaf;
			matchedView = leaf.view;
		}
	});

	return {
		file: activeFile,
		leaf: matchedLeaf,
		view: matchedView,
	};
}

/**
 * Returns all workspace leaves currently displaying the external file at the same physical path.
 */
export function findLeavesForExternalFile(app: App, realPath: string): WorkspaceLeaf[] {
	const targetKey = canonicalExternalPathKey(realPath);
	const leaves: WorkspaceLeaf[] = [];

	app.workspace.iterateAllLeaves((leaf) => {
		if (!(leaf.view instanceof FileView)) return;
		const file = leaf.view.file;
		if (!isExternalFile(file)) return;
		if (canonicalExternalPathKey(getExternalRealPath(file)) === targetKey) {
			leaves.push(leaf);
		}
	});

	return leaves;
}

/**
 * Returns all currently open external files across all workspace leaves, deduplicated by real path.
 */
export function findAllOpenExternalTargets(app: App): OpenExternalTarget[] {
	const results: OpenExternalTarget[] = [];
	const seen = new Set<string>();

	app.workspace.iterateAllLeaves((leaf) => {
		if (!(leaf.view instanceof FileView)) return;
		const file = leaf.view.file;
		if (!isExternalFile(file)) return;

		const key = canonicalExternalPathKey(getExternalRealPath(file));
		if (seen.has(key)) return;
		seen.add(key);

		results.push({
			file,
			leaf,
			view: leaf.view,
		});
	});

	return results;
}

/**
 * Computes a POSIX-style relative path if targetPath resides inside baseDir,
 * handling symlinks/realpaths and platform case-insensitivity safely.
 */
export function computeRelativePathIfInside(baseDir: string, targetPath: string): string | null {
	const realBase = resolveRealPathSafe(baseDir);
	const realTarget = resolveRealPathSafe(targetPath);
	const caseInsensitive = process.platform === "win32" || process.platform === "darwin";

	const baseCmp = caseInsensitive ? realBase.toLowerCase() : realBase;
	const targetCmp = caseInsensitive ? realTarget.toLowerCase() : realTarget;
	const baseHasTrailingSep = baseCmp.endsWith(path.sep);
	const basePrefix = baseHasTrailingSep ? baseCmp : `${baseCmp}${path.sep}`;

	if (!targetCmp.startsWith(basePrefix)) {
		return null;
	}

	const relRaw = realTarget.slice(baseHasTrailingSep ? realBase.length : realBase.length + 1);
	if (!relRaw) {
		return null;
	}

	return relRaw.replace(/\\/g, "/");
}

/**
 * If the given physical filesystem path resides inside the active vault directory,
 * returns its normalized vault-relative path; otherwise returns null.
 */
export function getVaultRelativePathIfInside(app: App, realPath: string): string | null {
	const adapter = app.vault.adapter;
	if (!(adapter instanceof FileSystemAdapter)) {
		return null;
	}

	const rel = computeRelativePathIfInside(adapter.getBasePath(), realPath);
	return rel ? normalizePath(rel) : null;
}

function loadElectronModule(): ElectronModule | null {
	if (typeof window === "undefined") {
		return null;
	}
	const req = (window as DesktopWindow).require;
	if (typeof req !== "function") {
		return null;
	}
	try {
		const mod = req("electron");
		if (isElectronModule(mod)) {
			return mod;
		}
	} catch {
		return null;
	}
	return null;
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => {
		window.setTimeout(resolve, ms);
	});
}

async function fileExistsOnDisk(filePath: string): Promise<boolean> {
	try {
		await fsPromises.access(filePath);
		return true;
	} catch {
		return false;
	}
}

/**
 * Moves a physical external file to the operating system trash/recycle bin via Electron.
 * Returns true on success, false if unavailable or the operation fails.
 */
export async function trashExternalFile(realPath: string): Promise<boolean> {
	if (!Platform.isDesktopApp) {
		return false;
	}

	const electron = loadElectronModule();
	const shell = electron?.shell;
	if (!shell || typeof shell.trashItem !== "function") {
		return false;
	}

	const resolved = path.resolve(realPath);
	const maxAttempts = process.platform === "win32" ? 3 : 1;

	for (let attempt = 0; attempt < maxAttempts; attempt++) {
		try {
			await shell.trashItem(resolved);
			return true;
		} catch {
			if (!(await fileExistsOnDisk(resolved))) {
				return true;
			}
			if (attempt + 1 < maxAttempts) {
				await delay(150);
			}
		}
	}

	return false;
}
