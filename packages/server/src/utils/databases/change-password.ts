import { TRPCError } from "@trpc/server";
import { quote } from "shell-quote";
import {
	DATABASE_USER_MESSAGE,
	DATABASE_USER_REGEX,
} from "../../db/schema/utils";

/**
 * Builds the shell commands used by the `changePassword` mutations.
 *
 * Every value (app name, user, passwords, SQL/JS statement) is passed to
 * `docker exec` as a single shell-quoted argv entry, so no stored or
 * user-supplied value is ever parsed by the shell. Identifiers are checked
 * against DATABASE_USER_REGEX and string literals are escaped for the
 * target database, so values cannot break out of the SQL/JS statement.
 */

const assertDatabaseUser = (databaseUser: string) => {
	if (!DATABASE_USER_REGEX.test(databaseUser)) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: `Cannot change password: ${DATABASE_USER_MESSAGE}`,
		});
	}
	return databaseUser;
};

const sqlStringLiteral = (value: string) => `'${value.replace(/'/g, "''")}'`;

const mysqlStringLiteral = (value: string) =>
	`'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

export const buildServiceContainerExecCommand = (
	appName: string,
	args: string[],
) => {
	const filter = quote([`label=com.docker.swarm.service.name=${appName}`]);
	const notFound = quote([`No running container found for ${appName}`]);
	return `
CONTAINER_ID=$(docker ps -q --filter status=running --filter ${filter} | head -n 1)
if [ -z "$CONTAINER_ID" ]; then
	echo ${notFound} >&2
	exit 1
fi
docker exec "$CONTAINER_ID" ${quote(args)}
`;
};

export const getPostgresChangePasswordCommand = ({
	appName,
	databaseUser,
	newPassword,
}: {
	appName: string;
	databaseUser: string;
	newPassword: string;
}) => {
	const user = assertDatabaseUser(databaseUser);
	const sql = `ALTER USER "${user}" WITH PASSWORD ${sqlStringLiteral(newPassword)};`;
	return buildServiceContainerExecCommand(appName, [
		"psql",
		"-U",
		user,
		"-c",
		sql,
	]);
};

export const getMysqlChangePasswordCommand = ({
	appName,
	client,
	rootPassword,
	targetUser,
	newPassword,
}: {
	appName: string;
	client: "mysql" | "mariadb";
	rootPassword: string;
	targetUser: string;
	newPassword: string;
}) => {
	const user = assertDatabaseUser(targetUser);
	const sql = `ALTER USER '${user}'@'%' IDENTIFIED BY ${mysqlStringLiteral(newPassword)}; FLUSH PRIVILEGES;`;
	return buildServiceContainerExecCommand(appName, [
		client,
		"-u",
		"root",
		`-p${rootPassword}`,
		"-e",
		sql,
	]);
};

export const getMongoChangePasswordCommand = ({
	appName,
	databaseUser,
	databasePassword,
	newPassword,
}: {
	appName: string;
	databaseUser: string;
	databasePassword: string;
	newPassword: string;
}) => {
	const user = assertDatabaseUser(databaseUser);
	const script = `db.getSiblingDB('admin').changeUserPassword(${JSON.stringify(user)}, ${JSON.stringify(newPassword)})`;
	return buildServiceContainerExecCommand(appName, [
		"mongosh",
		"-u",
		user,
		"-p",
		databasePassword,
		"--authenticationDatabase",
		"admin",
		"--eval",
		script,
	]);
};

export const getRedisChangePasswordCommand = ({
	appName,
	databasePassword,
	newPassword,
}: {
	appName: string;
	databasePassword: string;
	newPassword: string;
}) =>
	buildServiceContainerExecCommand(appName, [
		"redis-cli",
		"-a",
		databasePassword,
		"CONFIG",
		"SET",
		"requirepass",
		newPassword,
	]);
