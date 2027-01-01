import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Uri, workspace } from '../../mocks/vscode';
import { getWorkspaceRootUri, toWorkspacePath } from '../../../src/util/workspaceRoot';

describe('workspace root when a subfolder is open', () => {
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'bpscm-root-'));
		mkdirSync(join(root, '.plastic'));
		writeFileSync(join(root, '.plastic', 'plastic.workspace'), '');
		mkdirSync(join(root, 'game'));
		workspace.workspaceFolders = [{ uri: Uri.file(join(root, 'game')) }];
	});

	afterEach(() => {
		workspace.workspaceFolders = undefined;
		rmSync(root, { recursive: true, force: true });
	});

	it('uses the Plastic root, not the opened folder', () => {
		expect(getWorkspaceRootUri()!.fsPath).toBe(root);
	});

	it('makes paths relative to the Plastic root', () => {
		const at = (...p: string[]) => toWorkspacePath(Uri.file(join(root, ...p)) as any);
		expect(at('game', 'a.gd')).toBe('game/a.gd');
		expect(at('docs', 'b.md')).toBe('docs/b.md');
		expect(at('..', 'c.md')).toBe(join(root, '..', 'c.md'));
	});
});
