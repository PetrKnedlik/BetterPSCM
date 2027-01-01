import * as vscode from 'vscode';
import * as fs from 'fs/promises';
import * as path from 'path';
import { log, logError } from './logger';

const LATEST_RELEASE_URL = 'https://api.github.com/repos/PetrKnedlik/BetterPSCM/releases/latest';

interface Release {
	tag_name: string;
	assets: Array<{ name: string; browser_download_url: string }>;
}

export function isNewerVersion(candidate: string, current: string): boolean {
	return candidate.localeCompare(current, 'en', { numeric: true }) > 0;
}

/** Install the newest GitHub release if it is newer than the running version. Never throws. */
export async function updateFromGitHub(context: vscode.ExtensionContext): Promise<void> {
	if (context.extensionMode !== vscode.ExtensionMode.Production) return;
	try {
		const response = await fetch(LATEST_RELEASE_URL, { signal: AbortSignal.timeout(15_000) });
		if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
		const release = await response.json() as Release;
		const version = release.tag_name.replace(/^v/, '');
		if (!/^\d+\.\d+\.\d+$/.test(version) || !isNewerVersion(version, context.extension.packageJSON.version)) return;
		const asset = release.assets.find(a => a.name.endsWith('.vsix'));
		if (!asset) return;

		log(`Updating to ${version}...`);
		const download = await fetch(asset.browser_download_url, { signal: AbortSignal.timeout(120_000) });
		if (!download.ok) throw new Error(`Download answered ${download.status}`);
		const dir = context.globalStorageUri.fsPath;
		await fs.mkdir(dir, { recursive: true });
		// Each window has its own process, so two windows never write the same file.
		const file = path.join(dir, `update-${process.pid}.vsix`);
		try {
			await fs.writeFile(file, Buffer.from(await download.arrayBuffer()));
			await vscode.commands.executeCommand('workbench.extensions.installExtension', vscode.Uri.file(file));
		} finally {
			await fs.rm(file, { force: true });
		}
		log(`Updated to ${version}. Active after a window reload.`);

		const action = await vscode.window.showInformationMessage(
			`BetterPSCM was updated to ${version}. Reload the window to use it.`, 'Reload Window',
		);
		if (action) await vscode.commands.executeCommand('workbench.action.reloadWindow');
	} catch (err) {
		logError('Update check failed', err);
	}
}
