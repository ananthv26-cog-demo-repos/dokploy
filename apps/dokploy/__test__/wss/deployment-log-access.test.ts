import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const BASE = mkdtempSync(path.join(os.tmpdir(), "dokploy-logs-"));
const LOGS = path.join(BASE, "logs");
const SSH = path.join(BASE, "ssh");
mkdirSync(path.join(LOGS, "my-app"), { recursive: true });
mkdirSync(SSH, { recursive: true });
const LOG_FILE = path.join(LOGS, "my-app", "my-app-2026-01-01:00:00:00.log");
const SSH_KEY = path.join(SSH, "auto_generated-dokploy-local");
const SYMLINK_LOG = path.join(LOGS, "my-app", "evil.log");
writeFileSync(LOG_FILE, "Initializing deployment\n");
writeFileSync(SSH_KEY, "PRIVATE KEY\n");
symlinkSync(SSH_KEY, SYMLINK_LOG);

const mocks = vi.hoisted(() => ({
	deploymentFindFirst: vi.fn(),
	memberFindFirst: vi.fn(),
}));

vi.mock("@dokploy/server/constants", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@dokploy/server/constants")>();
	return {
		...actual,
		paths: () => ({
			...actual.paths(),
			BASE_PATH: BASE,
			LOGS_PATH: LOGS,
			SSH_PATH: SSH,
			SCHEDULES_PATH: path.join(BASE, "schedules"),
			VOLUME_BACKUPS_PATH: path.join(BASE, "volume-backups"),
			APPLICATIONS_PATH: path.join(BASE, "applications"),
		}),
	};
});

vi.mock("@dokploy/server/db", () => ({
	db: {
		query: {
			deployments: { findFirst: mocks.deploymentFindFirst },
			member: { findFirst: mocks.memberFindFirst },
			organizationRole: { findMany: vi.fn(() => Promise.resolve([])) },
		},
	},
}));

vi.mock("@dokploy/server/services/proprietary/license-key", () => ({
	hasValidLicense: vi.fn(() => Promise.resolve(false)),
}));

const { isAllowedDeploymentLogPath, resolveDeploymentLogAccess } = await import(
	"../../server/wss/deployment-log-access"
);

const ctx = {
	user: { id: "user-1" },
	session: { activeOrganizationId: "org-1" },
};

const member = (role: string, accessedServices: string[] = []) => ({
	id: "member-1",
	role,
	userId: "user-1",
	organizationId: "org-1",
	accessedProjects: [],
	accessedServices,
	accessedEnvironments: [],
	user: { id: "user-1" },
});

const application = (
	organizationId: string,
	serverId: string | null = null,
) => ({
	applicationId: "app-1",
	serverId,
	buildServerId: null,
	environment: { environmentId: "env-1", project: { organizationId } },
});

const deployment = (overrides: Record<string, unknown> = {}) => ({
	deploymentId: "dep-1",
	logPath: LOG_FILE,
	applicationId: "app-1",
	composeId: null,
	serverId: null,
	buildServerId: null,
	previewDeploymentId: null,
	scheduleId: null,
	backupId: null,
	volumeBackupId: null,
	application: application("org-1"),
	compose: null,
	server: null,
	previewDeployment: null,
	schedule: null,
	backup: null,
	volumeBackup: null,
	...overrides,
});

const resolve = (
	input: Partial<{
		deploymentId: string | null;
		logPath: string | null;
		serverId: string | null;
	}>,
) =>
	resolveDeploymentLogAccess({
		ctx,
		deploymentId: null,
		logPath: null,
		serverId: null,
		...input,
	});

beforeEach(() => {
	vi.clearAllMocks();
	mocks.memberFindFirst.mockResolvedValue(member("owner"));
	mocks.deploymentFindFirst.mockResolvedValue(deployment());
});

afterAll(() => {
	rmSync(BASE, { recursive: true, force: true });
});

describe("isAllowedDeploymentLogPath", () => {
	it("allows .log files under the logs directories", () => {
		expect(isAllowedDeploymentLogPath(LOG_FILE)).toBe(true);
		expect(
			isAllowedDeploymentLogPath(path.join(BASE, "schedules", "s", "x.log")),
		).toBe(true);
	});

	it("rejects secrets and other files under BASE_PATH", () => {
		expect(isAllowedDeploymentLogPath(SSH_KEY)).toBe(false);
		expect(
			isAllowedDeploymentLogPath(
				path.join(BASE, "traefik", "dynamic", "certificates", "key.log"),
			),
		).toBe(false);
		expect(
			isAllowedDeploymentLogPath(
				path.join(BASE, "applications", "app", "code", ".env"),
			),
		).toBe(false);
		expect(isAllowedDeploymentLogPath(path.join(LOGS, "my-app", "x.txt"))).toBe(
			false,
		);
	});

	it("rejects traversal out of the logs directory", () => {
		expect(
			isAllowedDeploymentLogPath(`${LOGS}/../ssh/auto_generated-dokploy-local`),
		).toBe(false);
		expect(isAllowedDeploymentLogPath(`${LOGS}/../../etc/x.log`)).toBe(false);
		expect(isAllowedDeploymentLogPath(LOGS)).toBe(false);
	});
});

