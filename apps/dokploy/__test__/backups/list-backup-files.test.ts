import { execSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	backupFilesSearchSchema,
	buildListBackupFilesCommand,
	parseBackupFilesSearch,
} from "@/server/api/utils/backup-files";

const flags = ["--s3-provider=AWS", '--s3-access-key-id="key"'];

describe("backupFilesSearchSchema", () => {
	it.each([
		"",
		"app-name/",
		"app-name/2024-01-01T00-00-00-000Z.sql.gz",
		"my app/prefix/backup_1.bson.gz",
	])("accepts legitimate search %j", (search) => {
		expect(backupFilesSearchSchema.safeParse(search).success).toBe(true);
	});

	it.each([
		"$(id)/",
		"`id`/",
		'a"; id; echo "/',
		"a'; id; echo '/",
		"a;id/",
		"a|id/",
		"a&id/",
		"a$HOME/",
		"a\nid/",
		"a>/tmp/x/",
	])("rejects shell metacharacters in %j", (search) => {
		expect(backupFilesSearchSchema.safeParse(search).success).toBe(false);
	});

	it("rejects searches longer than 255 characters", () => {
		expect(backupFilesSearchSchema.safeParse("a".repeat(256)).success).toBe(
			false,
		);
	});
});

describe("parseBackupFilesSearch", () => {
	it("splits the directory from the search term", () => {
		expect(parseBackupFilesSearch("app/sub/file")).toEqual({
			baseDir: "app/sub/",
			searchTerm: "file",
		});
		expect(parseBackupFilesSearch("file")).toEqual({
			baseDir: "",
			searchTerm: "file",
		});
	});
});

describe("buildListBackupFilesCommand", () => {
	let dir: string;
	let marker: string;

	beforeEach(() => {
		dir = mkdtempSync(path.join(tmpdir(), "list-backup-files-"));
		marker = path.join(dir, "pwned");
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	const runWithFakeRclone = (command: string) =>
		execSync(command.replace(/^rclone /, "printf '%s\\n' "), {
			shell: "/bin/sh",
			encoding: "utf8",
		});

	it("lists the bucket root when no directory is given", () => {
		const command = buildListBackupFilesCommand(flags, "bucket", "");
		expect(command.startsWith(`rclone lsjson ${flags.join(" ")} `)).toBe(true);
		expect(runWithFakeRclone(command).split("\n")).toContain(":s3:bucket");
	});

	it("passes paths with spaces as a single argument", () => {
		const out = runWithFakeRclone(
			buildListBackupFilesCommand([], "bucket", "my app/"),
		);
		expect(out.split("\n")).toContain(":s3:bucket/my app/");
	});

	it.each([
		["command substitution", (m: string) => `$(touch ${m})/`],
		["backticks", (m: string) => `\`touch ${m}\`/`],
		["double-quote breakout", (m: string) => `x" ; touch ${m} ; echo "/`],
		["single-quote breakout", (m: string) => `x' ; touch ${m} ; echo '/`],
	])("does not execute %s in the path", (_name, payload) => {
		const baseDir = payload(marker);
		const out = runWithFakeRclone(
			buildListBackupFilesCommand([], "bucket", baseDir),
		);
		expect(existsSync(marker)).toBe(false);
		expect(out.split("\n")).toContain(`:s3:bucket/${baseDir}`);
	});

	it("does not execute shell syntax in the bucket name", () => {
		const bucket = `b$(touch ${marker})`;
		const out = runWithFakeRclone(
			buildListBackupFilesCommand([], bucket, "app/"),
		);
		expect(existsSync(marker)).toBe(false);
		expect(out.split("\n")).toContain(`:s3:${bucket}/app/`);
	});
});
