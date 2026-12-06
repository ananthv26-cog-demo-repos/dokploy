import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveBetterAuthSecret } from "@dokploy/server/lib/auth-secret";
import { afterEach, describe, expect, it } from "vitest";

const LEGACY_PUBLIC_SECRET = "better-auth-secret-123456789";

describe("resolveBetterAuthSecret", () => {
	let tempDir: string | undefined;

	afterEach(() => {
		if (tempDir) {
			rmSync(tempDir, { recursive: true, force: true });
			tempDir = undefined;
		}
	});

	it("uses BETTER_AUTH_SECRET when set", () => {
		expect(
			resolveBetterAuthSecret({
				NODE_ENV: "production",
				BETTER_AUTH_SECRET: "configured-secret",
			}),
		).toBe("configured-secret");
	});

	it("reads BETTER_AUTH_SECRET_FILE when set", () => {
		tempDir = mkdtempSync(join(tmpdir(), "auth-secret-"));
		const file = join(tempDir, "better_auth_secret");
		writeFileSync(file, "file-secret\n");

		expect(
			resolveBetterAuthSecret({
				NODE_ENV: "production",
				BETTER_AUTH_SECRET_FILE: file,
			}),
		).toBe("file-secret");
	});

	it("refuses to start in production without a configured secret", () => {
		expect(() => resolveBetterAuthSecret({ NODE_ENV: "production" })).toThrow(
			/BETTER_AUTH_SECRET is not set/,
		);
	});

	it.each([undefined, "", "staging"])(
		"refuses to fall back when NODE_ENV is %j",
		(nodeEnv) => {
			expect(() => resolveBetterAuthSecret({ NODE_ENV: nodeEnv })).toThrow(
				/BETTER_AUTH_SECRET is not set/,
			);
		},
	);

	it("treats an empty BETTER_AUTH_SECRET as unset in production", () => {
		expect(() =>
			resolveBetterAuthSecret({
				NODE_ENV: "production",
				BETTER_AUTH_SECRET: "",
			}),
		).toThrow(/BETTER_AUTH_SECRET is not set/);
	});

	it.each(["development", "test"])(
		"allows the fixed fallback only in %s",
		(nodeEnv) => {
			expect(resolveBetterAuthSecret({ NODE_ENV: nodeEnv })).toBe(
				LEGACY_PUBLIC_SECRET,
			);
		},
	);
});
