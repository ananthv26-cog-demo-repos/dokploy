import { db } from "@dokploy/server/db";
import {
	type apiCreateSshKey,
	type apiFindOneSshKey,
	type apiRemoveSshKey,
	type apiUpdateSshKey,
	sshKeys,
} from "@dokploy/server/db/schema";
import { TRPCError } from "@trpc/server";
import { desc, eq } from "drizzle-orm";
import type { z } from "zod";

/**
 * Columns safe to return to API clients. `privateKey` is intentionally
 * excluded and must only be read server-side (e.g. to open SSH connections).
 */
export const sshKeyPublicColumns = {
	sshKeyId: true,
	publicKey: true,
	name: true,
	description: true,
	createdAt: true,
	lastUsedAt: true,
	organizationId: true,
} as const;

const sshKeyPublicReturning = {
	sshKeyId: sshKeys.sshKeyId,
	publicKey: sshKeys.publicKey,
	name: sshKeys.name,
	description: sshKeys.description,
	createdAt: sshKeys.createdAt,
	lastUsedAt: sshKeys.lastUsedAt,
	organizationId: sshKeys.organizationId,
};

export const omitSSHKeyPrivateKey = <T extends { privateKey?: unknown }>(
	sshKey: T,
): Omit<T, "privateKey"> => {
	const { privateKey: _privateKey, ...rest } = sshKey;
	return rest;
};

export const createSshKey = async (input: z.infer<typeof apiCreateSshKey>) => {
	await db.transaction(async (tx) => {
		const sshKey = await tx
			.insert(sshKeys)
			.values(input)
			.returning()
			.then((response) => response[0])
			.catch((e) => console.error(e));

		if (!sshKey) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: "Error creating the SSH Key",
			});
		}
		return sshKey;
	});
};

export const removeSSHKeyById = async (
	sshKeyId: z.infer<typeof apiRemoveSshKey>["sshKeyId"],
) => {
	const result = await db
		.delete(sshKeys)
		.where(eq(sshKeys.sshKeyId, sshKeyId))
		.returning(sshKeyPublicReturning);

	return result[0];
};

export const updateSSHKeyById = async ({
	sshKeyId,
	...input
}: z.infer<typeof apiUpdateSshKey>) => {
	const result = await db
		.update(sshKeys)
		.set(input)
		.where(eq(sshKeys.sshKeyId, sshKeyId))
		.returning(sshKeyPublicReturning);

	return result[0];
};

export const findSSHKeyById = async (
	sshKeyId: z.infer<typeof apiFindOneSshKey>["sshKeyId"],
) => {
	const sshKey = await db.query.sshKeys.findFirst({
		where: eq(sshKeys.sshKeyId, sshKeyId),
	});
	if (!sshKey) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "SSH Key not found",
		});
	}
	return sshKey;
};

export const findSSHKeyPublicById = async (
	sshKeyId: z.infer<typeof apiFindOneSshKey>["sshKeyId"],
) => {
	const sshKey = await db.query.sshKeys.findFirst({
		columns: sshKeyPublicColumns,
		where: eq(sshKeys.sshKeyId, sshKeyId),
	});
	if (!sshKey) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "SSH Key not found",
		});
	}
	return sshKey;
};

export const findSSHKeysByOrganizationId = async (organizationId: string) => {
	return await db.query.sshKeys.findMany({
		columns: sshKeyPublicColumns,
		where: eq(sshKeys.organizationId, organizationId),
		orderBy: desc(sshKeys.createdAt),
	});
};
