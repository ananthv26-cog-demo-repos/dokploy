import { execFileSync } from "node:child_process";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	execAsyncRemote: vi.fn(),
	execFileAsync: vi.fn(),
	getAccessibleServerIds: vi.fn(),
}));

vi.mock("@dokploy/server", () => ({
	IS_CLOUD: false,
	createRegistry: vi.fn(),
	findRegistryById: vi.fn(),
	removeRegistry: vi.fn(),
	updateRegistry: vi.fn(),
	execAsyncRemote: mocks.execAsyncRemote,
	execFileAsync: mocks.execFileAsync,
	getAccessibleServerIds: mocks.getAccessibleServerIds,
	hasValidLicense: vi.fn(),
}));

vi.mock("@dokploy/server/lib/auth", () => ({
	validateRequest: vi.fn(),
}));

vi.mock("@dokploy/server/services/permission", () => ({
	checkPermission: vi.fn(),
}));

vi.mock("@/server/api/utils/audit", () => ({
	audit: vi.fn(),
}));

import { registryRouter } from "@/server/api/routers/registry";

const ctx = {
	session: {
		userId: "user-a",
		activeOrganizationId: "org-a",
	},
	user: { id: "user-a", role: "owner" },
} as any;

const caller = registryRouter.createCaller(ctx);

const baseInput = {
	username: "user",
	password: "secret",
	registryUrl: "registry.example.com",
	registryType: "cloud" as const,
};

describe("registry.testRegistry remote command", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getAccessibleServerIds.mockResolvedValue(new Set(["own-server"]));
		mocks.execAsyncRemote.mockResolvedValue({ stdout: "", stderr: "" });
	});

	it("rejects a serverId the caller cannot access without executing anything", async () => {
		await expect(
			caller.testRegistry({ ...baseInput, serverId: "other-org-server" }),
		).rejects.toMatchObject({ code: "UNAUTHORIZED" });
		expect(mocks.getAccessibleServerIds).toHaveBeenCalledWith(ctx.session);
		expect(mocks.execAsyncRemote).not.toHaveBeenCalled();
		expect(mocks.execFileAsync).not.toHaveBeenCalled();
	});

	it("runs on an accessible server", async () => {
		await expect(
			caller.testRegistry({ ...baseInput, serverId: "own-server" }),
		).resolves.toBe(true);
		expect(mocks.execAsyncRemote).toHaveBeenCalledTimes(1);
		expect(mocks.execAsyncRemote.mock.calls[0]?.[0]).toBe("own-server");
	});

	it("does not check server access for the local daemon", async () => {
		mocks.execFileAsync.mockResolvedValue({ stdout: "", stderr: "" });
		await expect(
			caller.testRegistry({ ...baseInput, serverId: "none" }),
		).resolves.toBe(true);
		expect(mocks.getAccessibleServerIds).not.toHaveBeenCalled();
		expect(mocks.execFileAsync).toHaveBeenCalledWith(
			"docker",
			[
				"login",
				"registry.example.com",
				"--username",
				"user",
				"--password-stdin",
			],
			{ input: "secret" },
		);
	});

	it.each([
		"x; id > /tmp/pwned; echo done",
		"$(id)",
		"`id`",
		"a' ; id ; '",
		'a" && id && "',
		"a | id",
		"-n\nid",
	])(
		"passes password %j to docker login stdin as a literal",
		async (password) => {
			await caller.testRegistry({
				...baseInput,
				password,
				username: "user;$(id)",
				registryUrl: "registry.example.com:5000",
				serverId: "own-server",
			});

			const command = mocks.execAsyncRemote.mock.calls[0]?.[1] as string;
			// Replace docker with a stub that prints its stdin and argv, then run the
			// exact command string through a real shell.
			const output = execFileSync(
				"sh",
				[
					"-c",
					`docker() { printf 'STDIN=%s\\n' "$(cat)"; for a in "$@"; do printf 'ARG=%s\\n' "$a"; done; }; ${command}`,
				],
				{ encoding: "utf8" },
			);

			expect(output).toBe(
				[
					`STDIN=${password}`,
					"ARG=login",
					"ARG=registry.example.com:5000",
					"ARG=--username",
					"ARG=user;$(id)",
					"ARG=--password-stdin",
					"",
				].join("\n"),
			);
		},
	);
});
