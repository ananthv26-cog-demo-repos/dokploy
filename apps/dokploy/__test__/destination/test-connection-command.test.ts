import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	buildTestConnectionCommand,
	shellEscape,
} from "@/server/api/utils/destination-test-connection";

const baseInput = {
	accessKey: "AKIAEXAMPLE",
	secretAccessKey: "secret/Key+123",
	region: "us-east-1",
	endpoint: "https://s3.amazonaws.com",
	bucket: "my-bucket",
	provider: "AWS",
	additionalFlags: ["--s3-sign-accept-encoding=false"],
};

// Run the command through /bin/sh (like execAsync) with `rclone` swapped for
// printf so we can see the exact argv rclone would receive.
const shellArgv = (command: string) => {
	const script = command.replace(/^rclone /, "printf '%s\\n' ");
	return execFileSync("/bin/sh", ["-c", script], { encoding: "utf8" })
		.split("\n")
		.slice(0, -1);
};

describe("shellEscape", () => {
	test("wraps values in single quotes and escapes embedded single quotes", () => {
		expect(shellEscape("abc")).toBe("'abc'");
		expect(shellEscape("")).toBe("''");
		expect(shellEscape("a'b")).toBe("'a'\\''b'");
	});
});

describe("buildTestConnectionCommand", () => {
	let dir: string;
	let marker: string;

	beforeEach(() => {
		dir = mkdtempSync(path.join(tmpdir(), "dokploy-dest-test-"));
		marker = path.join(dir, "pwned");
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	test("builds the expected rclone command for benign input", () => {
		expect(buildTestConnectionCommand(baseInput)).toBe(
			"rclone ls --s3-provider='AWS' --s3-access-key-id='AKIAEXAMPLE' " +
				"--s3-secret-access-key='secret/Key+123' --s3-region='us-east-1' " +
				"--s3-endpoint='https://s3.amazonaws.com' --s3-no-check-bucket " +
				"--s3-force-path-style --retries 1 --low-level-retries 1 " +
				"--timeout 10s --contimeout 5s '--s3-sign-accept-encoding=false' " +
				"':s3:my-bucket'",
		);
	});

	test("passes benign values to rclone unchanged", () => {
		expect(shellArgv(buildTestConnectionCommand(baseInput))).toEqual([
			"ls",
			"--s3-provider=AWS",
			"--s3-access-key-id=AKIAEXAMPLE",
			"--s3-secret-access-key=secret/Key+123",
			"--s3-region=us-east-1",
			"--s3-endpoint=https://s3.amazonaws.com",
			"--s3-no-check-bucket",
			"--s3-force-path-style",
			"--retries",
			"1",
			"--low-level-retries",
			"1",
			"--timeout",
			"10s",
			"--contimeout",
			"5s",
			"--s3-sign-accept-encoding=false",
			":s3:my-bucket",
		]);
	});

	test("omits the provider flag when no provider is set", () => {
		const command = buildTestConnectionCommand({ ...baseInput, provider: "" });
		expect(command).not.toContain("--s3-provider");
	});

	const fields = [
		"accessKey",
		"secretAccessKey",
		"region",
		"endpoint",
		"bucket",
		"provider",
	] as const;

	const payloads = (file: string) => [
		`a"; touch ${file}; echo "`,
		`$(touch ${file})`,
		`\`touch ${file}\``,
		`a'; touch ${file}; echo '`,
		`a' && touch ${file} #`,
		`a\ntouch ${file}`,
	];

	for (const field of fields) {
		test(`does not execute shell metacharacters in ${field}`, () => {
			for (const payload of payloads(marker)) {
				const command = buildTestConnectionCommand({
					...baseInput,
					[field]: payload,
				});
				const argv = shellArgv(command);
				expect(existsSync(marker)).toBe(false);
				const expected =
					field === "bucket"
						? `:s3:${payload}`
						: `--s3-${
								{
									accessKey: "access-key-id",
									secretAccessKey: "secret-access-key",
									region: "region",
									endpoint: "endpoint",
									provider: "provider",
								}[field]
							}=${payload}`;
				expect(argv.join("\n")).toContain(expected);
			}
		});
	}
});
