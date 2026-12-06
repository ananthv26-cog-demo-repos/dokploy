export const shellEscape = (value: string) =>
	`'${value.replace(/'/g, "'\\''")}'`;

interface TestConnectionInput {
	accessKey: string;
	secretAccessKey: string;
	region: string;
	endpoint: string;
	bucket: string;
	provider?: string | null;
	additionalFlags?: string[] | null;
}

export const buildTestConnectionCommand = ({
	accessKey,
	secretAccessKey,
	region,
	endpoint,
	bucket,
	provider,
	additionalFlags,
}: TestConnectionInput) => {
	const rcloneFlags = [
		`--s3-access-key-id=${shellEscape(accessKey)}`,
		`--s3-secret-access-key=${shellEscape(secretAccessKey)}`,
		`--s3-region=${shellEscape(region)}`,
		`--s3-endpoint=${shellEscape(endpoint)}`,
		"--s3-no-check-bucket",
		"--s3-force-path-style",
		"--retries 1",
		"--low-level-retries 1",
		"--timeout 10s",
		"--contimeout 5s",
	];
	if (provider) {
		rcloneFlags.unshift(`--s3-provider=${shellEscape(provider)}`);
	}
	if (additionalFlags?.length) {
		rcloneFlags.push(...additionalFlags.map(shellEscape));
	}
	return `rclone ls ${rcloneFlags.join(" ")} ${shellEscape(`:s3:${bucket}`)}`;
};
