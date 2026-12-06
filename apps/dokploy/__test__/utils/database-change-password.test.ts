import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	apiCreateMariaDB,
	apiCreateMongo,
	apiCreateMySql,
	apiCreatePostgres,
	apiUpdateMariaDB,
	apiUpdateMongo,
	apiUpdateMySql,
	apiUpdatePostgres,
} from "@dokploy/server/db/schema";
import {
	getMongoChangePasswordCommand,
	getMysqlChangePasswordCommand,
	getPostgresChangePasswordCommand,
	getRedisChangePasswordCommand,
} from "@dokploy/server/utils/databases/change-password";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

let workDir: string;
let marker: string;

const run = (command: string) => {
	const binDir = path.join(workDir, "bin");
	execFileSync("mkdir", ["-p", binDir]);
	const fakeDocker = path.join(binDir, "docker");
	// `docker ps` returns a fake container id; `docker exec` prints its argv as JSON.
	writeFileSync(
		fakeDocker,
		`#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "ps") { process.stdout.write("abc123\\n"); process.exit(0); }
process.stdout.write(JSON.stringify(args));
`,
	);
	chmodSync(fakeDocker, 0o755);
	const out = execFileSync("bash", ["-c", command], {
		env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` },
		encoding: "utf8",
	});
	return JSON.parse(out) as string[];
};

const payloads = () => [
	`a$(touch ${marker})`,
	`a\`touch ${marker}\``,
	`a';touch ${marker};'`,
	`a";touch ${marker};"`,
];

beforeEach(() => {
	workDir = mkdtempSync(path.join(tmpdir(), "dokploy-chpw-"));
	marker = path.join(workDir, "pwned");
});

afterEach(() => {
	rmSync(workDir, { recursive: true, force: true });
});

describe("changePassword command builders", () => {
	test("postgres passes the password as a single argv entry", () => {
		const password = `x\`touch ${marker}\`y`;
		const args = run(
			getPostgresChangePasswordCommand({
				appName: "postgres-app",
				databaseUser: "postgres",
				newPassword: password,
			}),
		);
		expect(existsSync(marker)).toBe(false);
		expect(args).toEqual([
			"exec",
			"abc123",
			"psql",
			"-U",
			"postgres",
			"-c",
			`ALTER USER "postgres" WITH PASSWORD 'x\`touch ${marker}\`y';`,
		]);
	});

	test.each(["mysql", "mariadb"] as const)(
		"%s does not let stored or new passwords reach the shell",
		(client) => {
			for (const payload of payloads()) {
				const args = run(
					getMysqlChangePasswordCommand({
						appName: "my-app",
						client,
						rootPassword: payload,
						targetUser: "app_user",
						newPassword: payload,
					}),
				);
				expect(existsSync(marker)).toBe(false);
				expect(args.slice(0, 6)).toEqual([
					"exec",
					"abc123",
					client,
					"-u",
					"root",
					`-p${payload}`,
				]);
				expect(args[6]).toBe("-e");
				expect(args).toHaveLength(8);
			}
		},
	);

	test("mysql escapes quotes in the SQL string literal", () => {
		const args = run(
			getMysqlChangePasswordCommand({
				appName: "my-app",
				client: "mysql",
				rootPassword: "root",
				targetUser: "root",
				newPassword: "a'b\\c",
			}),
		);
		expect(args[7]).toBe(
			"ALTER USER 'root'@'%' IDENTIFIED BY 'a\\'b\\\\c'; FLUSH PRIVILEGES;",
		);
	});

	test("mongo passes user and passwords as argv and JS literals", () => {
		const payload = `a\`touch ${marker}\`'");`;
		const args = run(
			getMongoChangePasswordCommand({
				appName: "mongo-app",
				databaseUser: "mongo",
				databasePassword: payload,
				newPassword: payload,
			}),
		);
		expect(existsSync(marker)).toBe(false);
		expect(args).toEqual([
			"exec",
			"abc123",
			"mongosh",
			"-u",
			"mongo",
			"-p",
			payload,
			"--authenticationDatabase",
			"admin",
			"--eval",
			`db.getSiblingDB('admin').changeUserPassword("mongo", ${JSON.stringify(payload)})`,
		]);
	});

	test("redis does not let the stored password reach the shell", () => {
		for (const payload of payloads()) {
			const args = run(
				getRedisChangePasswordCommand({
					appName: "redis-app",
					databasePassword: payload,
					newPassword: payload,
				}),
			);
			expect(existsSync(marker)).toBe(false);
			expect(args).toEqual([
				"exec",
				"abc123",
				"redis-cli",
				"-a",
				payload,
				"CONFIG",
				"SET",
				"requirepass",
				payload,
			]);
		}
	});

	test("appName cannot inject into the container lookup", () => {
		run(
			getRedisChangePasswordCommand({
				appName: `x"$(touch ${marker})"`,
				databasePassword: "p",
				newPassword: "q",
			}),
		);
		expect(existsSync(marker)).toBe(false);
	});

	test("builders reject a stored databaseUser with shell or SQL metacharacters", () => {
		for (const payload of payloads()) {
			expect(() =>
				getPostgresChangePasswordCommand({
					appName: "a",
					databaseUser: payload,
					newPassword: "p",
				}),
			).toThrow(/Database user/);
			expect(() =>
				getMysqlChangePasswordCommand({
					appName: "a",
					client: "mysql",
					rootPassword: "r",
					targetUser: payload,
					newPassword: "p",
				}),
			).toThrow(/Database user/);
			expect(() =>
				getMongoChangePasswordCommand({
					appName: "a",
					databaseUser: payload,
					databasePassword: "r",
					newPassword: "p",
				}),
			).toThrow(/Database user/);
		}
	});
});

describe("databaseUser validation", () => {
	const schemas = {
		apiCreatePostgres,
		apiUpdatePostgres,
		apiCreateMySql,
		apiUpdateMySql,
		apiCreateMariaDB,
		apiUpdateMariaDB,
		apiCreateMongo,
		apiUpdateMongo,
	};

	test.each(Object.entries(schemas))(
		"%s rejects shell metacharacters in databaseUser",
		(_name, schema) => {
			const userShape = (schema as any).shape.databaseUser;
			for (const payload of payloads()) {
				expect(userShape.safeParse(payload).success).toBe(false);
			}
			for (const valid of ["postgres", "app_user", "app-user.1"]) {
				expect(userShape.safeParse(valid).success).toBe(true);
			}
		},
	);
});
