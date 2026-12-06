import { apiUpdateCompose } from "@dokploy/server/db/schema/compose";
import { isSafeComposePath } from "@dokploy/server/db/schema/utils";
import {
	createCommand,
	getCreateEnvFileCommand,
} from "@dokploy/server/utils/builders/compose";
import {
	getComposePath,
	loadDockerComposeRemote,
	writeDomainsToCompose,
} from "@dokploy/server/utils/docker/domain";
import { execAsyncRemote } from "@dokploy/server/utils/process/execAsync";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@dokploy/server/utils/process/execAsync", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@dokploy/server/utils/process/execAsync")
	>()),
	execAsyncRemote: vi.fn(),
}));

const mockedExecAsyncRemote = vi.mocked(execAsyncRemote);

const REMOTE_CODE_PATH = "/etc/dokploy/compose/my-app/code";

const INJECTION_PAYLOADS = [
	"docker-compose.yml$(touch /tmp/pwned)",
	"docker-compose.yml`id`",
	"docker-compose.yml;id",
	"docker-compose.yml && id",
	'docker-compose.yml"; id; echo "',
	"docker-compose.yml|id",
	"docker-compose.yml\nid",
	"../../../../etc/passwd",
	"/etc/passwd",
	"-oProxyCommand=id",
	"..",
	".",
];

const makeCompose = (composePath: string, serverId: string | null = "srv-1") =>
	({
		appName: "my-app",
		sourceType: "github",
		command: "",
		composePath,
		composeType: "docker-compose",
		isolatedDeployment: false,
		randomize: false,
		suffix: "",
		serverId,
		env: "",
		mounts: [],
		domains: [],
		environment: { project: { env: "" }, env: "" },
	}) as any;

describe("isSafeComposePath", () => {
	it.each([
		"docker-compose.yml",
		"./docker-compose.yml",
		"deploy/docker-compose.prod.yml",
		"apps/web/compose@v2.yaml",
		"a/../docker-compose.yml",
	])("accepts %s", (value) => {
		expect(isSafeComposePath(value)).toBe(true);
	});

	it.each([...INJECTION_PAYLOADS, "", "with space.yml"])(
		"rejects %j",
		(value) => {
			expect(isSafeComposePath(value)).toBe(false);
		},
	);
});

describe("apiUpdateCompose composePath validation", () => {
	it("rejects shell metacharacters and traversal", () => {
		for (const composePath of INJECTION_PAYLOADS) {
			const result = apiUpdateCompose.safeParse({
				composeId: "c1",
				composePath,
			});
			expect(result.success).toBe(false);
		}
	});

	it("accepts a normal relative compose path", () => {
		const result = apiUpdateCompose.safeParse({
			composeId: "c1",
			composePath: "./deploy/docker-compose.yml",
		});
		expect(result.success).toBe(true);
	});
});

describe("getComposePath", () => {
	it("resolves a safe path inside the code directory", () => {
		expect(getComposePath(makeCompose("./docker-compose.yml"))).toBe(
			`${REMOTE_CODE_PATH}/docker-compose.yml`,
		);
	});

	it("ignores composePath for raw sources", () => {
		expect(
			getComposePath({
				...makeCompose("$(id)"),
				sourceType: "raw",
			}),
		).toBe(`${REMOTE_CODE_PATH}/docker-compose.yml`);
	});

	it.each(INJECTION_PAYLOADS)("throws for %j", (composePath) => {
		expect(() => getComposePath(makeCompose(composePath))).toThrow(
			/Invalid compose path/,
		);
	});
});

describe("loadDockerComposeRemote", () => {
	beforeEach(() => {
		mockedExecAsyncRemote.mockReset();
		mockedExecAsyncRemote.mockResolvedValue({
			stdout: "services:\n  web:\n    image: nginx\n",
			stderr: "",
		});
	});

	it("never runs a shell command for an injected composePath", async () => {
		for (const composePath of INJECTION_PAYLOADS) {
			await expect(
				loadDockerComposeRemote(makeCompose(composePath)),
			).resolves.toBeNull();
		}
		expect(mockedExecAsyncRemote).not.toHaveBeenCalled();
	});

	it("reads a safe compose file with a quoted path", async () => {
		const result = await loadDockerComposeRemote(
			makeCompose("./docker-compose.yml"),
		);
		expect(result?.services?.web).toBeDefined();
		expect(mockedExecAsyncRemote).toHaveBeenCalledWith(
			"srv-1",
			`cat ${REMOTE_CODE_PATH}/docker-compose.yml`,
		);
	});
});

describe("writeDomainsToCompose", () => {
	beforeEach(() => {
		mockedExecAsyncRemote.mockReset();
		mockedExecAsyncRemote.mockResolvedValue({
			stdout: "services:\n  web:\n    image: nginx\n",
			stderr: "",
		});
	});

	it("does not embed an injected composePath in the deploy script", async () => {
		for (const composePath of INJECTION_PAYLOADS) {
			const command = await writeDomainsToCompose(makeCompose(composePath), []);
			expect(command).toContain("exit 1");
			if (composePath.length > 2) {
				expect(command).not.toContain(composePath);
			}
			expect(command).not.toContain("base64 -d >");
		}
	});

	it("writes a safe compose file to the contained path", async () => {
		const command = await writeDomainsToCompose(
			makeCompose("./docker-compose.yml"),
			[],
		);
		expect(command).toMatch(
			new RegExp(`base64 -d > ${REMOTE_CODE_PATH}/docker-compose\\.yml;$`),
		);
	});
});

describe("compose deploy command builders", () => {
	it.each(INJECTION_PAYLOADS)("createCommand rejects %j", (composePath) => {
		expect(() => createCommand(makeCompose(composePath))).toThrow(
			/Invalid compose path/,
		);
	});

	it.each(INJECTION_PAYLOADS)(
		"getCreateEnvFileCommand rejects %j",
		(composePath) => {
			expect(() => getCreateEnvFileCommand(makeCompose(composePath))).toThrow(
				/Invalid compose path/,
			);
		},
	);

	it("builds the docker command for a safe path", () => {
		expect(createCommand(makeCompose("./docker-compose.yml"))).toBe(
			"compose -p my-app -f ./docker-compose.yml up -d --build --remove-orphans",
		);
	});
});
