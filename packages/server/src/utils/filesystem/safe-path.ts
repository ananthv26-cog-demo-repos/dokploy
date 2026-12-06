import path from "node:path";

// Only characters that are never interpreted by a POSIX shell.
const SAFE_PATH_CHARS = /^[A-Za-z0-9._\-/@+]+$/;
const SAFE_PATH_SEGMENT = /^[A-Za-z0-9._-]+$/;

export class UnsafePathError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "UnsafePathError";
	}
}

const hasTraversalSegment = (value: string) =>
	value.split(/[\\/]+/).some((segment) => segment === "..");

/**
 * True when `value` is a relative path made only of shell-safe characters,
 * with no `..` segments (e.g. `config/app.yml`).
 */
export const isSafeRelativePath = (value: string) =>
	value.length > 0 &&
	SAFE_PATH_CHARS.test(value) &&
	!path.isAbsolute(value) &&
	!hasTraversalSegment(value);

/** True when `value` is a single shell-safe path segment (e.g. `certificate-abc123`). */
export const isSafePathSegment = (value: string) =>
	SAFE_PATH_SEGMENT.test(value) && value !== "." && value !== "..";

/**
 * Resolves `userPath` under `baseDir` and returns the absolute result.
 * Throws if the path contains shell metacharacters or `..` segments, is
 * absolute (unless `allowAbsolute` and it already lies under `baseDir`),
 * or resolves outside `baseDir`.
 */
export const resolveSafePath = (
	baseDir: string,
	userPath: string,
	{ allowAbsolute = false }: { allowAbsolute?: boolean } = {},
) => {
	if (!userPath || !SAFE_PATH_CHARS.test(userPath)) {
		throw new UnsafePathError(`Invalid path: ${JSON.stringify(userPath)}`);
	}
	if (hasTraversalSegment(userPath)) {
		throw new UnsafePathError("Invalid path: '..' segments are not allowed");
	}
	if (path.isAbsolute(userPath) && !allowAbsolute) {
		throw new UnsafePathError("Invalid path: absolute paths are not allowed");
	}

	const base = path.resolve(baseDir);
	const resolved = path.resolve(base, userPath);
	if (!resolved.startsWith(`${base}${path.sep}`)) {
		throw new UnsafePathError(
			`Invalid path: ${JSON.stringify(userPath)} is outside ${base}`,
		);
	}
	return resolved;
};
