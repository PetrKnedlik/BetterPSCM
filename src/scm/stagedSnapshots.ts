import { createHash } from 'crypto';
import { createReadStream } from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';
import type { NormalizedChange, StatusChangeType } from '../core/types';
import { pathKey } from '../util/path';
import { isGodotTextFile } from '../core/safety';
import { logError } from '../util/logger';

interface Memento {
	get<T>(key: string, defaultValue: T): T;
	update(key: string, value: unknown): Thenable<void>;
}

const MEMENTO_KEY = 'bpscm.stagedSnapshots';
/** Bigger files are only hashed, like binary ones. */
const MAX_TEXT_BYTES = 5 * 1024 * 1024;
/** VS Code does not open bigger documents for extensions. */
const MAX_GODOT_TEXT_BYTES = 50 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8000;
/** Stands in for the content hash of a folder. */
const FOLDER = 'folder';

interface Snapshot {
	/** Path at the time of staging. */
	path: string;
	/** SHA-256 of the content, FOLDER, or null when the file did not exist. */
	hash: string | null;
	/** Whether the content was saved, so a text diff is possible. */
	text: boolean;
	changeType?: StatusChangeType;
	/** Path in the base revision; stays the same when the file is moved. */
	origin?: string;
}

interface DiskState {
	/** File times and size. Only used to skip reading a file again. */
	stamp: string;
	hash: string | null;
}

export interface StagedState {
	/** The file on disk is no longer what was staged. */
	edited: boolean;
	/** Hash to read the staged text with; undefined for binary, large or deleted files. */
	textHash?: string;
	existedWhenStaged: boolean;
	existsNow: boolean;
	movedSince: boolean;
	changeType?: StatusChangeType;
}

/** Where the file comes from in the base revision. */
function originOf(change: NormalizedChange): string {
	return change.changeType === 'moved' && change.sourcePath ? change.sourcePath : change.path;
}

/**
 * Remembers what each staged file looked like when it was staged. Plastic has
 * no staging area, so without this an edit made after staging is invisible.
 * Text is saved in `storageDir` under its hash; the index is in the memento.
 */
