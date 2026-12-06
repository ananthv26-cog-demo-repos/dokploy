import { realpath } from "node:fs/promises";
import path from "node:path";
import { paths } from "@dokploy/server/constants";
import { db } from "@dokploy/server/db";
import { deployments } from "@dokploy/server/db/schema";
import {
	checkPermission,
	checkServicePermissionAndAccess,
	findMemberByUserId,
	type PermissionCtx,
} from "@dokploy/server/services/permission";
import { and, eq } from "drizzle-orm";

export class DeploymentLogAccessError extends Error {}

const deny = (message = "Unauthorized"): never => {
	throw new DeploymentLogAccessError(message);
};

const LOG_PATH_PATTERN = /^[\w/. :[\]-]{1,500}$/;

const withOrganization = {
	environment: {
		columns: { environmentId: true },
		with: { project: { columns: { organizationId: true } } },
	},
} as const;

const withApplicationOrganization = {
	columns: { applicationId: true, serverId: true, buildServerId: true },
	with: withOrganization,
} as const;

const findDeploymentForLogStream = async (
	deploymentId: string | null,
	logPath: string | null,
) => {
	const conditions = [
		deploymentId ? eq(deployments.deploymentId, deploymentId) : undefined,
		logPath ? eq(deployments.logPath, logPath) : undefined,
	].filter((condition) => condition !== undefined);

	if (conditions.length === 0) {
		return undefined;
	}

	return db.query.deployments.findFirst({
		where: and(...conditions),
		with: {
			application: withApplicationOrganization,
			compose: {
				columns: { composeId: true, serverId: true },
				with: withOrganization,
			},
			server: { columns: { serverId: true, organizationId: true } },
			previewDeployment: {
				columns: { previewDeploymentId: true },
				with: { application: withApplicationOrganization },
			},
			schedule: {
				columns: { scheduleId: true, organizationId: true },
				with: {
					application: withApplicationOrganization,
					compose: {
						columns: { composeId: true, serverId: true },
						with: withOrganization,
					},
					server: { columns: { serverId: true, organizationId: true } },
				},
			},
			backup: {
				columns: { backupId: true, userId: true },
				with: {
					postgres: {
						columns: { postgresId: true, serverId: true },
						with: withOrganization,
					},
					mysql: {
						columns: { mysqlId: true, serverId: true },
						with: withOrganization,
					},
					mariadb: {
						columns: { mariadbId: true, serverId: true },
						with: withOrganization,
					},
					mongo: {
						columns: { mongoId: true, serverId: true },
						with: withOrganization,
					},
					libsql: {
						columns: { libsqlId: true, serverId: true },
						with: withOrganization,
					},
					compose: {
						columns: { composeId: true, serverId: true },
						with: withOrganization,
					},
				},
			},
			volumeBackup: {
				columns: { volumeBackupId: true },
				with: {
					application: withApplicationOrganization,
					postgres: {
						columns: { postgresId: true, serverId: true },
						with: withOrganization,
					},
					mysql: {
						columns: { mysqlId: true, serverId: true },
						with: withOrganization,
					},
					mariadb: {
						columns: { mariadbId: true, serverId: true },
						with: withOrganization,
					},
					mongo: {
						columns: { mongoId: true, serverId: true },
						with: withOrganization,
					},
					redis: {
						columns: { redisId: true, serverId: true },
						with: withOrganization,
					},
					libsql: {
						columns: { libsqlId: true, serverId: true },
						with: withOrganization,
					},
					compose: {
						columns: { composeId: true, serverId: true },
						with: withOrganization,
					},
				},
			},
		},
	});
};

type LogDeployment = NonNullable<
	Awaited<ReturnType<typeof findDeploymentForLogStream>>
>;

type OwningService = {
	serviceId: string;
	organizationId: string | null | undefined;
	serverIds: (string | null | undefined)[];
};

type ServiceRecord = {
	serverId?: string | null;
	buildServerId?: string | null;
	environment?: { project?: { organizationId: string } | null } | null;
} | null;

const toOwningService = (
	serviceId: string | null | undefined,
	service: ServiceRecord | undefined,
): OwningService | null => {
	if (!serviceId || !service) {
		return null;
	}
	return {
		serviceId,
		organizationId: service.environment?.project?.organizationId,
		serverIds: [service.serverId, service.buildServerId],
	};
};

const firstOwningService = (
	candidates: [string | null | undefined, ServiceRecord | undefined][],
) => {
	for (const [serviceId, service] of candidates) {
		const owner = toOwningService(serviceId, service);
		if (owner) {
			return owner;
		}
	}
	return null;
};

