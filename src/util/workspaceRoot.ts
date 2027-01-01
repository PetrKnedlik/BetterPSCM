import * as vscode from 'vscode';
import * as path from 'path';
import { findPlasticRoot } from './plasticDetector';
import { normalizePath } from './path';

/** Root of the Plastic workspace. It can be a parent of the folder opened in VS Code. */
export function getWorkspaceRootUri(): vscode.Uri | undefined {
	const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
	if (!folder) return undefined;
	const root = findPlasticRoot(folder.fsPath);
	return root && root !== folder.fsPath ? vscode.Uri.file(root) : folder;
}

/** Path relative to the Plastic workspace root. Files outside of it keep their full path. */
export function toWorkspacePath(uri: vscode.Uri): string {
	const root = getWorkspaceRootUri();
	if (!root) return uri.fsPath;
	const relative = path.relative(root.fsPath, uri.fsPath);
	const outside = relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
	return outside ? uri.fsPath : normalizePath(relative);
}
