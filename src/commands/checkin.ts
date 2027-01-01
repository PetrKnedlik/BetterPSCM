import * as vscode from 'vscode';
import type { PlasticScmProvider } from '../scm/plasticScmProvider';
import { COMMANDS } from '../constants';
import { getConfig } from '../util/config';
import { log } from '../util/logger';
import { showErrorWithOutputAction } from '../util/errorToast';

/**
 * Register check-in commands: checkin (staged only) and checkinAll.
 */
export function registerCheckinCommands(
	context: vscode.ExtensionContext,
	provider: PlasticScmProvider,
): void {
	// Check in staged files only
	context.subscriptions.push(
		vscode.commands.registerCommand(COMMANDS.checkin, async () => {
			await performCheckin(provider, false);
		}),
	);

	// Check in all pending changes
	context.subscriptions.push(
		vscode.commands.registerCommand(COMMANDS.checkinAll, async () => {
			await performCheckin(provider, true);
		}),
	);
}

const STAGE_AND_CHECKIN = 'Stage new edits and check in';
const EDITED_PREVIEW_LIMIT = 10;

/** cm checks in files as they are on disk, so ask when that is not what was staged. */
async function confirmNewerEdits(provider: PlasticScmProvider): Promise<boolean> {
	const edited = await provider.findEditedAfterStaging();
	if (edited.length === 0) return true;

	const more = edited.length > EDITED_PREVIEW_LIMIT ? `\n… and ${edited.length - EDITED_PREVIEW_LIMIT} more` : '';
	const answer = await vscode.window.showWarningMessage(
		`${edited.length} staged file(s) changed after you staged them.`,
		{
			modal: true,
			detail: `Plastic can only check in what is on disk now:\n${edited.slice(0, EDITED_PREVIEW_LIMIT).join('\n')}${more}`,
		},
		STAGE_AND_CHECKIN,
	);
	if (answer !== STAGE_AND_CHECKIN) return false;
	await provider.stage(edited);
	return true;
}

async function performCheckin(provider: PlasticScmProvider, all: boolean): Promise<void> {
	const service = provider.getService();

	// Quick check: any changes at all?
	const allChanges = provider.getAllChanges();
	if (allChanges.length === 0) {
		vscode.window.showWarningMessage('No changes to check in.');
		return;
	}

	// For staged-only mode, check if anything is staged
	if (!all && service.getStagedPaths().length === 0) {
		vscode.window.showWarningMessage('No staged changes to check in. Stage files first.');
		return;
	}

	// Get commit message
	let comment = provider.getInputBoxValue().trim();
	if (!comment) {
		comment = await vscode.window.showInputBox({
			prompt: 'Check-in comment',
			placeHolder: 'Enter a comment for this check-in',
		}) ?? '';
	}

	if (!comment) {
		vscode.window.showWarningMessage('Check-in cancelled: no comment provided.');
		return;
	}

	if (!all && !await confirmNewerEdits(provider)) return;

	try {
		await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.SourceControl,
				title: 'Checking in...',
			},
			async () => {
				const result = await service.checkin({
					comment,
					all,
					// Never add files the Changes list is hiding from the user.
					autoAddPrivate: getConfig().showPrivateFiles,
				});
				vscode.window.showInformationMessage(
					`Checked in as changeset ${result.changesetId}`,
				);
				log(`Checkin result: changeset ${result.changesetId} on branch ${result.branchName}`);

				// Clear state
				provider.clearInputBox();

				// Refresh status
				await provider.refresh();
			},
		);
	} catch (err) {
		const msg = err instanceof Error ? err.message : 'Unknown error';
		showErrorWithOutputAction(`Check-in failed: ${msg}`, err);
	}
}
