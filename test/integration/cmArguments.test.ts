/**
 * Arguments that cmd.exe mangles must reach a real cm intact, and
 * Shelve & Switch must keep files that were changed without a checkout.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import * as vscode from 'vscode';
import { createIntegrationFixture, ensureFixturesRoot, IntegrationFixture } from './fixture';
import { setBackend } from '../../src/core/backend';
import { PlasticService } from '../../src/core/service';
import { InMemoryStagingStore } from '../../src/core/stagingStore';
import { safeSwitchBranch } from '../../src/commands/branchSwitch';
import { PlasticScmProvider } from '../../src/scm/plasticScmProvider';
import { createMockMemento } from '../mocks/vscode';

vi.mock('../../src/api/client', () => ({ getWorkspaceGuid: () => 'test' }));

describe('cm arguments (integration)', () => {
	let fx: IntegrationFixture;

	beforeAll(async () => { await ensureFixturesRoot(); });
	beforeEach(async () => { fx = await createIntegrationFixture(); });
	afterEach(async () => {
		if (!fx) return;
		// These tests commit files, so delete them through cm to leave no pending changes.
		await fx.backend.undoCheckout([`${fx.scratchDir}/other.txt`]).catch(() => undefined);
		await fx.rawCm(['remove', fx.scratchDir]);
		await fx.rawCm(['checkin', fx.scratchDir, '-c=clean up']);
		await fx.cleanup();
	});

	async function commit(name: string): Promise<string> {
		const path = fx.writeScratch(name, 'one\n');
		await fx.backend.addToSourceControl([path]);
		await fx.backend.checkin([path], `add ${name}`);
		return path;
	}

	it('shows the checked-in version as the base of a file restored from a shelf', async () => {
		const path = await commit('other.txt');
		await fx.rawCm(['checkout', path]);
		fx.writeScratch('other.txt', 'two\n');
		const shelved = await fx.rawCm(['shelveset', 'create', '-c=test', path]);
		const shelf = shelved.stdout.match(/sh:\d+/)?.[0];
		expect(shelf, shelved.stdout + shelved.stderr).toBeDefined();
		await fx.backend.undoCheckout([path]);
		const applied = await fx.rawCm(['shelveset', 'apply', shelf!]);
		await fx.rawCm(['shelveset', 'delete', shelf!]);

		expect(readFileSync(join(fx.workspaceRoot, path), 'utf8'), applied.stdout + applied.stderr).toBe('two\n');
		const base = await fx.backend.getFileContent(`serverpath:/${path}`);
		expect(base && Buffer.from(base).toString('utf8')).toBe('one\n');
	});

	it('notices an edit after staging, and cm checks in the file as it is on disk', async () => {
		// Long enough for cm to see a renamed and edited file as moved.
		const body = 'line\n'.repeat(50);
		const path = fx.writeScratch('a.txt', body);
		await fx.backend.addToSourceControl([path]);
		await fx.backend.checkin([path], 'add a.txt');
		setBackend(fx.backend);
		const provider = new PlasticScmProvider(vscode.Uri.file(fx.workspaceRoot), createMockMemento(), fx.context);
		try {
			fx.writeScratch('a.txt', body + 'two\n');
			await provider.refresh();
			await provider.stage([path]);
			expect(await provider.findEditedAfterStaging()).toEqual([]);

			fx.writeScratch('a.txt', body + 'three\n');
			expect(await provider.findEditedAfterStaging()).toEqual([path]);

			renameSync(join(fx.scratchDirAbs, 'a.txt'), join(fx.scratchDirAbs, 'b.txt'));
			expect(await provider.findEditedAfterStaging()).toEqual([`${fx.scratchDir}/b.txt`]);

			await provider.getService().checkin({ comment: 'edit' });
			const saved = await fx.backend.getFileContent(`serverpath:/${fx.scratchDir}/b.txt`);
			expect(Buffer.from(saved!).toString('utf8')).toBe(body + 'three\n');
			expect(provider.getService().getStagedPaths()).toEqual([]);
		} finally {
			provider.dispose();
		}
	});

	describe('files moved outside Plastic', () => {
		const service = () => new PlasticService(fx.backend, new InMemoryStagingStore(), fx.workspaceRoot, fx.context);
		const pending = async () => (await fx.backend.getStatus(true)).changes.filter(c => c.path.startsWith(fx.scratchDir));
		const abs = (name: string) => join(fx.scratchDirAbs, name);

		it('checks in only the staged move, into a new folder, with its history', async () => {
			const from = await commit('a.txt');
			const other = await commit('other.txt');
			mkdirSync(abs('new'));
			renameSync(abs('a.txt'), abs('new/a.txt'));
			renameSync(abs('other.txt'), abs('new/other.txt'));
			fx.writeScratch('new/private.txt', 'p\n');
			expect(await pending()).toContainEqual(expect.objectContaining({
				path: `${fx.scratchDir}/new/a.txt`, sourcePath: from, changeType: 'moved',
			}));

			const svc = service();
			await svc.stage([`${fx.scratchDir}/new`, `${fx.scratchDir}/new/a.txt`]);
			const result = await svc.checkin({ comment: 'move' });

			expect(result.autoExcluded).toEqual([]);
			expect((await pending()).map(c => [c.path, c.sourcePath])).toEqual(expect.arrayContaining([
				[`${fx.scratchDir}/new/other.txt`, other],
				[`${fx.scratchDir}/new/private.txt`, undefined],
			]));
			expect(await pending()).toHaveLength(2);
			expect((await fx.backend.getFileHistory(`${fx.scratchDir}/new/a.txt`)).length).toBeGreaterThan(1);
			await fx.backend.undoCheckout([`${fx.scratchDir}/new/other.txt`]);
		});

		it('keeps files moved out of a deleted folder when both are checked in', async () => {
			mkdirSync(abs('sub'));
			fx.writeScratch('sub/a.txt', 'one\n');
			await fx.rawCm(['add', '-R', `${fx.scratchDir}/sub`]);
			await fx.backend.checkin([`${fx.scratchDir}/sub/a.txt`], 'add');
			renameSync(abs('sub/a.txt'), abs('a.txt'));
			rmdirSync(abs('sub'));

			const svc = service();
			await svc.stage((await pending()).map(c => c.path));
			await svc.checkin({ comment: 'move out' });

			expect(await pending()).toEqual([]);
			expect((await fx.backend.getFileHistory(`${fx.scratchDir}/a.txt`)).length).toBeGreaterThan(1);
		});

		it('Check In All includes a renamed folder', async () => {
			mkdirSync(abs('sub'));
			for (const n of ['a', 'b', 'c']) fx.writeScratch(`sub/${n}.txt`, `file ${n}\n1\n2\n3\n4\n5\n`);
			await fx.rawCm(['add', '-R', `${fx.scratchDir}/sub`]);
			await fx.backend.checkin(['a', 'b', 'c'].map(n => `${fx.scratchDir}/sub/${n}.txt`), 'add');
			renameSync(abs('sub'), abs('renamed'));
			fx.writeScratch('renamed/a.txt', 'file a\n1\n2\n3\n4\n5\nmore\n');
			expect(await pending()).toContainEqual(expect.objectContaining({
				path: `${fx.scratchDir}/renamed`, sourcePath: `${fx.scratchDir}/sub`, dataType: 'Directory',
			}));

			await service().checkin({ comment: 'rename', all: true });

			expect(await pending()).toEqual([]);
		});
	});

	it.each([
		['line break', 'first line\nsecond line'],
		['percent', 'fix 100%PATH% ok'],
		['quotes and ampersand', 'say "a & b" now'],
	])('checks in only the given file, with the full comment: %s', async (_name, comment) => {
		const staged = await commit('staged.txt');
		const other = await commit('other.txt');
		expect((await fx.rawCm(['checkout', staged, other])).exitCode).toBe(0);
		fx.writeScratch('staged.txt', 'two\n');
		fx.writeScratch('other.txt', 'two\n');

		await fx.backend.checkin([staged], comment).catch(() => undefined);

		const pending = (await fx.backend.getStatus(true)).changes.map(c => c.path);
		expect(pending).toContain(other);
		expect(pending).not.toContain(staged);
		const newest = (await fx.backend.listChangesets()).sort((a, b) => b.id - a.id)[0];
		expect(newest.comment?.replace(/\r\n/g, '\n')).toBe(comment);
	});

	it('handles cmd metacharacters in file names', async () => {
		const path = await commit('a&b^c.txt');
		expect((await fx.backend.getStatus(true)).changes.map(c => c.path)).not.toContain(path);
	});

	it('Shelve & Switch keeps a file changed without a checkout', async () => {
		const path = await commit('shelved.txt');
		const abs = join(fx.workspaceRoot, path);
		const home = (await fx.backend.getCurrentBranch())!;
		const target = `${home}/shelve-${Date.now()}`;
		await fx.backend.createBranch(target);
		writeFileSync(abs, 'precious\n');

		setBackend(fx.backend);
		const win = vscode.window as any;
		win.showQuickPick = vi.fn().mockResolvedValue({ id: 'Shelve & Switch' });
		win.showInformationMessage = vi.fn();
		win.showErrorMessage = vi.fn().mockResolvedValue(undefined);
		win.withProgress = vi.fn((_o: unknown, task: Function) =>
			task({ report: vi.fn() }, { onCancellationRequested: () => ({ dispose: vi.fn() }) }));
		const poller = { pausePolling: vi.fn(), resumePolling: vi.fn(), getContext: () => fx.context };
		try {
			expect(await safeSwitchBranch(target, poller)).toBe('switched');
			expect(await fx.backend.getCurrentBranch()).toBe(target);
			expect(readFileSync(abs, 'utf8')).toBe('one\n');

			const ids = (await fx.rawCm(['find', 'shelve', '--format={shelveid}', '--nototal'])).stdout;
			const newest = Math.max(...ids.trim().split(/\s+/).map(Number));
			expect((await fx.rawCm(['shelveset', 'apply', `sh:${newest}`])).exitCode).toBe(0);
			expect(readFileSync(abs, 'utf8')).toBe('precious\n');
		} finally {
			await fx.backend.undoCheckout([path]).catch(() => undefined);
			await fx.backend.switchBranch(home);
		}
	});
});
