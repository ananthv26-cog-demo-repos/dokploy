import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { paths } from "@dokploy/server/constants";
import {
	apiSaveBitbucketProvider,
	apiSaveBuildType,
	apiSaveGiteaProvider,
	apiSaveGithubProvider,
	apiSaveGitlabProvider,
	apiSaveGitProvider,
	apiUpdateApplication,
} from "@dokploy/server/db/schema";
import type { ApplicationNested } from "@dokploy/server/utils/builders";
import { getDockerCommand } from "@dokploy/server/utils/builders/docker-file";
import { getHerokuCommand } from "@dokploy/server/utils/builders/heroku";
import { getNixpacksCommand } from "@dokploy/server/utils/builders/nixpacks";
import { getPaketoCommand } from "@dokploy/server/utils/builders/paketo";
import { getRailpackCommand } from "@dokploy/server/utils/builders/railpack";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CODE_DIR = path.join(paths(false).APPLICATIONS_PATH, "test-app", "code");
const codePath = (...parts: string[]) => path.join(CODE_DIR, ...parts);

let workDir: string;
let marker: string;
let logFile: string;

beforeEach(() => {
	workDir = mkdtempSync(path.join(tmpdir(), "dokploy-builder-"));
	marker = path.join(workDir, "pwned");
	logFile = path.join(workDir, "calls.log");
});

afterEach(() => {
	rmSync(workDir, { recursive: true, force: true });
});

const payloads = () => [
	`x;touch ${marker};#`,
	`x$(touch ${marker})`,
	`x\`touch ${marker}\``,
	`x && touch ${marker}`,
	`x|touch ${marker}`,
	`x'; touch ${marker}; echo '`,
];

const createApplication = (
	overrides: Partial<ApplicationNested> = {},
): ApplicationNested =>
	({
		appName: "test-app",
		env: 'NODE_ENV=production\nQUOTED=it\'s "fine" $HOME',
		buildArgs: "",
		buildSecrets: "",
		sourceType: "github",
		buildType: "nixpacks",
		buildPath: "/",
		dockerfile: "Dockerfile",
		dockerContextPath: null,
		dockerBuildStage: null,
		herokuVersion: "24",
		railpackVersion: "0.15.4",
		publishDirectory: null,
		cleanCache: false,
		createEnvFile: false,
		serverId: null,
		buildServerId: null,
		environment: {
			env: "",
			project: { env: "" },
		},
		...overrides,
	}) as unknown as ApplicationNested;

/**
 * Runs a generated build script with every external tool replaced by a stub
 * that records the argv it received, one `tool<TAB>arg` line per argument.
 */
const runWithStubs = (script: string) => {
	const stubs = [
		"nixpacks",
		"pack",
		"railpack",
		"docker",
		"curl",
		"mkdir",
		"cd",
	]
		.map(
			(tool) =>
				`${tool}() { printf '${tool}\\t%s\\n' "$@" >> "$DOKPLOY_TEST_LOG"; printf '${tool}\\t--end--\\n' >> "$DOKPLOY_TEST_LOG"; }`,
		)
		.join("\n");
	execFileSync("bash", ["-c", `${stubs}\n${script}`], {
		env: { ...process.env, DOKPLOY_TEST_LOG: logFile },
		stdio: "pipe",
	});
	if (!existsSync(logFile)) return [] as string[][];
	const calls: string[][] = [];
	let current: string[] = [];
	for (const line of readFileSync(logFile, "utf8").split("\n")) {
		if (!line) continue;
		const [tool, ...rest] = line.split("\t");
		const arg = rest.join("\t");
		if (arg === "--end--") {
			calls.push([tool as string, ...current]);
			current = [];
		} else {
			current.push(arg);
		}
	}
	return calls;
};

const findCall = (calls: string[][], tool: string, firstArg?: string) =>
	calls.find(
		(c) => c[0] === tool && (firstArg === undefined || c[1] === firstArg),
	);

