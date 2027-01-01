import { extname } from 'path';
import type { StatusChangeType } from './types';

/** Maximum files that can be reverted/undone in a single operation without explicit confirmation. */
export const BULK_OPERATION_THRESHOLD = 20;

/** File extensions that are critical for Unity reference integrity. */
export const UNITY_CRITICAL_EXTENSIONS = ['.meta', '.unity', '.prefab', '.asset', '.asmdef', '.asmref'];

/** Godot scenes, resources, project settings and the files that hold resource UIDs. */
export const GODOT_CRITICAL_EXTENSIONS = ['.tscn', '.scn', '.tres', '.res', '.import', '.uid', '.godot'];

const CRITICAL_EXTENSIONS = new Set([...UNITY_CRITICAL_EXTENSIONS, ...GODOT_CRITICAL_EXTENSIONS]);

/** Whether reverting the file can break references in a Unity or Godot project. */
export function isEngineCritical(filePath: string): boolean {
	return CRITICAL_EXTENSIONS.has(extname(filePath).toLowerCase());
}

const GODOT_TEXT_EXTENSIONS = new Set([
	'.gd', '.gdshader', '.gdshaderinc', '.tscn', '.escn', '.tres', '.import', '.uid',
	'.godot', '.gdextension', '.cfg', '.glsl',
]);

/** Godot formats that are always text, whatever their size. */
export function isGodotTextFile(filePath: string): boolean {
	return GODOT_TEXT_EXTENSIONS.has(extname(filePath).toLowerCase());
}

/** Files the engine keeps next to an asset: Unity `.meta`, Godot `.uid` and `.import`. */
const COMPANION_EXTENSIONS = ['.meta', '.uid', '.import'];

export function companionsOf(filePath: string): string[] {
	return COMPANION_EXTENSIONS.map(ext => filePath + ext);
}

/** Change types that represent real file modifications safe to commit.
 *  Includes checkedOut — in exclusive-checkout workspaces, modified files keep
 *  the CO status. Truly stale COs are handled by _checkinWithRetry and cleanStale.
 *  Files with any other status (private, ignored, etc.) are auto-excluded. */
export const COMMITTABLE_CHANGE_TYPES = new Set<string>([
	'added', 'changed', 'deleted', 'moved', 'replaced', 'copied', 'locallyDeleted', 'checkedOut',
]);

/** Change types that have a base revision and support inline diffing. */
export const DIFF_CHANGE_TYPES = new Set<string>([
	'changed', 'checkedOut', 'replaced', 'moved', 'copied',
]);

/**
 * Check if a change type represents a real modification safe to commit.
 */
export function isCommittableChange(changeType: string | undefined): boolean {
	return !!changeType && COMMITTABLE_CHANGE_TYPES.has(changeType);
}

/**
 * Expand a list of paths to include companion files (and vice versa).
 * Only adds companions that exist in the candidates set.
 */
export function expandMetaCompanions(paths: string[], candidates: Set<string>): string[] {
	const result = new Set(paths);
	for (const p of paths) {
		const ext = COMPANION_EXTENSIONS.find(e => p.endsWith(e));
		const related = ext ? [p.slice(0, -ext.length)] : companionsOf(p);
		for (const r of related) {
			if (candidates.has(r)) result.add(r);
		}
	}
	return [...result];
}
