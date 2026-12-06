import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ isCloud: false }));

const mocks = vi.hoisted(() => ({
	checkServicePermissionAndAccess: vi.fn(async () => undefined),
	checkPermission: vi.fn(async () => undefined),
	findBackupById: vi.fn(),
	createBackup: vi.fn(async () => ({ backupId: "backup-1" })),
	updateBackupById: vi.fn(async () => undefined),
	removeBackupById: vi.fn(async () => ({ schedule: "* * * * *" })),
	runWebServerBackup: vi.fn(async () => undefined),
	keepLatestNBackups: vi.fn(async () => undefined),
	findDestinationById: vi.fn(),
	findPostgresById: vi.fn(async () => ({ postgresId: "pg-1" })),
	restorePostgresBackup: vi.fn(async () => undefined),
	restoreWebServerBackup: vi.fn(async () => undefined),
}));

const serverBarrel = vi.hoisted(() => () => ({
	get IS_CLOUD() {
		return state.isCloud;
	},
	createBackup: mocks.createBackup,
	findBackupById: mocks.findBackupById,
	findBackupsByDbId: vi.fn(async () => []),
	findComposeByBackupId: vi.fn(),
	findComposeById: vi.fn(),
	findLibsqlByBackupId: vi.fn(),
	findLibsqlById: vi.fn(),
	findMariadbByBackupId: vi.fn(),
	findMariadbById: vi.fn(),
	findMongoByBackupId: vi.fn(),
	findMongoById: vi.fn(),
	findMySqlByBackupId: vi.fn(),
	findMySqlById: vi.fn(),
	findPostgresByBackupId: vi.fn(),
	findPostgresById: mocks.findPostgresById,
	findServerById: vi.fn(),
	keepLatestNBackups: mocks.keepLatestNBackups,
	removeBackupById: mocks.removeBackupById,
	removeScheduleBackup: vi.fn(),
	runLibsqlBackup: vi.fn(),
	runMariadbBackup: vi.fn(),
	runMongoBackup: vi.fn(),
	runMySqlBackup: vi.fn(),
	runPostgresBackup: vi.fn(),
	runWebServerBackup: mocks.runWebServerBackup,
	scheduleBackup: vi.fn(),
	updateBackupById: mocks.updateBackupById,
	hasValidLicense: vi.fn(async () => false),
}));

vi.mock("@dokploy/server", serverBarrel);
vi.mock("@dokploy/server/index", serverBarrel);
vi.mock("@dokploy/server/lib/auth", () => ({
	validateRequest: vi.fn(),
}));
vi.mock("@dokploy/server/services/permission", () => ({
	checkPermission: mocks.checkPermission,
	checkServicePermissionAndAccess: mocks.checkServicePermissionAndAccess,
}));
vi.mock("@dokploy/server/services/destination", () => ({
	findDestinationById: mocks.findDestinationById,
}));
vi.mock("@dokploy/server/utils/backups/compose", () => ({
	runComposeBackup: vi.fn(),
}));
vi.mock("@dokploy/server/utils/backups/utils", () => ({
	getS3Credentials: vi.fn(() => []),
	normalizeS3Path: vi.fn((p: string) => p),
}));
vi.mock("@dokploy/server/utils/process/execAsync", () => ({
	execAsync: vi.fn(),
	execAsyncRemote: vi.fn(),
}));
vi.mock("@dokploy/server/utils/restore", () => ({
	restoreComposeBackup: vi.fn(),
	restoreLibsqlBackup: vi.fn(),
	restoreMariadbBackup: vi.fn(),
	restoreMongoBackup: vi.fn(),
	restoreMySqlBackup: vi.fn(),
	restorePostgresBackup: mocks.restorePostgresBackup,
	restoreWebServerBackup: mocks.restoreWebServerBackup,
}));
vi.mock("@/server/api/utils/audit", () => ({ audit: vi.fn() }));
vi.mock("@/server/api/utils/plan-limits", () => ({
	assertDatabaseBackupLimit: vi.fn(),
}));
vi.mock("@/server/utils/backup", () => ({
	removeJob: vi.fn(),
	schedule: vi.fn(),
	updateJob: vi.fn(),
}));

