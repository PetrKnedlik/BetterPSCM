/**
 * Arguments that cmd.exe mangles must reach a real cm intact, and
 * Shelve & Switch must keep files that were changed without a checkout.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import * as vscode from 'vscode';
import { createIntegrationFixture, ensureFixturesRoot, IntegrationFixture } from './fixture';
import { setBackend } from '../../src/core/backend';
import { safeSwitchBranch } from '../../src/commands/branchSwitch';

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
