import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as vscode from 'vscode';

vi.mock('../../../src/core/workspace', () => ({
	switchBranch: vi.fn(),
	fetchWorkspaceStatus: vi.fn(),
	checkinFiles: vi.fn(),
	undoCheckout: vi.fn(),
}));
vi.mock('../../../src/core/cmCli', () => ({
	execCmWithContext: vi.fn(),
	killActiveChildren: vi.fn(),
}));
vi.mock('../../../src/util/errorToast', () => ({ showErrorWithOutputAction: vi.fn() }));
vi.mock('../../../src/util/logger', () => ({ log: vi.fn(), logError: vi.fn() }));

import { safeSwitchBranch } from '../../../src/commands/branchSwitch';
import { fetchWorkspaceStatus, switchBranch, undoCheckout } from '../../../src/core/workspace';
import { execCmWithContext } from '../../../src/core/cmCli';
import { showErrorWithOutputAction } from '../../../src/util/errorToast';

const ctx = { workspaceRoot: 'C:\\wk', cmPath: 'cm' };
const poller = { pausePolling: vi.fn(), resumePolling: vi.fn(), getContext: () => ctx };

describe('safeSwitchBranch — Shelve & Switch', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(fetchWorkspaceStatus).mockResolvedValue({
			changes: [{ path: 'a.txt', changeType: 'changed', dataType: 'File' }],
		} as any);
		(vscode.window as any).showQuickPick = vi.fn().mockResolvedValue({ id: 'Shelve & Switch' });
		(vscode.window as any).showInformationMessage = vi.fn();
		(vscode.window as any).withProgress = vi.fn((_o: unknown, task: Function) =>
			task({ report: vi.fn() }, { onCancellationRequested: vi.fn() }));
	});

	it('shelves with --all inside the workspace before undoing', async () => {
		vi.mocked(execCmWithContext).mockResolvedValue({ stdout: "Created shelve sh:3@r@local (mount:'/')", stderr: '', exitCode: 0 });
		await safeSwitchBranch('/main/x', poller);
		const [usedCtx, args] = vi.mocked(execCmWithContext).mock.calls[0];
		expect(usedCtx).toBe(ctx);
		expect(args.slice(0, 3)).toEqual(['shelveset', 'create', '--all']);
		expect(undoCheckout).toHaveBeenCalledWith(['a.txt']);
		expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(expect.stringContaining('apply sh:3'));
	});

	it('keeps the changes and does not switch when shelving fails', async () => {
		vi.mocked(execCmWithContext).mockResolvedValue({ stdout: '', stderr: 'boom', exitCode: 1 });
		expect(await safeSwitchBranch('/main/x', poller)).toBe('failed');
		expect(undoCheckout).not.toHaveBeenCalled();
		expect(switchBranch).not.toHaveBeenCalled();
	});

	it('names the saved shelf when undoing local changes fails', async () => {
		vi.mocked(execCmWithContext).mockResolvedValue({ stdout: "Created shelve sh:3@r@local (mount:'/')", stderr: '', exitCode: 0 });
		vi.mocked(undoCheckout).mockRejectedValueOnce(new Error('boom'));
		expect(await safeSwitchBranch('/main/x', poller)).toBe('failed');
		expect(switchBranch).not.toHaveBeenCalled();
		expect(showErrorWithOutputAction).toHaveBeenCalledWith('Saved as sh:3, but undoing local changes failed: boom', expect.any(Error));
	});
});
