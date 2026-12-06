import { isIP } from "node:net";
import {
	findServerById,
	getAccessibleServerIds,
	getWebServerSettings,
	IS_CLOUD,
	VALID_HOSTNAME_REGEX,
} from "@dokploy/server";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

export interface MonitoringTarget {
	baseUrl: string;
	token: string;
}

export const monitoringDataPointsSchema = z
	.string()
	.regex(/^(?:\d{1,6}|all)$/, "Invalid data points value");

export type MonitoringPath = "/metrics" | "/metrics/containers";

const isLinkLocalOrUnspecified = (host: string) => {
	const family = isIP(host);
	if (family === 4) {
		return host.startsWith("169.254.") || host.startsWith("0.");
	}
	if (family === 6) {
		const lower = host.toLowerCase();
		return (
			/^fe[89ab]/.test(lower) || lower === "::" || lower.includes("169.254.")
		);
	}
	return false;
};

export const buildMonitoringBaseUrl = (
	host: string | null | undefined,
	port: number | null | undefined,
): string => {
	const trimmedHost = host?.trim() ?? "";
	const isValidHost =
		trimmedHost === "localhost" ||
		isIP(trimmedHost) !== 0 ||
		VALID_HOSTNAME_REGEX.test(trimmedHost);

	if (!isValidHost || isLinkLocalOrUnspecified(trimmedHost)) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message:
				"Monitoring is not configured: the server address is missing or invalid.",
		});
	}

	if (
		!Number.isInteger(port) ||
		(port as number) < 1 ||
		(port as number) > 65535
	) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message:
				"Monitoring is not configured: the metrics port is missing or invalid.",
		});
	}

	const formattedHost =
		isIP(trimmedHost) === 6 ? `[${trimmedHost}]` : trimmedHost;
	return `http://${formattedHost}:${port}`;
};

export const resolveMonitoringTarget = async (
	session: { userId: string; activeOrganizationId: string },
	serverId?: string | null,
): Promise<MonitoringTarget> => {
	if (serverId) {
		const server = await findServerById(serverId);
		const accessibleIds =
			server.organizationId === session.activeOrganizationId
				? await getAccessibleServerIds(session)
				: new Set<string>();
		if (!accessibleIds.has(server.serverId)) {
			throw new TRPCError({
				code: "UNAUTHORIZED",
				message: "You are not authorized to access this server",
			});
		}
		const config = server.metricsConfig?.server;
		return {
			baseUrl: buildMonitoringBaseUrl(server.ipAddress, config?.port),
			token: config?.token ?? "",
		};
	}

	if (IS_CLOUD) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "A server is required to fetch monitoring metrics",
		});
	}

	const settings = await getWebServerSettings();
	const host =
		process.env.NODE_ENV === "production" ? settings?.serverIp : "localhost";
	const config = settings?.metricsConfig?.server;
	return {
		baseUrl: buildMonitoringBaseUrl(host, config?.port),
		token: config?.token ?? "",
	};
};

export const fetchMonitoringMetrics = async (
	target: MonitoringTarget,
	path: MonitoringPath,
	params: Record<string, string>,
) => {
	const url = new URL(path, target.baseUrl);
	for (const [key, value] of Object.entries(params)) {
		url.searchParams.set(key, value);
	}
	return fetch(url.toString(), {
		headers: {
			Authorization: `Bearer ${target.token}`,
		},
		redirect: "error",
	});
};
