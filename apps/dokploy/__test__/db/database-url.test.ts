import {
	DEV_POSTGRES_PASSWORD,
	POSTGRES_MIGRATION_SCRIPT_URL,
	resolveDatabaseUrl,
} from "@dokploy/server/db/constants";
import { describe, expect, it, vi } from "vitest";

describe("resolveDatabaseUrl", () => {
	it("uses DATABASE_URL when set", () => {
		expect(
			resolveDatabaseUrl({
				NODE_ENV: "production",
				DATABASE_URL: "postgres://u:p@db:5432/x",
			}),
		).toBe("postgres://u:p@db:5432/x");
	});

	it("builds the URL from POSTGRES_PASSWORD_FILE in production", () => {
		const readSecretFile = vi.fn(() => "s3cr3t/with@chars");
		const url = resolveDatabaseUrl(
			{
				NODE_ENV: "production",
				POSTGRES_PASSWORD_FILE: "/run/secrets/dokploy_postgres_password",
			},
			readSecretFile,
		);

		expect(readSecretFile).toHaveBeenCalledWith(
			"/run/secrets/dokploy_postgres_password",
		);
		expect(url).toBe(
			`postgres://dokploy:${encodeURIComponent("s3cr3t/with@chars")}@dokploy-postgres:5432/dokploy`,
		);
		expect(url).not.toContain(DEV_POSTGRES_PASSWORD);
	});

	it("honours POSTGRES_USER/HOST/PORT/DB overrides", () => {
		expect(
			resolveDatabaseUrl(
				{
					NODE_ENV: "production",
					POSTGRES_PASSWORD_FILE: "/secret",
					POSTGRES_USER: "admin",
					POSTGRES_HOST: "pg",
					POSTGRES_PORT: "6543",
					POSTGRES_DB: "app",
				},
				() => "pw",
			),
		).toBe("postgres://admin:pw@pg:6543/app");
	});

	it("rejects an empty password secret", () => {
		expect(() =>
			resolveDatabaseUrl(
				{ NODE_ENV: "production", POSTGRES_PASSWORD_FILE: "/secret" },
				() => "",
			),
		).toThrow(/is empty/);
	});

	it("fails closed in production when no database secret is configured", () => {
		expect(() => resolveDatabaseUrl({ NODE_ENV: "production" })).toThrow(
			/Refusing to start/,
		);
	});

	it("points production operators at the Docker Secrets migration script", () => {
		expect(() => resolveDatabaseUrl({ NODE_ENV: "production" })).toThrow(
			POSTGRES_MIGRATION_SCRIPT_URL,
		);
	});

	it("never returns the shared default password in production", () => {
		let url: string | undefined;
		try {
			url = resolveDatabaseUrl({ NODE_ENV: "production" });
		} catch {}
		expect(url).toBeUndefined();
	});

	it("returns a password-less placeholder during `next build`", () => {
		const url = resolveDatabaseUrl({
			NODE_ENV: "production",
			NEXT_PHASE: "phase-production-build",
		});
		expect(url).toBe("postgres://dokploy@dokploy-postgres:5432/dokploy");
		expect(url).not.toContain(DEV_POSTGRES_PASSWORD);
	});

	it.each(["development", "test", undefined] as const)(
		"keeps the localhost dev default when NODE_ENV=%s",
		(NODE_ENV) => {
			expect(resolveDatabaseUrl({ NODE_ENV } as NodeJS.ProcessEnv)).toBe(
				`postgres://dokploy:${DEV_POSTGRES_PASSWORD}@localhost:5432/dokploy`,
			);
		},
	);
});
