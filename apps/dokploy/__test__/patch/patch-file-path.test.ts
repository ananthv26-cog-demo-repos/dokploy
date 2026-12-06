import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiCreatePatch, apiUpdatePatch } from "@dokploy/server/db/schema";
import { buildApplyPatchesCommand } from "@dokploy/server/services/patch";
import {
	isSafePatchFilePath,
	resolvePatchFilePath,
} from "@dokploy/server/utils/patch-file-path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@dokploy/server/db", () => ({ db: {} }));

const SAFE_PATHS = [
	"Dockerfile",
	"src/index.ts",
	"app/[id]/page.tsx",
	"app/(group)/layout.tsx",
	"app/[...slug]/page.tsx",
	"src/routes/+page.svelte",
	".env.example",
	"docs/my file.md",
	"a/b/c/d.json",
];

const UNSAFE_PATHS = [
	"",
	"/etc/passwd",
	"../outside",
	"../../../../etc/cron.d/x",
	"src/../../outside",
	"src/..",
	"./src/index.ts",
	"src//index.ts",
	"src/",
	"~/.ssh/authorized_keys",
	"$(touch /tmp/pwned)",
	"`id`",
	'a"; touch /tmp/pwned; echo "',
	"a';id;'",
	"a\\b",
	"a;b",
	"a&&b",
	"a|b",
	"a>b",
	"a<b",
	"a*",
	"a?",
	"a\nb",
	"a\0b",
];

describe("isSafePatchFilePath", () => {
	it.each(SAFE_PATHS)("accepts %j", (p) => {
		expect(isSafePatchFilePath(p)).toBe(true);
	});

	it.each(UNSAFE_PATHS)("rejects %j", (p) => {
		expect(isSafePatchFilePath(p)).toBe(false);
	});
});

describe("patch schemas", () => {
	it.each(UNSAFE_PATHS)("apiCreatePatch rejects filePath %j", (filePath) => {
		const result = apiCreatePatch.safeParse({
			filePath,
			content: "x",
			applicationId: "app",
		});
		expect(result.success).toBe(false);
	});

	it.each(UNSAFE_PATHS)("apiUpdatePatch rejects filePath %j", (filePath) => {
		const result = apiUpdatePatch.safeParse({ patchId: "p", filePath });
		expect(result.success).toBe(false);
	});

	it("accepts a safe relative filePath", () => {
		const result = apiCreatePatch.safeParse({
			filePath: "app/[id]/page.tsx",
			content: "x",
			applicationId: "app",
		});
		expect(result.success).toBe(true);
	});
});

describe("resolvePatchFilePath", () => {
	it("resolves inside the base directory", () => {
		expect(
			resolvePatchFilePath("/etc/dokploy/applications/app/code", "src/a.ts"),
		).toBe("/etc/dokploy/applications/app/code/src/a.ts");
	});

	it.each(UNSAFE_PATHS)("throws for %j", (p) => {
		expect(() => resolvePatchFilePath("/base/code", p)).toThrow(
			/Invalid patch file path/,
		);
	});
});

describe("buildApplyPatchesCommand", () => {
	const codePath = "/etc/dokploy/applications/app/code";

	it.each(UNSAFE_PATHS)("refuses to build a command for %j", (filePath) => {
		for (const type of ["create", "update", "delete"] as const) {
			expect(() =>
				buildApplyPatchesCommand(codePath, [{ filePath, type, content: "x" }]),
			).toThrow(/Invalid patch file path/);
		}
	});

	it("shell-quotes the resolved path", () => {
		const command = buildApplyPatchesCommand(codePath, [
			{ filePath: "app/(group)/[id] page.tsx", type: "update", content: "x" },
			{ filePath: "old file.txt", type: "delete", content: "" },
		]);
		expect(command).toContain(`file='${codePath}/app/(group)/[id] page.tsx'`);
		expect(command).toContain(`rm -f '${codePath}/old file.txt';`);
	});

	describe("executed in a shell", () => {
		let root: string;
		let code: string;

		beforeEach(() => {
			root = mkdtempSync(join(tmpdir(), "dokploy-patch-"));
			code = join(root, "code");
			mkdirSync(code);
		});

		afterEach(() => {
			rmSync(root, { recursive: true, force: true });
		});

		it("writes and deletes only inside the code directory", () => {
			const command = buildApplyPatchesCommand(code, [
				{ filePath: "app/[id]/page.tsx", type: "create", content: "hello\n" },
				{ filePath: "gone.txt", type: "delete", content: "" },
			]);
			execFileSync("bash", ["-c", `echo bye > "${code}/gone.txt"; ${command}`]);
			expect(readFileSync(join(code, "app/[id]/page.tsx"), "utf8")).toBe(
				"hello\n",
			);
			expect(existsSync(join(code, "gone.txt"))).toBe(false);
			expect(existsSync(join(root, "pwned"))).toBe(false);
		});
	});
});