const { backupRouter } = await import("@/server/api/routers/backup");

type Role = "owner" | "admin" | "member";

const caller = (role: Role) =>
	backupRouter.createCaller({
		session: { activeOrganizationId: "org-1" },
		user: { id: "user-1", role },
	} as any);

const webServerBackup = {
	backupId: "backup-1",
	databaseType: "web-server",
	destinationId: "dest-1",
	schedule: "0 0 * * *",
	enabled: false,
	postgresId: null,
	mysqlId: null,
	mariadbId: null,
	mongoId: null,
	libsqlId: null,
	composeId: null,
};

const createInput = {
	schedule: "0 0 * * *",
	enabled: false,
	prefix: "/",
	destinationId: "dest-1",
	database: "dokploy",
	databaseType: "web-server" as const,
};

const restoreInput = {
	databaseId: "",
	databaseType: "web-server" as const,
	backupType: "database" as const,
	databaseName: "dokploy",
	backupFile: "backup.zip",
	destinationId: "dest-1",
};

const drain = async (iterable: AsyncIterable<string>) => {
	const logs: string[] = [];
	for await (const log of iterable) logs.push(log);
	return logs;
};

beforeEach(() => {
	vi.clearAllMocks();
	state.isCloud = false;
	mocks.findBackupById.mockResolvedValue(webServerBackup);
	mocks.findDestinationById.mockResolvedValue({
		destinationId: "dest-1",
		organizationId: "org-1",
		bucket: "bucket",
	});
});

