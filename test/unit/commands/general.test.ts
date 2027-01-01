import { describe, it, expect, vi, beforeEach } from 'vitest';
import { window, commands, Uri } from '../../mocks/vscode';

vi.mock('../../../src/util/uri', () => ({
	buildPlasticUri: vi.fn((ws: string, rev: string, path: string) =>
		Uri.from({ scheme: 'plastic', authority: ws, path: `/${path}`, query: rev }),
	),
}));

vi.mock('../../../src/api/client', () => ({
	getWorkspaceGuid: vi.fn(() => 'ws-guid-123'),
}));

vi.mock('../../../src/util/logger', () => ({
	logError: vi.fn(),
}));

import { registerGeneralCommands } from '../../../src/commands/general';
import type { NormalizedChange } from '../../../src/core/types';
import { COMMANDS } from '../../../src/constants';

describe('openChange command', () => {
	let registeredHandlers: Record<string, Function>;

	beforeEach(() => {
		vi.clearAllMocks();
		registeredHandlers = {};

		// showTextDocument is not on the shared mock — add it per-test
		(window as any).showTextDocument = vi.fn();

		commands.registerCommand.mockImplementation((cmd: string, handler: Function) => {
			registeredHandlers[cmd] = handler;
			return { dispose: vi.fn() };
		});

		const mockProvider = {
			refresh: vi.fn().mockResolvedValue(undefined),
		};

		registerGeneralCommands(
			{ subscriptions: { push: vi.fn() } } as any,
			mockProvider as any,
		);
	});

	it('opens file directly for added files', async () => {
		const uri = Uri.file('/workspace/newFile.ts');
		const change: NormalizedChange = {
			path: 'newFile.ts',
			changeType: 'added',
			dataType: 'File',
		};

		await registeredHandlers[COMMANDS.openChange](uri, change);
		expect(window.showTextDocument).toHaveBeenCalledWith(uri);
		expect(commands.executeCommand).not.toHaveBeenCalled();
	});

	describe('files with a saved staged version', () => {
		const uri = Uri.file('/workspace/a.gd');
		const stagedUri = Uri.from({ scheme: 'plastic', authority: 'ws', path: '/a.gd', query: 'staged:abc' });
		const change: NormalizedChange = { path: 'a.gd', changeType: 'changed', dataType: 'File' };
		const diffSides = () => {
			const call = commands.executeCommand.mock.calls.find(c => c[0] === 'vscode.diff')!;
			return [call[1].query || call[1].path, call[2].query || call[2].path, call[3]];
		};

		it('diffs the base with the staged version for a staged row', async () => {
			await registeredHandlers[COMMANDS.openChange](uri, change, { side: 'staged', stagedUri });
			expect(diffSides()).toEqual(['serverpath:/a.gd', 'staged:abc', 'a.gd (Base ↔ Staged)']);
		});

		it('diffs the staged version with the disk for newer edits, also from the context menu', async () => {
			const state = { resourceUri: uri, command: { arguments: [uri, change, { side: 'edits', stagedUri }] } };
			await registeredHandlers[COMMANDS.openChange](state);
			expect(diffSides()).toEqual(['staged:abc', '/workspace/a.gd', 'a.gd (Staged ↔ Working)']);
		});

		it('says why there is no diff for binary files', async () => {
			await registeredHandlers[COMMANDS.openChange](Uri.file('/workspace/a.png'), { ...change, path: 'a.png' }, { side: 'edits' });
			expect(window.showInformationMessage).toHaveBeenCalledWith(expect.stringContaining('binary or large'));
			expect(commands.executeCommand).not.toHaveBeenCalled();
		});

		it('falls back to the base diff when a Godot text file has no staged version', async () => {
			await registeredHandlers[COMMANDS.openChange](uri, change, { side: 'edits' });
			expect(window.showInformationMessage).not.toHaveBeenCalledWith(expect.stringContaining('binary'));
			expect(diffSides()).toEqual(['serverpath:/a.gd', '/workspace/a.gd', 'a.gd (Base ↔ Working)']);
		});
	});

	it('opens file directly for private files', async () => {
		const uri = Uri.file('/workspace/untracked.ts');
		const change: NormalizedChange = {
			path: 'untracked.ts',
			changeType: 'private',
			dataType: 'File',
		};

		await registeredHandlers[COMMANDS.openChange](uri, change);
		expect(window.showTextDocument).toHaveBeenCalledWith(uri);
	});

	it('opens diff for changed files with revisionGuid', async () => {
		const uri = Uri.file('/workspace/src/modified.ts');
		const change: NormalizedChange = {
			path: 'src/modified.ts',
			changeType: 'changed',
			dataType: 'File',
			revisionGuid: 'rev-abc-123',
		};

		await registeredHandlers[COMMANDS.openChange](uri, change);
		expect(commands.executeCommand).toHaveBeenCalledWith(
			'vscode.diff',
			expect.objectContaining({ scheme: 'plastic' }),
			uri,
			expect.stringContaining('modified.ts'),
		);
	});

	it('opens diff for changed files without revisionGuid (CLI fallback)', async () => {
		const uri = Uri.file('/workspace/src/modified.ts');
		const change: NormalizedChange = {
			path: 'src/modified.ts',
			changeType: 'changed',
			dataType: 'File',
		};

		await registeredHandlers[COMMANDS.openChange](uri, change);
		expect(commands.executeCommand).toHaveBeenCalledWith(
			'vscode.diff',
			expect.objectContaining({ scheme: 'plastic' }),
			uri,
			expect.stringContaining('modified.ts'),
		);
	});

	it('opens diff for checkedOut files', async () => {
		const uri = Uri.file('/workspace/src/checkout.ts');
		const change: NormalizedChange = {
			path: 'src/checkout.ts',
			changeType: 'checkedOut',
			dataType: 'File',
		};

		await registeredHandlers[COMMANDS.openChange](uri, change);
		expect(commands.executeCommand).toHaveBeenCalledWith(
			'vscode.diff',
			expect.anything(),
			uri,
			expect.any(String),
		);
	});

	it('falls back to opening file when no change metadata', async () => {
		const uri = Uri.file('/workspace/src/file.ts');
		await registeredHandlers[COMMANDS.openChange](uri);
		expect(window.showTextDocument).toHaveBeenCalledWith(uri);
	});
});
