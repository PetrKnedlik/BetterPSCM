import * as vscode from 'vscode';
import type { NormalizedChange } from '../core/types';
import { getChangeDecoration, getFolderDecoration } from './decorations';
import { isFolderEntry, shouldOpenDiff } from './entryKind';
import { COMMANDS } from '../constants';

/** How to open a row whose file has a saved staged version. */
export interface StagedView {
	/** 'staged' = base and staged version, 'edits' = staged version and disk. */
	side: 'staged' | 'edits';
	/** Undefined when the staged version was not saved as text. */
	stagedUri?: vscode.Uri;
}

/** Context value of rows that show edits made after staging. */
export const EDITED_AFTER_STAGING = 'editedAfterStaging';

/**
 * Convert a NormalizedChange into a VS Code SourceControlResourceState.
 */
export function createResourceState(
	change: NormalizedChange,
	workspaceRoot: vscode.Uri,
	stagedView?: StagedView,
): vscode.SourceControlResourceState {
	const resourceUri = vscode.Uri.joinPath(workspaceRoot, change.path);

	const isDeleted = change.changeType === 'deleted' || change.changeType === 'locallyDeleted';
	const isDirectory = isFolderEntry(change);

	return {
		resourceUri,
		decorations: isDirectory
			? getFolderDecoration(change.changeType)
			: getChangeDecoration(change.changeType),
		// Click rule is centralised in `shouldOpenDiff` so both the live SCM
		// panel and the historic changeset webview apply the same logic.
		command: !isDeleted && shouldOpenDiff(change)
			? {
				title: 'Open Changes',
				command: COMMANDS.openChange,
				arguments: stagedView ? [resourceUri, change, stagedView] : [resourceUri, change],
			}
			: undefined,
		contextValue: isDirectory ? `${change.changeType}:folder` : change.changeType,
	};
}
