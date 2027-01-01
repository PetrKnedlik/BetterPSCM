import { describe, it, expect, vi, beforeEach } from 'vitest';
import { window, commands } from '../../mocks/vscode';

import { registerCheckinCommands } from '../../../src/commands/checkin';
import { COMMANDS } from '../../../src/constants';
import * as config from '../../../src/util/config';
import { getConfig } from '../../../src/util/config';

function createMockProvider(options: {
	changes?: Array<{ path: string; changeType: string; dataType: string }>;
	stagedPaths?: string[];
	inputBoxValue?: string;
	editedAfterStaging?: string[];
} = {}) {
	const changes = options.changes ?? [];
	const stagedPaths = options.stagedPaths ?? [];

	const mockCheckin = vi.fn().mockResolvedValue({ changesetId: 1, branchName: '/main', autoExcluded: [], autoAdded: [] });

	return {
		getAllChanges: () => changes,
		getService: () => ({
			getStagedPaths: () => stagedPaths,
			checkin: mockCheckin,
		}),
		getInputBoxValue: () => options.inputBoxValue ?? '',
		clearInputBox: vi.fn(),
		refresh: vi.fn().mockResolvedValue(undefined),
		findEditedAfterStaging: vi.fn().mockResolvedValue(options.editedAfterStaging ?? []),
		stage: vi.fn().mockResolvedValue(undefined),
		_mockCheckin: mockCheckin,
	};
}

describe('checkin commands', () => {
	let registeredHandlers: Record<string, Function>;
	let provider: ReturnType<typeof createMockProvider>;

	beforeEach(() => {
		vi.clearAllMocks();
		registeredHandlers = {};

		commands.registerCommand.mockImplementation((cmd: string, handler: Function) => {
			registeredHandlers[cmd] = handler;
			return { dispose: vi.fn() };
		});

		provider = createMockProvider({
			changes: [
				{ path: '/a.ts', changeType: 'changed', dataType: 'File' },
				{ path: '/b.ts', changeType: 'added', dataType: 'File' },
			],
			stagedPaths: ['/a.ts'],
			inputBoxValue: 'fix bug',
		});

		registerCheckinCommands({ subscriptions: { push: vi.fn() } } as any, provider as any);
	});

	it('registers checkin and checkinAll commands', () => {
		expect(registeredHandlers[COMMANDS.checkin]).toBeDefined();
		expect(registeredHandlers[COMMANDS.checkinAll]).toBeDefined();
	});

	it('checkin uses staged files only', async () => {
		await registeredHandlers[COMMANDS.checkin]();

		expect(provider._mockCheckin).toHaveBeenCalledWith({ comment: 'fix bug', all: false, autoAddPrivate: true });
	});

	describe('when a staged file has newer edits', () => {
		beforeEach(() => provider.findEditedAfterStaging.mockResolvedValue(['/a.ts']));

		it('asks, and stages the new edits before the check-in', async () => {
			window.showWarningMessage.mockResolvedValueOnce('Stage new edits and check in');
			await registeredHandlers[COMMANDS.checkin]();

			expect(window.showWarningMessage).toHaveBeenCalledWith(
				expect.stringContaining('1 staged file(s) changed'),
				{ modal: true, detail: expect.stringContaining('/a.ts') },
				'Stage new edits and check in',
			);
			expect(provider.stage).toHaveBeenCalledWith(['/a.ts']);
			expect(provider.stage.mock.invocationCallOrder[0])
				.toBeLessThan(provider._mockCheckin.mock.invocationCallOrder[0]);
		});

		it('checks in nothing on Cancel', async () => {
			window.showWarningMessage.mockResolvedValueOnce(undefined);
			await registeredHandlers[COMMANDS.checkin]();

			expect(provider.stage).not.toHaveBeenCalled();
			expect(provider._mockCheckin).not.toHaveBeenCalled();
			expect(provider.clearInputBox).not.toHaveBeenCalled();
		});

		it('Check In All does not ask, because it takes everything', async () => {
			await registeredHandlers[COMMANDS.checkinAll]();
			expect(window.showWarningMessage).not.toHaveBeenCalled();
			expect(provider._mockCheckin).toHaveBeenCalled();
		});
	});

	it('checkinAll uses all files', async () => {
		await registeredHandlers[COMMANDS.checkinAll]();

		expect(provider._mockCheckin).toHaveBeenCalledWith({ comment: 'fix bug', all: true, autoAddPrivate: true });
	});

	it('checkinAll leaves private files out when the list hides them', async () => {
		const real = getConfig();
		const spy = vi.spyOn(config, 'getConfig').mockReturnValue({ ...real, showPrivateFiles: false });
		await registeredHandlers[COMMANDS.checkinAll]();
		spy.mockRestore();

		expect(provider._mockCheckin).toHaveBeenCalledWith({ comment: 'fix bug', all: true, autoAddPrivate: false });
	});

	it('shows warning when no staged files', async () => {
		// Re-register with empty staging
		registeredHandlers = {};
		commands.registerCommand.mockImplementation((cmd: string, handler: Function) => {
			registeredHandlers[cmd] = handler;
			return { dispose: vi.fn() };
		});

		const emptyProvider = createMockProvider({
			changes: [{ path: '/a.ts', changeType: 'changed', dataType: 'File' }],
			stagedPaths: [],
		});
		registerCheckinCommands({ subscriptions: { push: vi.fn() } } as any, emptyProvider as any);

		await registeredHandlers[COMMANDS.checkin]();
		expect(window.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining('No staged'));
	});

	it('shows error on checkin failure', async () => {
		provider._mockCheckin.mockRejectedValue(new Error('cm checkin failed'));

		await registeredHandlers[COMMANDS.checkin]();
		// P11 (0.5.3): error toasts now include a "View Output" follow-up.
		expect(window.showErrorMessage).toHaveBeenCalledWith(
			expect.stringContaining('Check-in failed'),
			'View Output',
		);
	});
});
