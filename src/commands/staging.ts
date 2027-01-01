import * as vscode from 'vscode';
import type { PlasticScmProvider } from '../scm/plasticScmProvider';
import { COMMANDS } from '../constants';
import { getConfig } from '../util/config';
import { toWorkspacePath } from '../util/workspaceRoot';
import { expandMetaCompanions } from '../core/safety';

/**
 * Register staging commands: stage, unstage, stageAll, unstageAll.
 */
export function registerStagingCommands(
	context: vscode.ExtensionContext,
	provider: PlasticScmProvider,
): void {
	context.subscriptions.push(
		vscode.commands.registerCommand(COMMANDS.stage, async (...resourceStates: vscode.SourceControlResourceState[]) => {
			const paths = extractPaths(resourceStates);
			if (paths.length > 0) {
				const allChangePaths = new Set(provider.getAllChanges().map(c => c.path));
				await provider.stage(expandMetaCompanions(paths, allChangePaths));
			}
		}),
	);

	context.subscriptions.push(
		vscode.commands.registerCommand(COMMANDS.unstage, async (...resourceStates: vscode.SourceControlResourceState[]) => {
			const paths = extractPaths(resourceStates);
			if (paths.length > 0) {
				const service = provider.getService();
				const allChangePaths = new Set(provider.getAllChanges().map(c => c.path));
				await service.unstage(expandMetaCompanions(paths, allChangePaths));
			}
		}),
	);

	context.subscriptions.push(
		vscode.commands.registerCommand(COMMANDS.stageAll, async () => {
			await provider.stageAll(getConfig().showPrivateFiles);
		}),
	);

	context.subscriptions.push(
		vscode.commands.registerCommand(COMMANDS.unstageAll, async () => {
			const service = provider.getService();
			await service.unstageAll();
		}),
	);
}

/**
 * Extract workspace-relative paths from resource states.
 * The SCM API may pass resource states as individual args or as an array.
 */
function extractPaths(args: unknown[]): string[] {
	const paths: string[] = [];

	for (const arg of args) {
		if (Array.isArray(arg)) {
			for (const item of arg) {
				const p = getPathFromResourceState(item);
				if (p) paths.push(p);
			}
		} else {
			const p = getPathFromResourceState(arg);
			if (p) paths.push(p);
		}
	}

	return paths;
}

function getPathFromResourceState(state: unknown): string | undefined {
	if (state && typeof state === 'object' && 'resourceUri' in state) {
		return toWorkspacePath((state as vscode.SourceControlResourceState).resourceUri);
	}
	return undefined;
}