export class StagedSnapshots {
	private readonly snapshots: Map<string, Snapshot>;
	private readonly disk = new Map<string, DiskState>();
	/** Runs jobs one after another, so an older read never overwrites a newer one. */
	private queue: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly memento: Memento,
		private readonly root: string,
		private readonly storageDir?: string,
	) {
		this.snapshots = new Map(Object.entries(memento.get<Record<string, Snapshot>>(MEMENTO_KEY, {})));
	}

	/** Save the current content of these files as the staged version. */
	capture(paths: string[], changes: NormalizedChange[]): Promise<void> {
		return this.enqueue(async () => {
			for (const p of paths) await this.captureOne(p);
			this.describe(changes);
			await this.persist();
		});
	}

	/** Re-read staged files that may have changed. `force` reads all of them. */
	check(paths: string[], changes: NormalizedChange[], force = false): Promise<void> {
		return this.enqueue(async () => {
			let captured = false;
			for (const p of paths) {
				// Staged by an older version, or unreadable when it was staged.
				if (!this.snapshots.has(pathKey(p))) {
					await this.captureOne(p);
					captured = true;
					continue;
				}
				try {
					await this.readDisk(p, force);
				} catch (err) {
					logError(`Could not re-check staged file ${p}`, err);
				}
			}
			if (captured) {
				this.describe(changes);
				await this.persist();
			}
		});
	}

	/** Forget every file that is not in `paths`. */
	retain(paths: Iterable<string>): void {
		const keep = new Set([...paths].map(pathKey));
		let dropped = false;
		for (const key of [...this.snapshots.keys()]) {
			if (keep.has(key)) continue;
			this.snapshots.delete(key);
			this.disk.delete(key);
			dropped = true;
		}
		if (dropped) void this.enqueue(() => this.persist());
	}

	/** Find where a staged file that left its path was moved to. */
	findMoved(stagedPath: string, changes: NormalizedChange[]): string | undefined {
		const origin = pathKey(this.snapshots.get(pathKey(stagedPath))?.origin ?? stagedPath);
		return changes.find(c => pathKey(originOf(c)) === origin)?.path;
	}

	/** Keep the snapshot of a file that was moved after staging. */
	rename(from: string, to: string): void {
		const snapshot = this.snapshots.get(pathKey(from));
		if (!snapshot) return;
		this.snapshots.delete(pathKey(from));
		this.disk.delete(pathKey(from));
		this.snapshots.set(pathKey(to), snapshot);
		void this.enqueue(() => this.persist());
	}

	getState(p: string): StagedState | undefined {
		const snapshot = this.snapshots.get(pathKey(p));
		if (!snapshot) return undefined;
		const disk = this.disk.get(pathKey(p));
		const diskHash = disk ? disk.hash : snapshot.hash;
		const movedSince = pathKey(snapshot.path) !== pathKey(p);
		return {
			edited: movedSince || diskHash !== snapshot.hash,
			textHash: snapshot.text && snapshot.hash ? snapshot.hash : undefined,
			existedWhenStaged: snapshot.hash !== null,
			existsNow: diskHash !== null,
			movedSince,
			changeType: snapshot.changeType,
		};
	}

	async readText(hash: string): Promise<string> {
		if (!this.storageDir) throw new Error('No storage for staged files');
		return new TextDecoder('utf-8').decode(await fs.readFile(path.join(this.storageDir, hash)));
	}

	private enqueue(job: () => Promise<void>): Promise<void> {
		const run = this.queue.then(job);
		this.queue = run.catch(err => logError('Staged snapshot update failed', err));
		return run;
	}

	private async captureOne(p: string): Promise<void> {
		try {
			const { hash, content } = await this.readDisk(p, true);
			let text = false;
			const isText = isGodotTextFile(p) || !content?.subarray(0, BINARY_SNIFF_BYTES).includes(0);
			if (content && this.storageDir && isText) {
				await fs.mkdir(this.storageDir, { recursive: true });
				await fs.writeFile(path.join(this.storageDir, hash!), content);
				text = true;
			} else if (isGodotTextFile(p)) {
				logError(`No staged version saved for ${p} (storage: ${this.storageDir ?? 'none'}, on disk: ${hash !== null})`);
			}
			this.snapshots.set(pathKey(p), { path: p, hash, text });
		} catch (err) {
			logError(`Could not save the staged version of ${p}`, err);
		}
	}

	/** Hash the file on disk. `content` is set when it was read in one piece. */
	private async readDisk(p: string, force: boolean): Promise<{ hash: string | null; content?: Buffer }> {
		const key = pathKey(p);
		const abs = path.resolve(this.root, p);
		let stamp = '';
		let hash: string | null;
		let content: Buffer | undefined;
		try {
			const st = await fs.stat(abs);
			stamp = `${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
			const known = this.disk.get(key);
			if (!force && known?.stamp === stamp) return { hash: known.hash };
			if (st.isDirectory()) {
				hash = FOLDER;
			} else if (st.size <= (isGodotTextFile(p) ? MAX_GODOT_TEXT_BYTES : MAX_TEXT_BYTES)) {
				content = await fs.readFile(abs);
				hash = createHash('sha256').update(content).digest('hex');
			} else {
				const sha = createHash('sha256');
				for await (const chunk of createReadStream(abs)) sha.update(chunk);
				hash = sha.digest('hex');
			}
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
			hash = null;
		}
		this.disk.set(key, { stamp, hash });
		return { hash, content };
	}

	/** Add what cm said about the files to snapshots that don't have it yet. */
	private describe(changes: NormalizedChange[]): void {
		for (const c of changes) {
			const snapshot = this.snapshots.get(pathKey(c.path));
			if (!snapshot || snapshot.changeType) continue;
			snapshot.changeType = c.changeType;
			snapshot.origin = originOf(c);
		}
	}

	/** Save the index and delete saved texts nothing points to any more. */
	private async persist(): Promise<void> {
		await this.memento.update(MEMENTO_KEY, Object.fromEntries(this.snapshots));
		if (!this.storageDir) return;
		const used = new Set([...this.snapshots.values()].map(s => s.hash));
		const saved = await fs.readdir(this.storageDir).catch(() => [] as string[]);
		for (const name of saved) {
			if (!used.has(name)) await fs.rm(path.join(this.storageDir, name), { force: true });
		}
	}
}
