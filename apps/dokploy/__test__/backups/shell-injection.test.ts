import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	apiCreateBackup,
	apiRestoreBackup,
	apiRestoreVolumeBackup,
	apiUpdateBackup,
	createVolumeBackupSchema,
} from "@dokploy/server/db/schema";
import {
	getComposeContainerCommand,
	getServiceContainerCommand,
} from "@dokploy/server/utils/backups/utils";
import { getRestoreCommand } from "@dokploy/server/utils/restore/utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const execCalls: string[] = [];

vi.mock("@dokploy/server/utils/process/execAsync", () => ({
	execAsync: vi.fn(async (command: string) => {
		execCalls.push(command);
		return { stdout: "", stderr: "" };
	}),
	execAsyncRemote: vi.fn(async (_serverId: string, command: string) => {
		execCalls.push(command);
		return { stdout: "", stderr: "" };
	}),
	execAsyncStream: vi.fn(),
}));

const destination = {
	destinationId: "dest-1",
	name: "dest",
	provider: "",
	accessKey: "key",
	secretAccessKey: "secret",
	bucket: 'bucket$(touch "$PWN")',
	region: "us-east-1",
	endpoint: "https://s3.example.com",
	additionalFlags: [],
	organizationId: "org-1",
	createdAt: new Date(),
};

vi.mock("@dokploy/server/services/destination", () => ({
	findDestinationById: vi.fn(async () => destination),
}));

const payloads = [
	'x"; touch "$PWN"; echo "',
	"x$(touch $PWN)",
	"x`touch $PWN`",
	"x'; touch $PWN; echo '",
	"x\ntouch $PWN\n",
	"x; touch $PWN #",
];

let workDir: string;
let marker: string;

beforeEach(() => {
	workDir = mkdtempSync(join(tmpdir(), "dokploy-shell-injection-"));
	marker = join(workDir, "pwned");
	execCalls.length = 0;
});

afterEach(() => {
	rmSync(workDir, { recursive: true, force: true });
});

/**
 * Runs a generated command in bash with external tools stubbed out, so the
 * real shell parser is exercised. Returns every argv the stubs received.
 */
const runWithStubs = (command: string) => {
	const callsFile = join(workDir, "calls");
	const stub = (name: string) =>
		`${name}() { { printf '%s' ${name}; printf '\\x1f%s' "$@"; printf '\\x1e'; } >> "$CALLS"; }`;
	const script = [
		...["docker", "rclone", "gunzip", "rm", "mkdir", "flock", "sleep"].map(
			stub,
		),
		command,
	].join("\n");
	execFileSync("bash", ["-c", script], {
		env: { ...process.env, PWN: marker, CALLS: callsFile },
		encoding: "utf8",
	});
	if (!existsSync(callsFile)) return [];
	return readFileSync(callsFile, "utf8")
		.split("\x1e")
		.filter(Boolean)
		.map((call) => call.split("\x1f"));
};

describe("container search commands quote docker --filter values", () => {
	it.each(payloads)(
		"compose serviceName %j is a single filter value",
		(payload) => {
			for (const composeType of ["docker-compose", "stack"] as const) {
				const calls = runWithStubs(
					getComposeContainerCommand("my-app", payload, composeType),
				);
				expect(existsSync(marker)).toBe(false);
				const args = calls.at(-1) ?? [];
				const expected =
					composeType === "stack"
						? `label=com.docker.swarm.service.name=my-app_${payload}`
						: `label=com.docker.compose.service=${payload}`;
				expect(args).toContain(expected);
			}
		},
	);

	it.each(payloads)(
		"service appName %j is a single filter value",
		(payload) => {
			const calls = runWithStubs(getServiceContainerCommand(payload));
			expect(existsSync(marker)).toBe(false);
			expect(calls[0]).toContain(
				`label=com.docker.swarm.service.name=${payload}`,
			);
		},
	);

	it.each(payloads)("restore command keeps serviceName %j inert", (payload) => {
		const command = getRestoreCommand({
			appName: "my-app",
			type: "postgres",
			restoreType: "docker-compose",
			credentials: { database: "db", databaseUser: "user" },
			serviceName: payload,
			rcloneCommand: "rclone cat :s3:bucket/file.sql.gz",
		});
		runWithStubs(command.replace(/ \| docker exec.*$/s, ""));
		expect(existsSync(marker)).toBe(false);
	});
});

describe("rclone retention commands quote bucket and prefix", () => {
	it.each(payloads)("keepLatestNBackups with prefix %j", async (payload) => {
		const { keepLatestNBackups } = await import(
			"@dokploy/server/utils/backups/index"
		);
		await keepLatestNBackups({
			keepLatestCount: 1,
			destinationId: "dest-1",
			prefix: payload,
			appName: "backup-app",
			databaseType: "postgres",
			postgres: { appName: "pg-app" },
		} as any);
		expect(execCalls).toHaveLength(1);
		const calls = runWithStubs(execCalls[0]!);
		expect(existsSync(marker)).toBe(false);
		const list = calls.find((args) => args[1] === "lsf");
		expect(list?.at(-1)).toBe(
			`:s3:${destination.bucket}/pg-app/${payload.trim().replace(/^\/+|\/+$/g, "")}/`,
		);
	});
});

