import { DEV_POSTGRES_PASSWORD } from "@dokploy/server/db/constants";
import { beforeEach, describe, expect, it, vi } from "vitest";

const docker = vi.hoisted(() => ({
	listSecrets: vi.fn(),
	createSecret: vi.fn(),
	getService: vi.fn(),
	createService: vi.fn(),
}));

vi.mock("@dokploy/server/constants", () => ({ docker }));
vi.mock("@dokploy/server/utils/docker/utils", () => ({
	pullImage: vi.fn(),
}));

import {
	generatePostgresPassword,
	initializePostgres,
	POSTGRES_PASSWORD_SECRET_NAME,
} from "@dokploy/server/setup/postgres-setup";

const createdContainerSpec = () =>
	docker.createService.mock.calls[0]?.[0].TaskTemplate.ContainerSpec;

describe("initializePostgres credentials", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		docker.getService.mockReturnValue({
			inspect: vi.fn().mockRejectedValue(new Error("not found")),
		});
		docker.createService.mockResolvedValue({});
	});

	it("generates a unique random password per install", () => {
		const a = generatePostgresPassword();
		const b = generatePostgresPassword();
		expect(a).toMatch(/^[0-9a-f]{64}$/);
		expect(a).not.toBe(b);
		expect(a).not.toBe(DEV_POSTGRES_PASSWORD);
	});

	it("creates a per-install Docker secret and never sets the shared password", async () => {
		docker.listSecrets.mockResolvedValue([]);
		docker.createSecret.mockResolvedValue({ id: "secret-id" });

		await initializePostgres();

		expect(docker.createSecret).toHaveBeenCalledTimes(1);
		const { Name, Data } = docker.createSecret.mock.calls[0]?.[0];
		const password = Buffer.from(Data, "base64").toString();
		expect(Name).toBe(POSTGRES_PASSWORD_SECRET_NAME);
		expect(password).toMatch(/^[0-9a-f]{64}$/);

		const spec = createdContainerSpec();
		expect(spec.Env).toContain(
			`POSTGRES_PASSWORD_FILE=/run/secrets/${POSTGRES_PASSWORD_SECRET_NAME}`,
		);
		expect(spec.Env.join("\n")).not.toContain("POSTGRES_PASSWORD=");
		expect(JSON.stringify(spec)).not.toContain(DEV_POSTGRES_PASSWORD);
		expect(spec.Secrets).toEqual([
			expect.objectContaining({
				SecretID: "secret-id",
				SecretName: POSTGRES_PASSWORD_SECRET_NAME,
			}),
		]);
	});

	it("reuses the existing secret instead of rotating the password", async () => {
		docker.listSecrets.mockResolvedValue([
			{ ID: "existing-id", Spec: { Name: POSTGRES_PASSWORD_SECRET_NAME } },
		]);

		await initializePostgres();

		expect(docker.createSecret).not.toHaveBeenCalled();
		expect(createdContainerSpec().Secrets[0].SecretID).toBe("existing-id");
	});
});
