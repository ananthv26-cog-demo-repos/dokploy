import { z } from "zod";

/**
 * Docker swarm node ids are lowercase base36 strings, never shell metacharacters.
 */
export const dockerNodeIdSchema = z
	.string()
	.regex(/^[a-z0-9]{5,32}$/, "Invalid node id");