describe("builder commands quote tenant-controlled values", () => {
	it("nixpacks: buildPath is passed as a single argument", () => {
		for (const buildPath of payloads()) {
			const app = createApplication({ buildPath });
			const calls = runWithStubs(getNixpacksCommand(app));
			expect(existsSync(marker)).toBe(false);
			const call = findCall(calls, "nixpacks", "build");
			expect(call?.[2]).toBe(codePath(buildPath));
			expect(call).toContain("NODE_ENV=production");
			expect(call).toContain(`QUOTED=it's "fine" $HOME`);
			rmSync(logFile, { force: true });
		}
	});

	it("nixpacks: publishDirectory copy step is quoted", () => {
		for (const buildPath of payloads()) {
			const app = createApplication({ buildPath, publishDirectory: "dist" });
			const calls = runWithStubs(getNixpacksCommand(app));
			expect(existsSync(marker)).toBe(false);
			const cp = findCall(calls, "docker", "cp");
			expect(cp?.[3]).toBe(codePath(buildPath, "dist"));
			rmSync(logFile, { force: true });
		}
	});

	it("paketo: buildPath is passed as a single argument", () => {
		for (const buildPath of payloads()) {
			const app = createApplication({
				buildPath,
				buildType: "paketo_buildpacks",
			});
			const calls = runWithStubs(getPaketoCommand(app));
			expect(existsSync(marker)).toBe(false);
			const call = findCall(calls, "pack", "build");
			expect(call?.slice(1, 6)).toEqual([
				"build",
				"test-app",
				"--path",
				codePath(buildPath),
				"--builder",
			]);
			rmSync(logFile, { force: true });
		}
	});

	it("heroku: buildPath and herokuVersion are passed as single arguments", () => {
		for (const payload of payloads()) {
			const app = createApplication({
				buildPath: payload,
				herokuVersion: payload,
				buildType: "heroku_buildpacks",
			});
			const calls = runWithStubs(getHerokuCommand(app));
			expect(existsSync(marker)).toBe(false);
			const call = findCall(calls, "pack", "build");
			expect(call?.[4]).toBe(codePath(payload));
			expect(call?.[6]).toBe(`heroku/builder:${payload}`);
			rmSync(logFile, { force: true });
		}
	});

	it("railpack: buildPath and railpackVersion are passed as single arguments", () => {
		for (const payload of payloads()) {
			const app = createApplication({
				buildPath: payload,
				railpackVersion: payload,
				buildType: "railpack",
			});
			const script = `${getRailpackCommand(app)}\nprintf 'version\\t%s\\n' "$RAILPACK_VERSION" >> "$DOKPLOY_TEST_LOG"; printf 'version\\t--end--\\n' >> "$DOKPLOY_TEST_LOG"`;
			const calls = runWithStubs(script);
			expect(existsSync(marker)).toBe(false);
			const dir = codePath(payload);
			const prepare = findCall(calls, "railpack", "prepare");
			expect(prepare?.[2]).toBe(dir);
			const build = calls.find(
				(c) => c[0] === "docker" && c[1] === "buildx" && c[2] === "build",
			);
			expect(build?.at(-1)).toBe(dir);
			expect(build).toContain(
				`BUILDKIT_SYNTAX=ghcr.io/railwayapp/railpack-frontend:v${payload}`,
			);
			expect(findCall(calls, "version")?.[1]).toBe(payload);
			rmSync(logFile, { force: true });
		}
	});

	it("dockerfile: dockerfile, buildPath, dockerBuildStage and dockerContextPath are quoted", () => {
		for (const payload of payloads()) {
			const app = createApplication({
				buildType: "dockerfile",
				buildPath: payload,
				dockerfile: payload,
				dockerBuildStage: payload,
				dockerContextPath: payload,
				buildArgs: "ARG1=a b;c",
			});
			const calls = runWithStubs(getDockerCommand(app));
			expect(existsSync(marker)).toBe(false);
			expect(findCall(calls, "cd")?.[1]).toBe(codePath(payload));
			const build = findCall(calls, "docker", "build");
			const fIndex = build?.indexOf("-f") ?? -1;
			expect(build?.[fIndex + 1]).toBe(codePath(payload, payload));
			const targetIndex = build?.indexOf("--target") ?? -1;
			expect(build?.[targetIndex + 1]).toBe(payload);
			expect(build).toContain("ARG1=a b;c");
			rmSync(logFile, { force: true });
		}
	});
});