const resolveOwningService = (deployment: LogDeployment) => {
	const { schedule, backup, volumeBackup, previewDeployment } = deployment;
	return firstOwningService([
		[deployment.applicationId, deployment.application],
		[deployment.composeId, deployment.compose],
		[
			previewDeployment?.application?.applicationId,
			previewDeployment?.application,
		],
		[schedule?.application?.applicationId, schedule?.application],
		[schedule?.compose?.composeId, schedule?.compose],
		[backup?.postgres?.postgresId, backup?.postgres],
		[backup?.mysql?.mysqlId, backup?.mysql],
		[backup?.mariadb?.mariadbId, backup?.mariadb],
		[backup?.mongo?.mongoId, backup?.mongo],
		[backup?.libsql?.libsqlId, backup?.libsql],
		[backup?.compose?.composeId, backup?.compose],
		[volumeBackup?.application?.applicationId, volumeBackup?.application],
		[volumeBackup?.postgres?.postgresId, volumeBackup?.postgres],
		[volumeBackup?.mysql?.mysqlId, volumeBackup?.mysql],
		[volumeBackup?.mariadb?.mariadbId, volumeBackup?.mariadb],
		[volumeBackup?.mongo?.mongoId, volumeBackup?.mongo],
		[volumeBackup?.redis?.redisId, volumeBackup?.redis],
		[volumeBackup?.libsql?.libsqlId, volumeBackup?.libsql],
		[volumeBackup?.compose?.composeId, volumeBackup?.compose],
	]);
};

/**
 * Authorizes the caller for the deployment the same way the tRPC deployment
 * endpoints do, and returns the servers the deployment's log may live on.
 */
const authorizeDeployment = async (
	ctx: PermissionCtx,
	deployment: LogDeployment,
): Promise<Set<string>> => {
	const organizationId = ctx.session.activeOrganizationId;
	const serverIds: (string | null | undefined)[] = [
		deployment.serverId,
		deployment.buildServerId,
	];

	const owner = resolveOwningService(deployment);
	if (owner) {
		if (!owner.organizationId || owner.organizationId !== organizationId) {
			deny();
		}
		await checkServicePermissionAndAccess(ctx, owner.serviceId, {
			deployment: ["read"],
		});
		serverIds.push(...owner.serverIds);
	} else if (deployment.scheduleId) {
		const schedule = deployment.schedule;
		const scheduleOrganizationId =
			schedule?.server?.organizationId ?? schedule?.organizationId;
		if (!scheduleOrganizationId || scheduleOrganizationId !== organizationId) {
			deny();
		}
		await checkPermission(ctx, { deployment: ["read"] });
		serverIds.push(schedule?.server?.serverId);
	} else if (deployment.backupId) {
		// Web server backups are not tied to a service: restrict to the org's
		// owners/admins, and only for backups created by a member of that org.
		const member = await findMemberByUserId(ctx.user.id, organizationId);
		if (member.role !== "owner" && member.role !== "admin") {
			deny();
		}
		const backupUserId = deployment.backup?.userId;
		if (!backupUserId) {
			deny();
		}
		await findMemberByUserId(backupUserId as string, organizationId);
	} else if (deployment.serverId && !deployment.volumeBackupId) {
		if (deployment.server?.organizationId !== organizationId) {
			deny();
		}
		await checkPermission(ctx, { deployment: ["read"] });
	} else {
		deny();
	}

	return new Set(serverIds.filter((id): id is string => !!id));
};

const isInside = (target: string, base: string) =>
	target.startsWith(path.resolve(base) + path.sep);

/**
 * Deployment logs are only ever written under these directories; anything
 * else (SSH keys, certificates, application source) must never be streamed.
 */
export const isAllowedDeploymentLogPath = (
	logPath: string,
	serverId?: string | null,
) => {
	if (!LOG_PATH_PATTERN.test(logPath) || !logPath.endsWith(".log")) {
		return false;
	}
	const { LOGS_PATH, SCHEDULES_PATH, VOLUME_BACKUPS_PATH } = paths(!!serverId);
	const resolved = path.resolve(logPath);
	return [LOGS_PATH, SCHEDULES_PATH, VOLUME_BACKUPS_PATH].some((base) =>
		isInside(resolved, base),
	);
};

export type DeploymentLogTarget = {
	logPath: string;
	serverId: string | null;
};

export const resolveDeploymentLogAccess = async ({
	ctx,
	deploymentId,
	logPath,
	serverId,
}: {
	ctx: PermissionCtx;
	deploymentId: string | null;
	logPath: string | null;
	serverId: string | null;
}): Promise<DeploymentLogTarget> => {
	if (!deploymentId && !logPath) {
		deny("deploymentId or logPath is required");
	}
	if (logPath && !isAllowedDeploymentLogPath(logPath, serverId)) {
		deny("Invalid log path");
	}

	const deployment = await findDeploymentForLogStream(deploymentId, logPath);
	if (!deployment) {
		return deny("Deployment not found");
	}

	const allowedServerIds = await authorizeDeployment(ctx, deployment);
	if (serverId && !allowedServerIds.has(serverId)) {
		deny("Server does not match deployment");
	}

	if (!isAllowedDeploymentLogPath(deployment.logPath, serverId)) {
		deny("Invalid log path");
	}

	if (!serverId) {
		let realLogPath: string;
		try {
			realLogPath = await realpath(deployment.logPath);
		} catch {
			return deny("Log file not found");
		}
		if (!isAllowedDeploymentLogPath(realLogPath, null)) {
			deny("Invalid log path");
		}
		return { logPath: realLogPath, serverId: null };
	}

	return { logPath: deployment.logPath, serverId };
};
