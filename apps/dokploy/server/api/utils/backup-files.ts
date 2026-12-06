import { normalizeS3Path } from "@dokploy/server/utils/backups/utils";
import { quote } from "shell-quote";
import { z } from "zod";

export const backupFilesSearchSchema = z
	.string()
	.max(255)
	.regex(/^[A-Za-z0-9._\-/ ]*$/, {
		message:
			"Search may only contain letters, numbers, spaces, '.', '_', '-' and '/'",
	});

export const parseBackupFilesSearch = (search: string) => {
	const lastSlashIndex = search.lastIndexOf("/");
	const baseDir =
		lastSlashIndex !== -1
			? normalizeS3Path(search.slice(0, lastSlashIndex + 1))
			: "";
	const searchTerm =
		lastSlashIndex !== -1 ? search.slice(lastSlashIndex + 1) : search;
	return { baseDir, searchTerm };
};

export const buildListBackupFilesCommand = (
	rcloneFlags: string[],
	bucket: string,
	baseDir: string,
) => {
	const bucketPath = `:s3:${bucket}`;
	const searchPath = baseDir ? `${bucketPath}/${baseDir}` : bucketPath;
	return `rclone lsjson ${rcloneFlags.join(" ")} ${quote([searchPath])} --no-mimetype --no-modtime 2>/dev/null`;
};
