import { readSecret } from "../db/constants";

// Publicly known value: only acceptable for local development and tests.
const DEV_ONLY_AUTH_SECRET = "better-auth-secret-123456789";

const INSECURE_FALLBACK_ENVS = new Set(["development", "test"]);

export function resolveBetterAuthSecret(
	env: NodeJS.ProcessEnv = process.env,
): string {
	if (env.BETTER_AUTH_SECRET) {
		return env.BETTER_AUTH_SECRET;
	}
	if (env.BETTER_AUTH_SECRET_FILE) {
		return readSecret(env.BETTER_AUTH_SECRET_FILE);
	}
	if (env.NODE_ENV && INSECURE_FALLBACK_ENVS.has(env.NODE_ENV)) {
		return DEV_ONLY_AUTH_SECRET;
	}
	throw new Error(`
[AUTH CONFIG] BETTER_AUTH_SECRET is not set via environment variable or Docker secret (BETTER_AUTH_SECRET_FILE).
Refusing to start: the previous hardcoded default is public and allows session forgery.

Please migrate to Docker Secrets:
  curl -sSL https://dokploy.com/security/0.29.3.sh | bash
`);
}

export const betterAuthSecret = resolveBetterAuthSecret();