describe("application schemas reject unsafe build fields", () => {
	const unsafePaths = [
		"x;id",
		"$(id)",
		"`id`",
		"a b",
		"a|b",
		"../../etc",
		"apps/../../x",
		"..",
	];
	const safePaths = [
		"/",
		"",
		"apps/web",
		"./apps/web",
		"/packages/@scope/app+1",
	];

	const providerCases = [
		{
			schema: apiSaveGithubProvider,
			field: "buildPath",
			base: {
				applicationId: "a",
				repository: "r",
				owner: "o",
				githubId: "g",
				branch: "main",
			},
		},
		{
			schema: apiSaveGitlabProvider,
			field: "gitlabBuildPath",
			base: {
				applicationId: "a",
				gitlabOwner: "o",
				gitlabRepository: "r",
				gitlabId: "g",
				gitlabProjectId: 1,
				gitlabPathNamespace: "o/r",
				gitlabBranch: "main",
			},
		},
		{
			schema: apiSaveBitbucketProvider,
			field: "bitbucketBuildPath",
			base: {
				applicationId: "a",
				bitbucketOwner: "o",
				bitbucketRepository: "r",
				bitbucketRepositorySlug: "r",
				bitbucketId: "b",
				bitbucketBranch: "main",
			},
		},
		{
			schema: apiSaveGiteaProvider,
			field: "giteaBuildPath",
			base: {
				applicationId: "a",
				giteaOwner: "o",
				giteaRepository: "r",
				giteaId: "g",
				giteaBranch: "main",
			},
		},
		{
			schema: apiSaveGitProvider,
			field: "customGitBuildPath",
			base: {
				applicationId: "a",
				customGitUrl: "https://example.com/r.git",
				customGitBranch: "main",
				watchPaths: [],
				enableSubmodules: false,
			},
		},
	] as const;

	for (const { schema, field, base } of providerCases) {
		it(`validates ${field}`, () => {
			for (const value of unsafePaths) {
				expect(
					schema.safeParse({ ...base, [field]: value }).success,
					`${field}=${value}`,
				).toBe(false);
			}
			for (const value of safePaths) {
				expect(
					schema.safeParse({ ...base, [field]: value }).success,
					`${field}=${value}`,
				).toBe(true);
			}
		});
	}

	const buildTypeBase = {
		applicationId: "a",
		buildType: "dockerfile" as const,
		dockerfile: "Dockerfile",
		dockerContextPath: null,
		dockerBuildStage: null,
		herokuVersion: null,
		railpackVersion: null,
		publishDirectory: null,
		isStaticSpa: null,
	};

	it("accepts the values the dashboard sends", () => {
		expect(apiSaveBuildType.safeParse(buildTypeBase).success).toBe(true);
		expect(
			apiSaveBuildType.safeParse({
				...buildTypeBase,
				dockerfile: "docker/Dockerfile.prod",
				dockerContextPath: "./apps/api",
				dockerBuildStage: "runner",
				herokuVersion: "24",
				railpackVersion: "0.15.4",
			}).success,
		).toBe(true);
		expect(
			apiSaveBuildType.safeParse({
				...buildTypeBase,
				dockerContextPath: "",
				dockerBuildStage: "",
				herokuVersion: "",
			}).success,
		).toBe(true);
	});

	it.each([
		["dockerfile", "Dockerfile;id"],
		["dockerfile", "../../../etc/passwd"],
		["dockerContextPath", "$(id)"],
		["dockerContextPath", "../.."],
		["dockerBuildStage", "runner;id"],
		["dockerBuildStage", "-x"],
		["herokuVersion", "24;id"],
		["herokuVersion", "24 --foo"],
		["railpackVersion", "0.15.4;id"],
		["railpackVersion", "latest"],
	])("rejects %s=%s", (field, value) => {
		expect(
			apiSaveBuildType.safeParse({ ...buildTypeBase, [field]: value }).success,
		).toBe(false);
		expect(
			apiUpdateApplication.safeParse({ applicationId: "a", [field]: value })
				.success,
		).toBe(false);
	});
});
