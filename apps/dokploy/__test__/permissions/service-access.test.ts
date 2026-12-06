import { beforeEach, describe, expect, it, vi } from "vitest";

const mockMemberData = (
	role: string,
	accessedServices: string[] = [],
	accessedProjects: string[] = [],
) => ({
	id: "member-1",
	role,
	userId: "user-1",
	organizationId: "org-1",
	accessedProjects,
	accessedServices,
	accessedEnvironments: [] as string[],
	canCreateProjects: false,
	canDeleteProjects: false,
	canCreateServices: false,
	canDeleteServices: false,
	canCreateEnvironments: false,
	canDeleteEnvironments: false,
	canAccessToTraefikFiles: false,
	canAccessToDocker: false,
	canAccessToAPI: false,
	canAccessToSSHKeys: false,
	canAccessToGitProviders: false,
	user: { id: "user-1", email: "test@test.com" },
});

let memberToReturn: ReturnType<typeof mockMemberData> =
	mockMemberData("member");

const serviceOrgs: Record<string, Record<string, string>> = {};
const projectOrgs: Record<string, string> = {};

const serviceTables = {
	applications: "applicationId",
	compose: "composeId",
	postgres: "postgresId",
	mysql: "mysqlId",
	mariadb: "mariadbId",
	mongo: "mongoId",
	redis: "redisId",
	libsql: "libsqlId",
} as const;

const whereValue = (where: any): string | undefined =>
	where?.queryChunks?.find(
		(chunk: any) => chunk && typeof chunk.value === "string",
	)?.value;

const serviceTableMock = (table: keyof typeof serviceTables) => ({
	findFirst: vi.fn(({ where }: any) => {
		const id = whereValue(where);
		const organizationId = id ? serviceOrgs[table]?.[id] : undefined;
		return Promise.resolve(
			organizationId
				? { environment: { project: { organizationId } } }
				: undefined,
		);
	}),
});

const setService = (
	table: keyof typeof serviceTables,
	id: string,
	organizationId: string,
) => {
	serviceOrgs[table] ??= {};
	serviceOrgs[table][id] = organizationId;
};

vi.mock("@dokploy/server/db", () => ({
	db: {
		query: {
			member: {
				findFirst: vi.fn(() => Promise.resolve(memberToReturn)),
				findMany: vi.fn(() => Promise.resolve([])),
			},
			applications: serviceTableMock("applications"),
			compose: serviceTableMock("compose"),
			postgres: serviceTableMock("postgres"),
			mysql: serviceTableMock("mysql"),
			mariadb: serviceTableMock("mariadb"),
			mongo: serviceTableMock("mongo"),
			redis: serviceTableMock("redis"),
			libsql: serviceTableMock("libsql"),
			projects: {
				findFirst: vi.fn(({ where }: any) => {
					const id = whereValue(where);
					const organizationId = id ? projectOrgs[id] : undefined;
					return Promise.resolve(
						organizationId ? { organizationId } : undefined,
					);
				}),
			},
			organizationRole: {
				findFirst: vi.fn(),
				findMany: vi.fn(() => Promise.resolve([])),
			},
		},
	},
}));

vi.mock("@dokploy/server/services/proprietary/license-key", () => ({
	hasValidLicense: vi.fn(() => Promise.resolve(false)),
}));

const { checkServicePermissionAndAccess, checkServiceAccess } = await import(
	"@dokploy/server/services/permission"
);

const ctx = {
	user: { id: "user-1" },
	session: { activeOrganizationId: "org-1" },
};

beforeEach(() => {
	vi.clearAllMocks();
	for (const key of Object.keys(serviceOrgs)) delete serviceOrgs[key];
	for (const key of Object.keys(projectOrgs)) delete projectOrgs[key];
	setService("applications", "service-123", "org-1");
	setService("applications", "app-1", "org-1");
	projectOrgs["project-1"] = "org-1";
});

