import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Uri, commands, window } from '../../mocks/vscode';
import { isNewerVersion, updateFromGitHub } from '../../../src/util/selfUpdate';

describe('updateFromGitHub', () => {
	let dir: string;
	let installed: string | undefined;
	const run = (version: string) => updateFromGitHub({
		extensionMode: 1,
		extension: { packageJSON: { version } },
		globalStorageUri: Uri.file(dir),
	} as any);

	beforeEach(() => {
		vi.clearAllMocks();
		dir = mkdtempSync(join(tmpdir(), 'bpscm-update-'));
		installed = undefined;
		commands.executeCommand.mockImplementation(async (_cmd: string, uri?: Uri) => {
			if (uri) installed = readFileSync(uri.fsPath, 'utf8');
		});
		vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('api.github.com')
			? Response.json({ tag_name: 'v0.7.410', assets: [{ name: 'b.vsix', browser_download_url: 'https://x/b.vsix' }] })
			: new Response('vsix bytes')));
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		commands.executeCommand.mockReset();
		rmSync(dir, { recursive: true, force: true });
	});

	it('compares version parts as numbers', () => {
		expect(isNewerVersion('0.7.1000', '0.7.999')).toBe(true);
		expect(isNewerVersion('0.7.9', '0.7.10')).toBe(false);
		expect(isNewerVersion('0.7.9', '0.7.9')).toBe(false);
	});

	it('installs a newer release, deletes the download and offers a reload', async () => {
		await run('0.7.409');
		expect(installed).toBe('vsix bytes');
		expect(existsSync(dir) && readdirSync(dir)).toEqual([]);
		expect(window.showInformationMessage).toHaveBeenCalledWith(expect.stringContaining('0.7.410'), 'Reload Window');
	});

	it('does nothing when up to date', async () => {
		await run('0.7.410');
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(installed).toBeUndefined();
	});

	it('does not throw when GitHub cannot be reached', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
		await expect(run('0.7.409')).resolves.toBeUndefined();
	});
});
