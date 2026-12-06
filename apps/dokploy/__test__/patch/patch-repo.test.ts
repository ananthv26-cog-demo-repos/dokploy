import { join } from "node:path";
import { paths } from "@dokploy/server/constants";
import * as applicationService from "@dokploy/server/services/application";
import * as composeService from "@dokploy/server/services/compose";
import {
	readPatchRepoDirectory,
	readPatchRepoFile,
	resolvePatchRepoFilePath,
} from "@dokploy/server/services/patch-repo";
import * as execProcess from "@dokploy/server/utils/process/execAsync";
import { parse } from "shell-quote";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@dokploy/server/services/application", () => ({
	findApplicationById: vi.fn(),
}));

vi.mock("@dokploy/server/services/compose", () => ({
	findComposeById: vi.fn(),
}));

vi.mock("@dokploy/server/utils/process/execAsync", () => ({
	execAsync: vi.fn(),
	execAsyncRemote: vi.fn(),
}));

const REPO = join(paths(false).PATCH_REPOS_PATH, "application", "my-app");

const lastCommand = (fn: unknown) => {
	const calls = vi.mocked(fn as typeof execProcess.execAsync).mock.calls;
	return calls[calls.length - 1]?.[0] as string;
};

describe("patch-repo shell commands", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(applicationService.findApplicationById).mockResolvedValue({
			appName: "my-app",
			serverId: null,
			buildServerId: null,
		} as any);
		vi.mocked(composeService.findComposeById).mockResolvedValue({
			appName: "my-compose",
			serverId: "server-1",
		} as any);
		vi.mocked(execProcess.execAsync).mockResolvedValue({
			stdout: "a.txt\nsrc/index.ts\n",
			stderr: "",
		});
		vi.mocked(execProcess.execAsyncRemote).mockResolvedValue({
			stdout: "",
			stderr: "",
		});
	});

	describe("readPatchRepoDirectory", () => {
		it("derives the repo path server-side from the service appName", async () => {
			const tree = await readPatchRepoDirectory({
				id: "app-1",
				type: "application",
			});

			expect(parse(lastCommand(execProcess.execAsync))).toEqual([
				"cd",
				REPO,
				{ op: "&&" },
				"git",
				"ls-tree",
				"-r",
				"--name-only",
				"HEAD",
			]);
			expect(tree.map((e) => e.path)).toEqual(["a.txt", "src"]);
		});

		it("ignores any client-supplied repoPath", async () => {
			await readPatchRepoDirectory({
				id: "app-1",
				type: "application",
				repoPath: '/tmp"; id > /tmp/pwned; echo "',
			} as any);

			const command = lastCommand(execProcess.execAsync);
			expect(command).not.toContain("pwned");
			expect(parse(command)[1]).toBe(REPO);
		});

		it("runs on the remote server for compose services", async () => {
			await readPatchRepoDirectory({ id: "compose-1", type: "compose" });

			expect(execProcess.execAsync).not.toHaveBeenCalled();
			expect(execProcess.execAsyncRemote).toHaveBeenCalledWith(
				"server-1",
				expect.any(String),
			);
		});
	});

	describe("readPatchRepoFile", () => {
		it("reads a file inside the repo", async () => {
			await readPatchRepoFile("app-1", "application", "src/index.ts");

			expect(parse(lastCommand(execProcess.execAsync))).toEqual([
				"cat",
				"--",
				`${REPO}/src/index.ts`,
			]);
		});

		it.each([
			'a"; id > /tmp/pwned; echo "',
			"$(id > /tmp/pwned)",
			"`id > /tmp/pwned`",
			"a'; id; echo '",
			"a\nid",
		])(
			"keeps shell metacharacters in %j as one literal argument",
			async (filePath) => {
				await readPatchRepoFile("app-1", "application", filePath);

				const args = parse(lastCommand(execProcess.execAsync));
				expect(args).toEqual(["cat", "--", `${REPO}/${filePath}`]);
			},
		);

		it.each([
			"../../../../etc/passwd",
			"src/../../other-app/.env",
			"/etc/passwd",
			"..",
			"",
			".",
			"a\0b",
		])("rejects path %j that escapes the repo", async (filePath) => {
			await expect(
				readPatchRepoFile("app-1", "application", filePath),
			).rejects.toThrow("Invalid file path");
			expect(execProcess.execAsync).not.toHaveBeenCalled();
		});
	});

	describe("resolvePatchRepoFilePath", () => {
		it("does not allow sibling directories sharing the repo prefix", () => {
			expect(() =>
				resolvePatchRepoFilePath(REPO, "../my-app-other/secret"),
			).toThrow("Invalid file path");
		});
	});
});
