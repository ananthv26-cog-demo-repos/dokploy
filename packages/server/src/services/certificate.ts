import fs from "node:fs";
import path from "node:path";
import { paths } from "@dokploy/server/constants";
import { db } from "@dokploy/server/db";
import {
	type apiCreateCertificate,
	certificates,
} from "@dokploy/server/db/schema";
import { generateAppName } from "@dokploy/server/db/schema/utils";
import { removeDirectoryIfExistsContent } from "@dokploy/server/utils/filesystem/directory";
import {
	isSafePathSegment,
	resolveSafePath,
	UnsafePathError,
} from "@dokploy/server/utils/filesystem/safe-path";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { quote } from "shell-quote";
import { stringify } from "yaml";
import type { z } from "zod";
import { encodeBase64 } from "../utils/docker/utils";
import { execAsyncRemote } from "../utils/process/execAsync";

export type Certificate = typeof certificates.$inferSelect;

export const findCertificateById = async (certificateId: string) => {
	const certificate = await db.query.certificates.findFirst({
		where: eq(certificates.certificateId, certificateId),
	});

	if (!certificate) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "Certificate not found",
		});
	}

	return certificate;
};

export const createCertificate = async (
	certificateData: z.infer<typeof apiCreateCertificate>,
	organizationId: string,
) => {
	const certificate = await db
		.insert(certificates)
		.values({
			name: certificateData.name,
			certificateData: certificateData.certificateData,
			privateKey: certificateData.privateKey,
			autoRenew: certificateData.autoRenew,
			serverId: certificateData.serverId,
			certificatePath: generateAppName("certificate"),
			organizationId: organizationId,
		})
		.returning();

	if (!certificate || certificate[0] === undefined) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Failed to create the certificate",
		});
	}

	const cer = certificate[0];

	createCertificateFiles(cer);

	return cer;
};

export const getCertificateDir = (
	certificatePath: string,
	serverId?: string | null,
) => {
	if (!isSafePathSegment(certificatePath)) {
		throw new UnsafePathError(
			`Invalid certificate path: ${JSON.stringify(certificatePath)}`,
		);
	}
	const { CERTIFICATES_PATH } = paths(!!serverId);
	return resolveSafePath(CERTIFICATES_PATH, certificatePath);
};

export const removeCertificateById = async (certificateId: string) => {
	const certificate = await findCertificateById(certificateId);

	let certDir: string | null = null;
	try {
		certDir = getCertificateDir(
			certificate.certificatePath,
			certificate.serverId,
		);
	} catch (error) {
		console.error(
			`Skipping file removal for certificate ${certificateId}: ${error}`,
		);
	}

	if (certDir) {
		if (certificate.serverId) {
			await execAsyncRemote(certificate.serverId, `rm -rf ${quote([certDir])}`);
		} else {
			await removeDirectoryIfExistsContent(certDir);
		}
	}

	const result = await db
		.delete(certificates)
		.where(eq(certificates.certificateId, certificateId))
		.returning();

	if (!result) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Failed to delete the certificate",
		});
	}

	return result;
};

export const getCreateCertificateFilesCommand = (
	certDir: string,
	certificateData: string,
	privateKey: string,
	yamlConfig: string,
) => {
	const crtPath = path.join(certDir, "chain.crt");
	const keyPath = path.join(certDir, "privkey.key");
	const configFile = path.join(certDir, "certificate.yml");
	return `
			mkdir -p ${quote([certDir])};
			echo "${encodeBase64(certificateData)}" | base64 -d > ${quote([crtPath])};
			echo "${encodeBase64(privateKey)}" | base64 -d > ${quote([keyPath])};
			echo "${encodeBase64(yamlConfig)}" | base64 -d > ${quote([configFile])};
		`;
};

const createCertificateFiles = async (certificate: Certificate) => {
	const certDir = getCertificateDir(
		certificate.certificatePath,
		certificate.serverId,
	);
	const crtPath = path.join(certDir, "chain.crt");
	const keyPath = path.join(certDir, "privkey.key");

	const chainPath = path.join(certDir, "chain.crt");
	const keyPathDocker = path.join(certDir, "privkey.key");
	const traefikConfig = {
		tls: {
			certificates: [
				{
					certFile: chainPath,
					keyFile: keyPathDocker,
				},
			],
		},
	};
	const yamlConfig = stringify(traefikConfig);
	const configFile = path.join(certDir, "certificate.yml");

	if (certificate.serverId) {
		const command = getCreateCertificateFilesCommand(
			certDir,
			certificate.certificateData,
			certificate.privateKey,
			yamlConfig,
		);

		await execAsyncRemote(certificate.serverId, command);
	} else {
		if (!fs.existsSync(certDir)) {
			fs.mkdirSync(certDir, { recursive: true });
		}

		fs.writeFileSync(crtPath, certificate.certificateData);
		fs.writeFileSync(keyPath, certificate.privateKey);

		fs.writeFileSync(configFile, yamlConfig);
	}
};

export const updateCertificate = async (
	certificateId: string,
	updates: {
		name?: string;
		certificateData?: string;
		privateKey?: string;
	},
) => {
	const updated = await db
		.update(certificates)
		.set({
			...updates,
		})
		.where(eq(certificates.certificateId, certificateId))
		.returning();

	if (!updated || updated[0] === undefined) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Failed to update the certificate",
		});
	}

	const cert = updated[0];

	// If cert data or private key changed, rewrite files
	if (updates.certificateData || updates.privateKey) {
		await createCertificateFiles(cert);
	}

	return cert;
};
