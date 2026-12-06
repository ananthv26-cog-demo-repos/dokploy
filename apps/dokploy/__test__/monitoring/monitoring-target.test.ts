import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	isCloud: false,
	server: null as null | Record<string, unknown>,
	accessible: new Set<string>(),
	settings: null as null | Record<string, unknown>,
}));

vi.mock("@dokploy/server", async () => {
	const { VALID_HOSTNAME_REGEX } = await import(
		"@dokploy/server/utils/hostname-validation"
	);
	return {
		VALID_HOSTNAME_REGEX,
		get IS_CLOUD() {
			return state.isCloud;
		},
		findServerById: vi.fn(async () => {
			if (!state.server) throw new Error("Server not found");
			return state.server;
		}),
		getAccessibleServerIds: vi.fn(async () => state.accessible),
		getWebServerSettings: vi.fn(async () => state.settings),
	};
});

const {
	buildMonitoringBaseUrl,
	fetchMonitoringMetrics,
	monitoringDataPointsSchema,
	resolveMonitoringTarget,
} = await import("@/server/utils/monitoring");

const session = { userId: "user-1", activeOrganizationId: "org-1" };

const makeServer = (overrides: Record<string, unknown> = {}) => ({
	serverId: "server-1",
	organizationId: "org-1",
	ipAddress: "203.0.113.10",
	metricsConfig: { server: { port: 4500, token: "stored-token" } },
	...overrides,
});

beforeEach(() => {
	state.isCloud = false;
	state.server = makeServer();
	state.accessible = new Set(["server-1"]);
	state.settings = {
		serverIp: "198.51.100.5",
		metricsConfig: { server: { port: 4500, token: "web-token" } },
	};
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("buildMonitoringBaseUrl", () => {
	it("builds the URL from host and port", () => {
		expect(buildMonitoringBaseUrl("203.0.113.10", 4500)).toBe(
			"http://203.0.113.10:4500",
		);
		expect(buildMonitoringBaseUrl("metrics.example.com", 4500)).toBe(
			"http://metrics.example.com:4500",
		);
		expect(buildMonitoringBaseUrl("2001:db8::1", 4500)).toBe(
			"http://[2001:db8::1]:4500",
		);
	});

	it.each([
		"",
		null,
		"http://evil.example.com",
		"evil.example.com/path",
		"user@evil.example.com",
		"evil.example.com:80",
		"169.254.169.254",
		"0.0.0.0",
		"fe80::1",
		"::ffff:169.254.169.254",
	])("rejects invalid or metadata host %s", (host) => {
		expect(() => buildMonitoringBaseUrl(host, 4500)).toThrow(
			/server address is missing or invalid/,
		);
	});

	it.each([undefined, 0, 70000, 1.5])("rejects invalid port %s", (port) => {
		expect(() => buildMonitoringBaseUrl("203.0.113.10", port)).toThrow(
			/metrics port is missing or invalid/,
		);
	});
});

describe("resolveMonitoringTarget", () => {
	it("derives URL and token from the stored server config", async () => {
		await expect(resolveMonitoringTarget(session, "server-1")).resolves.toEqual(
			{ baseUrl: "http://203.0.113.10:4500", token: "stored-token" },
		);
	});

	it("rejects a server from another organization", async () => {
		state.server = makeServer({ organizationId: "org-2" });
		await expect(resolveMonitoringTarget(session, "server-1")).rejects.toThrow(
			/not authorized/,
		);
	});

	it("rejects a server the member cannot access", async () => {
		state.accessible = new Set();
		await expect(resolveMonitoringTarget(session, "server-1")).rejects.toThrow(
			/not authorized/,
		);
	});

	it("rejects a stored server address pointing at cloud metadata", async () => {
		state.server = makeServer({ ipAddress: "169.254.169.254" });
		await expect(resolveMonitoringTarget(session, "server-1")).rejects.toThrow(
			/server address is missing or invalid/,
		);
	});

	it("uses the web server settings when no server is given", async () => {
		vi.stubEnv("NODE_ENV", "production");
		await expect(resolveMonitoringTarget(session)).resolves.toEqual({
			baseUrl: "http://198.51.100.5:4500",
			token: "web-token",
		});
	});

	it("rejects web server monitoring when the server IP is not configured", async () => {
		vi.stubEnv("NODE_ENV", "production");
		state.settings = {
			serverIp: null,
			metricsConfig: { server: { port: 4500 } },
		};
		await expect(resolveMonitoringTarget(session)).rejects.toThrow(
			/server address is missing or invalid/,
		);
	});

	it("requires a server on cloud", async () => {
		state.isCloud = true;
		await expect(resolveMonitoringTarget(session)).rejects.toThrow(
			/server is required/,
		);
	});
});

describe("fetchMonitoringMetrics", () => {
	it("fetches only the fixed path on the resolved host with the stored token", async () => {
		const fetchMock = vi.fn(async () => new Response("[]"));
		vi.stubGlobal("fetch", fetchMock);

		await fetchMonitoringMetrics(
			{ baseUrl: "http://203.0.113.10:4500", token: "stored-token" },
			"/metrics/containers",
			{ limit: "50", appName: "@evil.example.com/../x?y=1#z" },
		);

		const [calledUrl, init] = fetchMock.mock.calls[0] as unknown as [
			string,
			RequestInit,
		];
		const url = new URL(calledUrl);
		expect(url.origin).toBe("http://203.0.113.10:4500");
		expect(url.pathname).toBe("/metrics/containers");
		expect(url.searchParams.get("appName")).toBe(
			"@evil.example.com/../x?y=1#z",
		);
		expect(init.redirect).toBe("error");
		expect(init.headers).toEqual({ Authorization: "Bearer stored-token" });
	});
});

describe("monitoringDataPointsSchema", () => {
	it("accepts numbers and 'all' only", () => {
		expect(monitoringDataPointsSchema.safeParse("50").success).toBe(true);
		expect(monitoringDataPointsSchema.safeParse("all").success).toBe(true);
		expect(monitoringDataPointsSchema.safeParse("50&x=1").success).toBe(false);
	});
});
