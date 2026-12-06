import path from "node:path";
import { paths } from "@dokploy/server/constants";
import { apiCreateCertificate } from "@dokploy/server/db/schema/certificate";
import { apiCreateMount } from "@dokploy/server/db/schema/mount";
import { apiModifyTraefikConfig } from "@dokploy/server/db/schema/user";
import {
	getCertificateDir,
	getCreateCertificateFilesCommand,
} from "@dokploy/server/services/certificate";
import { getCreateFileCommand } from "@dokploy/server/utils/docker/utils";
import {
	removeDirectoryIfExistsContent,
	removeFileOrDirectory,
} from "@dokploy/server/utils/filesystem/directory";
import {
	isSafePathSegment,
	isSafeRelativePath,
	resolveSafePath,
} from "@dokploy/server/utils/filesystem/safe-path";
import { execAsync } from "@dokploy/server/utils/process/execAsync";
import { writeTraefikConfigInPath } from "@dokploy/server/utils/traefik/application";
import { quote } from "shell-quote";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@dokploy/server/utils/process/execAsync", () => ({
	execAsync: vi.fn(async () => ({ stdout: "", stderr: "" })),
	execAsyncRemote: vi.fn(async () => ({ stdout: "", stderr: "" })),
}));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	const mocked = {
		...actual,
		existsSync: vi.fn(() => true),
		readdirSync: vi.fn(() => ["file"]),
		writeFileSync: vi.fn(),
	};
	return { ...mocked, default: mocked };
});

const BASE = "/etc/dokploy/applications/app/files";

const maliciousPaths = [
	"../../../../etc/cron.d/x",
	"a/../../b",
	"/etc/passwd",
	"x$(touch /tmp/pwned)",
	"x`id`",
	"x;id",
	"x && id",
	"x|id",
	"x\nid",
	"x\0y",
	"",
];

describe("safe-path helper", () => {
	it("accepts paths contained in the base directory", () => {
		expect(resolveSafePath(BASE, "nginx.conf")).toBe(`${BASE}/nginx.conf`);
		expect(resolveSafePath(BASE, "config/app.yml")).toBe(
			`${BASE}/config/app.yml`,
		);
		expect(resolveSafePath(BASE, "./conf.d/")).toBe(`${BASE}/conf.d`);
		expect(isSafeRelativePath("config/app-1_2.yml")).toBe(true);
	});

	it.each(maliciousPaths)("rejects %j", (value) => {
		expect(() => resolveSafePath(BASE, value)).toThrow();
		expect(isSafeRelativePath(value)).toBe(false);
	});

	it("rejects the base directory itself", () => {
		expect(() => resolveSafePath(BASE, ".")).toThrow();
	});

	it("allows absolute paths only when opted in and inside the base", () => {
		expect(() => resolveSafePath(BASE, `${BASE}/a.yml`)).toThrow();
		expect(
			resolveSafePath(BASE, `${BASE}/a.yml`, { allowAbsolute: true }),
		).toBe(`${BASE}/a.yml`);
		expect(() =>
			resolveSafePath(BASE, "/etc/cron.d/x", { allowAbsolute: true }),
		).toThrow();
		expect(() =>
			resolveSafePath(BASE, `${BASE}-evil/a.yml`, { allowAbsolute: true }),
		).toThrow();
	});

	it("validates single path segments", () => {
		expect(isSafePathSegment("certificate-abc-123")).toBe(true);
		expect(isSafePathSegment("a/b")).toBe(false);
		expect(isSafePathSegment("..")).toBe(false);
		expect(isSafePathSegment("a$(id)")).toBe(false);
	});
});

describe("mount filePath validation", () => {
	const base = {
		type: "file" as const,
		mountPath: "/app/config.yml",
		serviceType: "application" as const,
		serviceId: "svc",
		content: "x",
	};

	it("accepts a relative file path", () => {
		expect(
			apiCreateMount.safeParse({ ...base, filePath: "config.yml" }).success,
		).toBe(true);
	});

	it.each(maliciousPaths.filter((p) => p !== ""))(
		"rejects filePath %j",
		(filePath) => {
			expect(apiCreateMount.safeParse({ ...base, filePath }).success).toBe(
				false,
			);
		},
	);

	it("quotes paths in the remote create-file command", () => {
		const command = getCreateFileCommand(BASE, "a b/c.yml", "data");
		expect(command).toContain(
			"mkdir -p '/etc/dokploy/applications/app/files/a b'",
		);
		expect(command).toContain(
			"> '/etc/dokploy/applications/app/files/a b/c.yml'",
		);
	});
});

