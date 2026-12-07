import fs from "node:fs";

export const {
	DATABASE_URL,
	POSTGRES_PASSWORD_FILE,
	POSTGRES_USER = "dokploy",
	POSTGRES_DB = "dokploy",
	POSTGRES_HOST = "dokploy-postgres",
	POSTGRES_PORT = "5432",
} = process.env;

/** Local development only; never used when NODE_ENV=production. */
export const DEV_POSTGRES_PASSWORD = "amukds4wi9001583845717ad2";

export const POSTGRES_MIGRATION_SCRIPT_URL =
	"https://dokploy.com/security/0.26.6.sh";

export function readSecret(path: string): string {
	try {
		return fs.readFileSync(path, "utf8").trim();
	} catch {
		throw new Error(`Cannot read secret at ${path}`);
	}
}

export function resolveDatabaseUrl(
	env: NodeJS.ProcessEnv,
	readSecretFile: (path: string) => string = readSecret,
): string {
	const {
		DATABASE_URL,
		POSTGRES_PASSWORD_FILE,
		POSTGRES_USER = "dokploy",
		POSTGRES_DB = "dokploy",
		POSTGRES_HOST = "dokploy-postgres",
		POSTGRES_PORT = "5432",
	} = env;

	if (DATABASE_URL) {
		return DATABASE_URL;
	}

	if (POSTGRES_PASSWORD_FILE) {
		const password = readSecretFile(POSTGRES_PASSWORD_FILE);
		if (!password) {
			throw new Error(
				`Postgres password secret at ${POSTGRES_PASSWORD_FILE} is empty`,
			);
		}
		return `postgres://${POSTGRES_USER}:${encodeURIComponent(
			password,
		)}@${POSTGRES_HOST}:${POSTGRES_PORT}/${POSTGRES_DB}`;
	}

	if (env.NEXT_PHASE === "phase-production-build") {
		// `next build` evaluates server modules without runtime secrets; this URL carries no password.
		return `postgres://${POSTGRES_USER}@${POSTGRES_HOST}:${POSTGRES_PORT}/${POSTGRES_DB}`;
	}

	if (env.NODE_ENV === "production") {
		throw new Error(`
[INSECURE DATABASE CONFIG] Refusing to start: neither DATABASE_URL nor POSTGRES_PASSWORD_FILE is set.
The legacy hardcoded database password is shared by every Dokploy install and is no longer accepted in production.

Migrate to Docker Secrets (generates a unique password and sets POSTGRES_PASSWORD_FILE) by running on your server:
  curl -sSL ${POSTGRES_MIGRATION_SCRIPT_URL} | bash
`);
	}

	return `postgres://dokploy:${DEV_POSTGRES_PASSWORD}@localhost:5432/dokploy`;
}

export const dbUrl: string = resolveDatabaseUrl(process.env);