describe("web-server backup authorization", () => {
	describe("restoreBackupWithLogs", () => {
		it("rejects a member restoring the web server with an empty databaseId", async () => {
			const sub = await caller("member").restoreBackupWithLogs(restoreInput);
			await expect(drain(sub)).rejects.toMatchObject({
				code: "UNAUTHORIZED",
			});
			expect(mocks.restoreWebServerBackup).not.toHaveBeenCalled();
		});

		it("rejects a web server restore on cloud even for owners", async () => {
			state.isCloud = true;
			const sub = await caller("owner").restoreBackupWithLogs(restoreInput);
			await expect(drain(sub)).rejects.toMatchObject({ code: "FORBIDDEN" });
			expect(mocks.restoreWebServerBackup).not.toHaveBeenCalled();
		});

		it("rejects a web server restore from another organization's destination", async () => {
			mocks.findDestinationById.mockResolvedValue({
				destinationId: "dest-1",
				organizationId: "org-2",
			});
			const sub = await caller("owner").restoreBackupWithLogs(restoreInput);
			await expect(drain(sub)).rejects.toMatchObject({
				code: "UNAUTHORIZED",
			});
			expect(mocks.restoreWebServerBackup).not.toHaveBeenCalled();
		});

		it("allows the owner to restore the web server", async () => {
			const sub = await caller("owner").restoreBackupWithLogs(restoreInput);
			await drain(sub);
			expect(mocks.restoreWebServerBackup).toHaveBeenCalledOnce();
		});

		it("fails closed when databaseId is empty for database restores", async () => {
			const sub = await caller("owner").restoreBackupWithLogs({
				...restoreInput,
				databaseType: "postgres",
			});
			await expect(drain(sub)).rejects.toMatchObject({ code: "BAD_REQUEST" });
			expect(mocks.restorePostgresBackup).not.toHaveBeenCalled();
		});

		it("checks service permission for database restores", async () => {
			const sub = await caller("member").restoreBackupWithLogs({
				...restoreInput,
				databaseType: "postgres",
				databaseId: "pg-1",
			});
			await drain(sub);
			expect(mocks.checkServicePermissionAndAccess).toHaveBeenCalledWith(
				expect.anything(),
				"pg-1",
				{ backup: ["restore"] },
			);
			expect(mocks.restorePostgresBackup).toHaveBeenCalledOnce();
		});
	});

	describe("manualBackupWebServer", () => {
		it("rejects members", async () => {
			await expect(
				caller("member").manualBackupWebServer({ backupId: "backup-1" }),
			).rejects.toMatchObject({ code: "UNAUTHORIZED" });
			expect(mocks.runWebServerBackup).not.toHaveBeenCalled();
		});

		it("rejects non web-server backups", async () => {
			mocks.findBackupById.mockResolvedValue({
				...webServerBackup,
				databaseType: "postgres",
				postgresId: "pg-1",
			});
			await expect(
				caller("owner").manualBackupWebServer({ backupId: "backup-1" }),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
			expect(mocks.runWebServerBackup).not.toHaveBeenCalled();
		});

		it("allows admins", async () => {
			await caller("admin").manualBackupWebServer({ backupId: "backup-1" });
			expect(mocks.runWebServerBackup).toHaveBeenCalledOnce();
		});
	});

	describe("create", () => {
		it("rejects members creating web server backups", async () => {
			await expect(caller("member").create(createInput)).rejects.toMatchObject({
				code: "UNAUTHORIZED",
			});
			expect(mocks.createBackup).not.toHaveBeenCalled();
		});

		it("rejects backups not linked to any service", async () => {
			await expect(
				caller("owner").create({ ...createInput, databaseType: "postgres" }),
			).rejects.toMatchObject({ code: "FORBIDDEN" });
			expect(mocks.createBackup).not.toHaveBeenCalled();
		});

		it("rejects destinations from another organization", async () => {
			mocks.findDestinationById.mockResolvedValue({
				destinationId: "dest-1",
				organizationId: "org-2",
			});
			await expect(caller("owner").create(createInput)).rejects.toMatchObject({
				code: "UNAUTHORIZED",
			});
			expect(mocks.createBackup).not.toHaveBeenCalled();
		});

		it("allows the owner to create web server backups", async () => {
			await caller("owner").create(createInput);
			expect(mocks.createBackup).toHaveBeenCalledOnce();
		});
	});

	describe("update / remove / one", () => {
		const updateInput = {
			backupId: "backup-1",
			schedule: "0 0 * * *",
			enabled: false,
			prefix: "/",
			destinationId: "dest-1",
			database: "dokploy",
			keepLatestCount: 1,
			serviceName: null,
			metadata: null,
			databaseType: "web-server" as const,
		};

		it("rejects members updating web server backups", async () => {
			await expect(caller("member").update(updateInput)).rejects.toMatchObject({
				code: "UNAUTHORIZED",
			});
			expect(mocks.updateBackupById).not.toHaveBeenCalled();
		});

		it("rejects members switching a service backup to web-server", async () => {
			mocks.findBackupById.mockResolvedValue({
				...webServerBackup,
				databaseType: "postgres",
				postgresId: "pg-1",
			});
			await expect(caller("member").update(updateInput)).rejects.toMatchObject({
				code: "UNAUTHORIZED",
			});
			expect(mocks.updateBackupById).not.toHaveBeenCalled();
		});

		it("allows admins to update web server backups", async () => {
			await caller("admin").update(updateInput);
			expect(mocks.updateBackupById).toHaveBeenCalledOnce();
		});

		it("rejects members removing or reading web server backups", async () => {
			await expect(
				caller("member").remove({ backupId: "backup-1" }),
			).rejects.toMatchObject({ code: "UNAUTHORIZED" });
			await expect(
				caller("member").one({ backupId: "backup-1" }),
			).rejects.toMatchObject({ code: "UNAUTHORIZED" });
			expect(mocks.removeBackupById).not.toHaveBeenCalled();
		});
	});
});