describe("volume backup/restore scripts quote user input", () => {
	it.each(payloads)(
		"backupVolume with prefix/serviceName %j",
		async (payload) => {
			vi.doMock("@dokploy/server/services/compose", () => ({
				findComposeById: vi.fn(async () => ({
					appName: "compose-app",
					composeType: "docker-compose",
				})),
			}));
			const { backupVolume } = await import(
				"@dokploy/server/utils/volume-backups/backup"
			);
			const command = await backupVolume({
				serviceType: "compose",
				volumeName: "data",
				turnOff: true,
				prefix: payload,
				appName: "volume-app",
				serviceName: payload,
				destinationId: "dest-1",
				compose: { appName: "compose-app", composeId: "c1", serverId: null },
			} as any);
			const calls = runWithStubs(
				(command || "").replace(/exec 9>"\$LOCK_PATH"\n\s*flock 9/, ":"),
			);
			expect(existsSync(marker)).toBe(false);
			const filterCall = calls.find((args) => args[1] === "ps");
			expect(filterCall).toContain(
				`label=com.docker.compose.service=${payload}`,
			);
			vi.doUnmock("@dokploy/server/services/compose");
		},
	);

	it.each(payloads)("restoreVolume with backupFileName %j", async (payload) => {
		vi.doMock("@dokploy/server/services/application", async (orig) => ({
			...(await orig()),
			findApplicationById: vi.fn(async () => ({ appName: "app" })),
		}));
		const { restoreVolume } = await import(
			"@dokploy/server/utils/volume-backups/restore"
		);
		const command = await restoreVolume(
			"app-1",
			"dest-1",
			"data",
			payload,
			"",
			"application",
		);
		const calls = runWithStubs(
			command.replace(/mkdir -p .*\n/, "").replace(/wc -l/, "echo 0"),
		);
		expect(existsSync(marker)).toBe(false);
		const download = calls.find((args) => args[1] === "copyto");
		expect(download).toContain(`:s3:${destination.bucket}/${payload}`);
		vi.doUnmock("@dokploy/server/services/application");
	});
});

describe("backup input schemas reject shell metacharacters", () => {
	const baseBackup = {
		schedule: "0 0 * * *",
		destinationId: "dest-1",
		database: "db",
		databaseType: "postgres" as const,
		backupType: "database" as const,
	};

	it.each(["/", "daily", "daily/db-1", "a.b_c-d/e"])(
		"accepts prefix %j",
		(prefix) => {
			expect(apiCreateBackup.safeParse({ ...baseBackup, prefix }).success).toBe(
				true,
			);
		},
	);

	it.each([...payloads, "../escape", "a/../b", "with space", ""])(
		"rejects prefix %j",
		(prefix) => {
			expect(apiCreateBackup.safeParse({ ...baseBackup, prefix }).success).toBe(
				false,
			);
		},
	);

	it.each(payloads)("rejects backup serviceName %j", (serviceName) => {
		expect(
			apiCreateBackup.safeParse({ ...baseBackup, prefix: "/", serviceName })
				.success,
		).toBe(false);
		expect(
			apiUpdateBackup.safeParse({
				...baseBackup,
				backupId: "b1",
				enabled: true,
				keepLatestCount: 1,
				metadata: {},
				prefix: "/",
				serviceName,
			}).success,
		).toBe(false);
	});

	it("accepts a valid compose serviceName", () => {
		expect(
			apiCreateBackup.safeParse({
				...baseBackup,
				prefix: "/",
				serviceName: "my_db-1",
			}).success,
		).toBe(true);
	});

	const baseRestore = {
		databaseId: "db-1",
		databaseType: "postgres" as const,
		backupType: "compose" as const,
		databaseName: "db",
		destinationId: "dest-1",
	};

	it("accepts a dokploy-generated restore backupFile", () => {
		expect(
			apiRestoreBackup.safeParse({
				...baseRestore,
				backupFile: "app-name/daily/2024-01-01T00-00-00-000Z.sql.gz",
				metadata: { serviceName: "db" },
			}).success,
		).toBe(true);
	});

	it.each([...payloads, "../../etc/passwd"])(
		"rejects restore backupFile / metadata.serviceName %j",
		(payload) => {
			expect(
				apiRestoreBackup.safeParse({ ...baseRestore, backupFile: payload })
					.success,
			).toBe(false);
			expect(
				apiRestoreBackup.safeParse({
					...baseRestore,
					backupFile: "app/file.sql.gz",
					metadata: { serviceName: payload },
				}).success,
			).toBe(false);
		},
	);

	const baseVolumeBackup = {
		name: "backup",
		volumeName: "data",
		cronExpression: "0 0 * * *",
		destinationId: "dest-1",
	};

	it.each(["", "/", "daily/volumes"])("accepts volume prefix %j", (prefix) => {
		expect(
			createVolumeBackupSchema.safeParse({ ...baseVolumeBackup, prefix })
				.success,
		).toBe(true);
	});

	it.each([...payloads, "../x"])(
		"rejects volume prefix/appName/serviceName/volumeName %j",
		(payload) => {
			for (const field of ["prefix", "appName", "serviceName", "volumeName"]) {
				expect(
					createVolumeBackupSchema.safeParse({
						...baseVolumeBackup,
						prefix: "/",
						[field]: payload,
					}).success,
				).toBe(false);
			}
		},
	);

	it.each([...payloads, "../x.tar"])(
		"rejects volume restore backupFileName %j",
		(backupFileName) => {
			expect(
				apiRestoreVolumeBackup.safeParse({
					backupFileName,
					destinationId: "dest-1",
					volumeName: "data",
					id: "app-1",
					serviceType: "application",
				}).success,
			).toBe(false);
		},
	);

	it("accepts a dokploy-generated volume restore backupFileName", () => {
		expect(
			apiRestoreVolumeBackup.safeParse({
				backupFileName: "app/daily/data-2024-01-01T00-00-00-000Z.tar",
				destinationId: "dest-1",
				volumeName: "data",
				id: "app-1",
				serviceType: "application",
			}).success,
		).toBe(true);
	});
});
