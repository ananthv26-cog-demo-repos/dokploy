import { beforeEach, describe, expect, it, vi } from "vitest";

const storedKey = {
	sshKeyId: "key-1",
	privateKey:
		"-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET\n-----END OPENSSH PRIVATE KEY-----",
	publicKey: "ssh-ed25519 AAAAC3Nza test",
	name: "prod",
	description: null,
	createdAt: "2026-01-01T00:00:00.000Z",
	lastUsedAt: null,
	organizationId: "org-1",
};

// Emulates drizzle's relational `columns` selection on the stored row.
const selectColumns = (columns?: Record<string, boolean>) => {
	if (!columns) return { ...storedKey };
	return Object.fromEntries(
		Object.entries(storedKey).filter(([key]) => columns[key]),
	);
};

const returningArgs: unknown[] = [];
const returningChain = {
	set: () => returningChain,
	where: () => returningChain,
	returning: (fields?: Record<string, unknown>) => {
		returningArgs.push(fields);
		const row = fields
			? Object.fromEntries(
					Object.entries(storedKey).filter(([key]) => key in fields),
				)
			: { ...storedKey };
		return Promise.resolve([row]);
	},
};

const findFirst = vi.fn((opts: { columns?: Record<string, boolean> }) =>
	Promise.resolve(selectColumns(opts?.columns)),
);
const findMany = vi.fn((opts: { columns?: Record<string, boolean> }) =>
	Promise.resolve([selectColumns(opts?.columns)]),
);

vi.mock("@dokploy/server/db", () => ({
	db: {
		query: { sshKeys: { findFirst, findMany } },
		update: vi.fn(() => returningChain),
		delete: vi.fn(() => returningChain),
	},
}));

const {
	findSSHKeyById,
	findSSHKeyPublicById,
	findSSHKeysByOrganizationId,
	omitSSHKeyPrivateKey,
	removeSSHKeyById,
	updateSSHKeyById,
} = await import("@dokploy/server/services/ssh-key");
const { toPublicServer } = await import("@dokploy/server/services/server");

beforeEach(() => {
	vi.clearAllMocks();
	returningArgs.length = 0;
});

describe("ssh-key responses never include the private key", () => {
	it("findSSHKeyPublicById (sshKey.one) omits privateKey", async () => {
		const key = await findSSHKeyPublicById("key-1");
		expect(key).not.toHaveProperty("privateKey");
		expect(key).toMatchObject({
			sshKeyId: "key-1",
			publicKey: storedKey.publicKey,
			organizationId: "org-1",
		});
		expect(findFirst.mock.calls[0]?.[0].columns?.privateKey).toBeUndefined();
	});

	it("findSSHKeysByOrganizationId (sshKey.all) omits privateKey", async () => {
		const keys = await findSSHKeysByOrganizationId("org-1");
		expect(keys).toHaveLength(1);
		for (const key of keys) {
			expect(key).not.toHaveProperty("privateKey");
			expect(key.name).toBe("prod");
		}
	});

	it("updateSSHKeyById and removeSSHKeyById return rows without privateKey", async () => {
		const updated = await updateSSHKeyById({ sshKeyId: "key-1", name: "x" });
		const removed = await removeSSHKeyById("key-1");
		expect(updated).not.toHaveProperty("privateKey");
		expect(removed).not.toHaveProperty("privateKey");
		for (const fields of returningArgs) {
			expect(fields).toBeDefined();
			expect(fields).not.toHaveProperty("privateKey");
		}
	});

	it("findSSHKeyById still returns privateKey for internal server-side use", async () => {
		const key = await findSSHKeyById("key-1");
		expect(key.privateKey).toBe(storedKey.privateKey);
	});

	it("omitSSHKeyPrivateKey strips the key", () => {
		expect(omitSSHKeyPrivateKey(storedKey)).not.toHaveProperty("privateKey");
	});

	it("toPublicServer strips the embedded sshKey.privateKey (server.one)", () => {
		const server = {
			serverId: "srv-1",
			name: "prod",
			sshKey: { ...storedKey },
		};
		const result = toPublicServer(server);
		expect(result.sshKey).not.toHaveProperty("privateKey");
		expect(result.sshKey?.publicKey).toBe(storedKey.publicKey);
		expect(result.serverId).toBe("srv-1");
		expect(toPublicServer({ ...server, sshKey: null }).sshKey).toBeNull();
	});
});
