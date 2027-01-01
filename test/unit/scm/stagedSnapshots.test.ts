import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Uri, createMockMemento, scm, workspace } from '../../mocks/vscode';

vi.mock('../../../src/core/workspace', () => ({
	fetchWorkspaceStatus: vi.fn(),
	getCurrentBranch: vi.fn().mockResolvedValue('/main'),
	fetchFileContent: vi.fn(),
}));
vi.mock('../../../src/api/client', () => ({ getWorkspaceGuid: () => 'ws' }));
vi.mock('../../../src/core/backend', () => ({ getBackend: () => ({}) }));

import { fetchWorkspaceStatus } from '../../../src/core/workspace';
import { PlasticScmProvider } from '../../../src/scm/plasticScmProvider';
import { PlasticContentProvider } from '../../../src/scm/quickDiffProvider';
import type { NormalizedChange } from '../../../src/core/types';

describe('edits made after staging', () => {
	let dir: string;
	let root: string;
	let storage: string;
	let memento: ReturnType<typeof createMockMemento>;
	let provider: PlasticScmProvider;

	const write = (name: string, content: string | Buffer) => writeFileSync(join(root, name), content);
	const change = (path: string, extra: Partial<NormalizedChange> = {}): NormalizedChange =>
		({ path, changeType: 'changed', dataType: 'File', ...extra });
	const setStatus = (...changes: NormalizedChange[]) =>
		vi.mocked(fetchWorkspaceStatus).mockResolvedValue({ changes });
	const savedTexts = () => readdirSync(join(storage, 'staged'));

	function createProvider(): PlasticScmProvider {
		return new PlasticScmProvider(Uri.file(root) as any, memento, undefined, storage);
	}

	function rows(group: 'staged' | 'changes'): any[] {
		const source = scm.createSourceControl.mock.results.at(-1)!.value;
		return source.createResourceGroup.mock.results
			.map((r: any) => r.value)
			.find((g: any) => g.id === group).resourceStates;
	}
	const paths = (group: 'staged' | 'changes') =>
		rows(group).map(r => r.resourceUri.path.slice(Uri.file(root).path.length + 1));
	const stagedText = (row: any) =>
		new PlasticContentProvider(hash => (provider as any).snapshots.readText(hash))
			.provideTextDocumentContent(row.command.arguments[2].stagedUri);

	beforeEach(async () => {
		vi.clearAllMocks();
		dir = mkdtempSync(join(tmpdir(), 'bpscm-staged-'));
		root = join(dir, 'ws');
		storage = join(dir, 'storage');
		mkdirSync(root);
		memento = createMockMemento();
		write('a.gd', 'one\n');
		setStatus(change('a.gd'));
		provider = createProvider();
		await provider.refresh();
		await provider.stage(['a.gd']);
	});

	afterEach(() => {
		provider.dispose();
		rmSync(dir, { recursive: true, force: true });
	});

	it('shows a staged file only under Staged until it is edited', () => {
		expect(paths('staged')).toEqual(['a.gd']);
		expect(paths('changes')).toEqual([]);
	});

	it('shows an edited file in both groups, each with its own diff', async () => {
		write('a.gd', 'two\n');
		await provider.refresh();

		expect(paths('staged')).toEqual(['a.gd']);
		expect(paths('changes')).toEqual(['a.gd']);
		expect(rows('staged')[0].command.arguments[2].side).toBe('staged');
		expect(rows('changes')[0].command.arguments[2].side).toBe('edits');
		expect(await stagedText(rows('staged')[0])).toBe('one\n');
		expect(await stagedText(rows('changes')[0])).toBe('one\n');
	});

	it('staging again replaces the staged version', async () => {
		write('a.gd', 'two\n');
		await provider.refresh();
		await provider.stage(['a.gd']);

		expect(paths('staged')).toEqual(['a.gd']);
		expect(paths('changes')).toEqual([]);
		expect(await stagedText(rows('staged')[0])).toBe('two\n');
		expect(savedTexts()).toHaveLength(1);
	});

	it('unstaging deletes the staged version', async () => {
		write('a.gd', 'two\n');
		await provider.refresh();
		await provider.getService().unstage(['a.gd']);

		expect(paths('staged')).toEqual([]);
		expect(paths('changes')).toEqual(['a.gd']);
		expect(rows('changes')[0].command.arguments).toHaveLength(2);
		await vi.waitFor(() => expect(savedTexts()).toEqual([]));
	});

	it('deletes the staged version when the file has no changes any more', async () => {
		setStatus();
		await provider.refresh();
		expect(paths('staged')).toEqual([]);
		await vi.waitFor(() => expect(savedTexts()).toEqual([]));
	});

	it('leaves Changes when the edit is undone', async () => {
		write('a.gd', 'two\n');
		await provider.refresh();
		write('a.gd', 'one\n');
		await provider.refresh();
		expect(paths('staged')).toEqual(['a.gd']);
		expect(paths('changes')).toEqual([]);
	});

	it('shows a file deleted after staging as deleted under Changes only', async () => {
		rmSync(join(root, 'a.gd'));
		setStatus(change('a.gd', { changeType: 'locallyDeleted' }));
		await provider.refresh();
		expect(rows('staged')[0].decorations.strikeThrough).toBe(false);
		expect(rows('changes')[0].decorations.strikeThrough).toBe(true);
	});

	it('shows a file created again after its deletion was staged', async () => {
		rmSync(join(root, 'a.gd'));
		setStatus(change('a.gd', { changeType: 'locallyDeleted' }));
		await provider.refresh();
		await provider.stage(['a.gd']);
		expect(paths('changes')).toEqual([]);

		write('a.gd', 'new\n');
		setStatus(change('a.gd'));
		await provider.refresh();
		expect(rows('staged')[0].decorations.strikeThrough).toBe(true);
		expect(rows('changes')[0].command.arguments).toHaveLength(2);
	});

	it.each([
		['binary', Buffer.from([1, 0, 2]), Buffer.from([1, 0, 3])],
		['large', 'a'.repeat(5 * 1024 * 1024 + 1), 'b'.repeat(5 * 1024 * 1024 + 1)],
	])('notices edits in a %s file without saving its content', async (_kind, before, after) => {
		write('big.res', before);
		setStatus(change('big.res', { changeType: 'added' }));
		await provider.refresh();
		await provider.stage(['big.res']);
		expect(savedTexts()).toEqual([]);
		expect(paths('changes')).toEqual([]);

		write('big.res', after);
		await provider.refresh();
		expect(paths('staged')).toEqual(['big.res']);
		expect(paths('changes')).toEqual(['big.res']);
		expect(rows('changes')[0].command.arguments[2]).toEqual({ side: 'edits', stagedUri: undefined });
	});

	it('stays staged when moved, and is clean again when moved back', async () => {
		renameSync(join(root, 'a.gd'), join(root, 'b.gd'));
		setStatus(change('b.gd', { changeType: 'moved', sourcePath: 'a.gd' }));
		await provider.refresh();
		expect(paths('staged')).toEqual(['b.gd']);
		expect(paths('changes')).toEqual(['b.gd']);
		expect(await provider.findEditedAfterStaging()).toEqual(['b.gd']);

		renameSync(join(root, 'b.gd'), join(root, 'a.gd'));
		setStatus(change('a.gd'));
		await provider.refresh();
		expect(paths('staged')).toEqual(['a.gd']);
		expect(paths('changes')).toEqual([]);
	});

	it('does not stage a copy of a staged file', async () => {
		setStatus(change('copy.gd', { changeType: 'copied', sourcePath: 'a.gd' }));
		await provider.refresh();
		expect(paths('staged')).toEqual([]);
	});

	it('finds edits made while VS Code was closed', async () => {
		provider.dispose();
		write('a.gd', 'two\n');
		provider = createProvider();
		await provider.refresh();
		expect(paths('changes')).toEqual(['a.gd']);
		expect(await stagedText(rows('changes')[0])).toBe('one\n');
	});

	it('takes the current content for files staged by an older version', async () => {
		provider.dispose();
		memento = createMockMemento({ 'bpscm.stagedPaths': ['a.gd'] });
		provider = createProvider();
		await provider.refresh();
		expect(paths('changes')).toEqual([]);
		write('a.gd', 'two\n');
		await provider.refresh();
		expect(paths('changes')).toEqual(['a.gd']);
	});

	it('re-checks a staged file when another program writes it', async () => {
		const watcher = workspace.createFileSystemWatcher.mock.results.at(-1)!.value as any;
		vi.mocked(fetchWorkspaceStatus).mockClear();
		write('a.gd', 'two\n');
		watcher._change.fire(Uri.file(join(root, 'a.gd')));
		await vi.waitFor(() => expect(paths('changes')).toEqual(['a.gd']), { timeout: 3000 });
		expect(fetchWorkspaceStatus).not.toHaveBeenCalled();
	});

	it('before a check-in, finds an edit that kept the file size and time', async () => {
		const { atime, mtime } = statSync(join(root, 'a.gd'));
		write('a.gd', 'two\n');
		utimesSync(join(root, 'a.gd'), atime, mtime);
		expect(await provider.findEditedAfterStaging()).toEqual(['a.gd']);
	});

	it.runIf(process.platform === 'win32')('ignores upper and lower case in paths', async () => {
		setStatus(change('A.gd'));
		await provider.refresh();
		expect(paths('staged')).toEqual(['A.gd']);
		expect(paths('changes')).toEqual([]);
	});
});
