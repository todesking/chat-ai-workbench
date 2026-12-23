import { randomUUID } from "node:crypto";
import {
	chmodSync,
	closeSync,
	fsyncSync,
	openSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

export function isErrnoException(
	error: unknown,
): error is NodeJS.ErrnoException {
	return error instanceof Error && "code" in error;
}

function resolveTarget(path: string): string {
	try {
		return realpathSync(path);
	} catch (error) {
		if (isErrnoException(error) && error.code === "ENOENT") return path;
		throw error;
	}
}

function existingMode(path: string): number | undefined {
	try {
		return statSync(path).mode & 0o777;
	} catch (error) {
		if (isErrnoException(error) && error.code === "ENOENT") return undefined;
		throw error;
	}
}

// Writes to a temporary file in the same directory and renames it over the
// target. Symlinks are followed so that the link itself is preserved.
export function writeFileAtomic(
	path: string,
	data: string,
	options: { mode?: number } = {},
): void {
	const target = resolveTarget(path);
	const mode = options.mode ?? existingMode(target);
	const tmp = join(
		dirname(target),
		`.${basename(target)}.${process.pid}.${randomUUID()}.tmp`,
	);
	let fd: number | undefined;
	try {
		fd = openSync(tmp, "wx", mode ?? 0o666);
		writeFileSync(fd, data);
		fsyncSync(fd);
		closeSync(fd);
		fd = undefined;
		if (mode !== undefined) chmodSync(tmp, mode);
		renameSync(tmp, target);
	} catch (error) {
		if (fd !== undefined) closeSync(fd);
		rmSync(tmp, { force: true });
		throw error;
	}
}