describe("resolveDeploymentLogAccess", () => {
	it("rejects an SSH key path before touching the database", async () => {
		await expect(resolve({ logPath: SSH_KEY })).rejects.toThrow(
			"Invalid log path",
		);
		expect(mocks.deploymentFindFirst).not.toHaveBeenCalled();
	});

	it("rejects a log path that does not belong to any deployment", async () => {
		mocks.deploymentFindFirst.mockResolvedValue(undefined);
		await expect(
			resolve({ logPath: path.join(LOGS, "other", "other.log") }),
		).rejects.toThrow("Deployment not found");
	});

	it("returns the deployment's own log path for an authorized owner", async () => {
		await expect(resolve({ logPath: LOG_FILE })).resolves.toEqual({
			logPath: LOG_FILE,
			serverId: null,
		});
	});

	it("resolves by deploymentId and streams the stored log path", async () => {
		await expect(resolve({ deploymentId: "dep-1" })).resolves.toEqual({
			logPath: LOG_FILE,
			serverId: null,
		});
	});

	it("denies a deployment owned by another organization", async () => {
		mocks.deploymentFindFirst.mockResolvedValue(
			deployment({ application: application("org-2") }),
		);
		await expect(resolve({ logPath: LOG_FILE })).rejects.toThrow(
			"Unauthorized",
		);
	});

	it("denies a member without access to the service", async () => {
		mocks.memberFindFirst.mockResolvedValue(member("member", []));
		await expect(resolve({ logPath: LOG_FILE })).rejects.toThrow(
			"You don't have access to this service",
		);
	});

	it("allows a member with access to the service", async () => {
		mocks.memberFindFirst.mockResolvedValue(member("member", ["app-1"]));
		await expect(resolve({ logPath: LOG_FILE })).resolves.toEqual({
			logPath: LOG_FILE,
			serverId: null,
		});
	});

	it("denies callers that are not members of the active organization", async () => {
		mocks.memberFindFirst.mockResolvedValue(undefined);
		await expect(resolve({ logPath: LOG_FILE })).rejects.toThrow(
			"Permission denied",
		);
	});

	it("denies a serverId that is not associated with the deployment", async () => {
		await expect(
			resolve({ logPath: LOG_FILE, serverId: "server-other" }),
		).rejects.toThrow("Server does not match deployment");
	});

	it("allows the deployment's own server", async () => {
		mocks.deploymentFindFirst.mockResolvedValue(
			deployment({ application: application("org-1", "server-1") }),
		);
		await expect(
			resolve({ logPath: LOG_FILE, serverId: "server-1" }),
		).resolves.toEqual({ logPath: LOG_FILE, serverId: "server-1" });
	});

	it("rejects a stored log path that is a symlink out of the logs directory", async () => {
		mocks.deploymentFindFirst.mockResolvedValue(
			deployment({ logPath: SYMLINK_LOG }),
		);
		await expect(resolve({ deploymentId: "dep-1" })).rejects.toThrow(
			"Invalid log path",
		);
	});

	it("denies server setup logs for a server in another organization", async () => {
		mocks.deploymentFindFirst.mockResolvedValue(
			deployment({
				applicationId: null,
				application: null,
				serverId: "server-1",
				server: { serverId: "server-1", organizationId: "org-2" },
			}),
		);
		await expect(resolve({ logPath: LOG_FILE })).rejects.toThrow(
			"Unauthorized",
		);
	});

	it("denies deployments with no owning resource", async () => {
		mocks.deploymentFindFirst.mockResolvedValue(
			deployment({ applicationId: null, application: null }),
		);
		await expect(resolve({ logPath: LOG_FILE })).rejects.toThrow(
			"Unauthorized",
		);
	});

	it("denies web server backup logs to non-admin members", async () => {
		mocks.memberFindFirst.mockResolvedValue(member("member"));
		mocks.deploymentFindFirst.mockResolvedValue(
			deployment({
				applicationId: null,
				application: null,
				backupId: "backup-1",
				backup: { backupId: "backup-1", userId: "user-1" },
			}),
		);
		await expect(resolve({ logPath: LOG_FILE })).rejects.toThrow(
			"Unauthorized",
		);
	});
});
