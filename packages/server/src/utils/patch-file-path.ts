import path from "node:path";

// Characters that could break out of a shell string or alter its meaning.
// Brackets, parentheses and braces stay allowed (e.g. Next.js `[id]`, `(group)`)
// because paths are always shell-quoted before use.
const FORBIDDEN_PATCH_PATH_CHARS = /[$`"'\\;&|<>*?!]/;

const hasControlCharacter = (value: string) =>
	Array.from(value).some((char) => {
		const code = char.charCodeAt(0);
		return code < 0x20 || code === 0x7f;
	});

export const PATCH_FILE_PATH_ERROR =
	"File path must be a relative path inside the repository without '..' segments or shell metacharacters";

export const isSafePatchFilePath = (filePath: string): boolean => {
	if (typeof filePath !== "string" || filePath.length === 0) return false;
	if (filePath.length > 4096) return false;
	if (FORBIDDEN_PATCH_PATH_CHARS.test(filePath)) return false;
	if (hasControlCharacter(filePath)) return false;
	if (filePath.startsWith("/") || filePath.startsWith("~")) return false;
	const segments = filePath.split("/");
	if (segments.some((s) => s === "" || s === "." || s === "..")) return false;
	return true;
};

/**
 * Resolves a patch file path against `baseDir`, throwing if it is unsafe or
 * escapes `baseDir`.
 */
export const resolvePatchFilePath = (baseDir: string, filePath: string) => {
	if (!isSafePatchFilePath(filePath)) {
		throw new Error(`Invalid patch file path: ${JSON.stringify(filePath)}`);
	}
	const base = path.posix.resolve(baseDir);
	const resolved = path.posix.resolve(base, filePath);
	if (!resolved.startsWith(`${base}/`)) {
		throw new Error(`Invalid patch file path: ${JSON.stringify(filePath)}`);
	}
	return resolved;
};