describe("filesystem removal quoting", () => {
	beforeEach(() => vi.mocked(execAsync).mockClear());

	it("removeFileOrDirectory shell-quotes the path", async () => {
		await removeFileOrDirectory(`${BASE}/x$(touch /tmp/pwned)`);
		expect(execAsync).toHaveBeenCalledWith(
			`rm -rf '${BASE}/x$(touch /tmp/pwned)'`,
		);
	});

	it("removeDirectoryIfExistsContent shell-quotes the path", async () => {
		await removeDirectoryIfExistsContent(`${BASE}/x;id`);
		expect(execAsync).toHaveBeenCalledWith(`rm -rf ${quote([`${BASE}/x;id`])}`);
		expect(execAsync).not.toHaveBeenCalledWith(`rm -rf ${BASE}/x;id`);
	});
});

describe("settings.updateTraefikFile path validation", () => {
	const { MAIN_TRAEFIK_PATH } = paths();

	it("accepts files under the Traefik directory", () => {
		expect(
			apiModifyTraefikConfig.safeParse({
				path: `${MAIN_TRAEFIK_PATH}/dynamic/app.yml`,
				traefikConfig: "a: b",
			}).success,
		).toBe(true);
	});

	it.each([
		"/etc/cron.d/x",
		`${MAIN_TRAEFIK_PATH}/../../etc/cron.d/x`,
		`${MAIN_TRAEFIK_PATH}/dynamic/$(id).yml`,
		"../outside.yml",
	])("rejects %j", async (p) => {
		expect(
			apiModifyTraefikConfig.safeParse({ path: p, traefikConfig: "a: b" })
				.success,
		).toBe(false);
		await expect(writeTraefikConfigInPath(p, "a: b")).rejects.toThrow();
	});

	it("validates remote paths against the server Traefik directory", () => {
		expect(
			apiModifyTraefikConfig.safeParse({
				path: "/etc/dokploy/traefik/dynamic/app.yml",
				traefikConfig: "a: b",
				serverId: "srv",
			}).success,
		).toBe(true);
		expect(
			apiModifyTraefikConfig.safeParse({
				path: "/root/.ssh/authorized_keys",
				traefikConfig: "a: b",
				serverId: "srv",
			}).success,
		).toBe(false);
	});
});

describe("certificate path handling", () => {
	it("drops client-supplied certificatePath and organizationId", () => {
		const parsed = apiCreateCertificate.parse({
			name: "cert",
			certificateData: "crt",
			privateKey: "key",
			certificatePath: "$(touch /tmp/pwned)",
			organizationId: "other-org",
		});
		expect(parsed).not.toHaveProperty("certificatePath");
		expect(parsed).not.toHaveProperty("organizationId");
	});

	it("rejects unsafe stored certificate paths", () => {
		for (const value of ["../../x", "a$(id)", "a/b", "/etc"]) {
			expect(() => getCertificateDir(value, "srv")).toThrow();
		}
		expect(getCertificateDir("certificate-abc-123", "srv")).toBe(
			path.join(paths(true).CERTIFICATES_PATH, "certificate-abc-123"),
		);
	});

	it("never interpolates YAML or paths unquoted into the remote command", () => {
		const yaml = "certFile: /x/$(id)\n";
		const command = getCreateCertificateFilesCommand(
			"/etc/dokploy/traefik/dynamic/certificates/certificate-abc",
			"crt",
			"key",
			yaml,
		);
		expect(command).not.toContain("$(id)");
		expect(command).toContain(Buffer.from(yaml).toString("base64"));
		expect(command).toContain(
			"mkdir -p /etc/dokploy/traefik/dynamic/certificates/certificate-abc;",
		);
	});
});