describe("checkServicePermissionAndAccess", () => {
	it("owner bypasses accessedServices check", async () => {
		memberToReturn = mockMemberData("owner", []);
		await expect(
			checkServicePermissionAndAccess(ctx, "service-123", {
				deployment: ["read"],
			}),
		).resolves.toBeUndefined();
	});

	it("admin bypasses accessedServices check", async () => {
		memberToReturn = mockMemberData("admin", []);
		await expect(
			checkServicePermissionAndAccess(ctx, "service-123", {
				backup: ["create"],
			}),
		).resolves.toBeUndefined();
	});

	it("member with access to service passes", async () => {
		memberToReturn = mockMemberData("member", ["service-123"]);
		await expect(
			checkServicePermissionAndAccess(ctx, "service-123", {
				deployment: ["read"],
			}),
		).resolves.toBeUndefined();
	});

	it("member WITHOUT access to service fails", async () => {
		memberToReturn = mockMemberData("member", ["other-service"]);
		await expect(
			checkServicePermissionAndAccess(ctx, "service-123", {
				deployment: ["read"],
			}),
		).rejects.toThrow("You don't have access to this service");
	});

	it("member with empty accessedServices fails", async () => {
		memberToReturn = mockMemberData("member", []);
		await expect(
			checkServicePermissionAndAccess(ctx, "service-123", {
				domain: ["delete"],
			}),
		).rejects.toThrow("You don't have access to this service");
	});
});

describe("checkServiceAccess", () => {
	it("member with service access passes read check", async () => {
		memberToReturn = mockMemberData("member", ["app-1"]);
		await expect(
			checkServiceAccess(ctx, "app-1", "read"),
		).resolves.toBeUndefined();
	});

	it("member without service access fails read check", async () => {
		memberToReturn = mockMemberData("member", []);
		await expect(checkServiceAccess(ctx, "app-1", "read")).rejects.toThrow(
			"You don't have access to this service",
		);
	});

	it("owner bypasses all access checks", async () => {
		memberToReturn = mockMemberData("owner", [], []);
		await expect(
			checkServiceAccess(ctx, "project-1", "create"),
		).resolves.toBeUndefined();
	});
});

describe("cross-organization service access", () => {
	for (const [table] of Object.entries(serviceTables)) {
		it(`owner of org-1 is rejected for a ${table} service in org-2`, async () => {
			memberToReturn = mockMemberData("owner");
			setService(table as keyof typeof serviceTables, `${table}-b`, "org-2");
			await expect(
				checkServicePermissionAndAccess(ctx, `${table}-b`, {
					service: ["create"],
				}),
			).rejects.toThrow("You don't have access to this service");
			await expect(
				checkServiceAccess(ctx, `${table}-b`, "read"),
			).rejects.toThrow("You don't have access to this service");
		});

		it(`owner of org-1 can access a ${table} service in org-1`, async () => {
			memberToReturn = mockMemberData("owner");
			setService(table as keyof typeof serviceTables, `${table}-a`, "org-1");
			await expect(
				checkServicePermissionAndAccess(ctx, `${table}-a`, {
					service: ["create"],
				}),
			).resolves.toBeUndefined();
		});
	}

	it("admin of org-1 is rejected for a service in org-2", async () => {
		memberToReturn = mockMemberData("admin");
		setService("compose", "compose-b", "org-2");
		await expect(
			checkServicePermissionAndAccess(ctx, "compose-b", {
				deployment: ["create"],
			}),
		).rejects.toThrow("You don't have access to this service");
	});

	it("member listing a foreign service in accessedServices is rejected", async () => {
		memberToReturn = mockMemberData("member", ["postgres-b"]);
		setService("postgres", "postgres-b", "org-2");
		await expect(
			checkServicePermissionAndAccess(ctx, "postgres-b", {
				deployment: ["read"],
			}),
		).rejects.toThrow("You don't have access to this service");
	});

	it("unknown service id is rejected for owner", async () => {
		memberToReturn = mockMemberData("owner");
		await expect(
			checkServicePermissionAndAccess(ctx, "does-not-exist", {
				deployment: ["read"],
			}),
		).rejects.toThrow("You don't have access to this service");
	});

	it("owner of org-1 cannot create a service in an org-2 project", async () => {
		memberToReturn = mockMemberData("owner");
		projectOrgs["project-b"] = "org-2";
		await expect(
			checkServiceAccess(ctx, "project-b", "create"),
		).rejects.toThrow("You don't have access to this project");
	});
});
