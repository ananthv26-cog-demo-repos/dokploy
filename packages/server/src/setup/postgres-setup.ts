import { randomBytes } from "node:crypto";
import type { CreateServiceOptions, Secret } from "dockerode";
import { docker } from "../constants";
import { DEV_POSTGRES_PASSWORD } from "../db/constants";
import { pullImage } from "../utils/docker/utils";

export const POSTGRES_PASSWORD_SECRET_NAME = "dokploy_postgres_password";

export const generatePostgresPassword = () => randomBytes(32).toString("hex");

const ensurePostgresPasswordSecret = async () => {
	const existing = await docker.listSecrets({
		filters: { name: [POSTGRES_PASSWORD_SECRET_NAME] },
	});
	const match = existing.find(
		(secret: Secret) => secret.Spec?.Name === POSTGRES_PASSWORD_SECRET_NAME,
	);
	if (match) {
		return { id: match.ID, name: POSTGRES_PASSWORD_SECRET_NAME };
	}
	const created = await docker.createSecret({
		Name: POSTGRES_PASSWORD_SECRET_NAME,
		Data: Buffer.from(generatePostgresPassword()).toString("base64"),
	});
	return { id: created.id as string, name: POSTGRES_PASSWORD_SECRET_NAME };
};

const getPostgresCredentials = async () => {
	const baseEnv = ["POSTGRES_USER=dokploy", "POSTGRES_DB=dokploy"];
	if (process.env.NODE_ENV === "development") {
		return { Env: [...baseEnv, `POSTGRES_PASSWORD=${DEV_POSTGRES_PASSWORD}`] };
	}
	const secret = await ensurePostgresPasswordSecret();
	return {
		Env: [
			...baseEnv,
			`POSTGRES_PASSWORD_FILE=/run/secrets/${POSTGRES_PASSWORD_SECRET_NAME}`,
		],
		Secrets: [
			{
				SecretID: secret.id,
				SecretName: secret.name,
				File: {
					Name: POSTGRES_PASSWORD_SECRET_NAME,
					UID: "0",
					GID: "0",
					Mode: 0o444,
				},
			},
		],
	};
};

export const initializePostgres = async () => {
	const imageName = "postgres:16";
	const containerName = "dokploy-postgres";
	const credentials = await getPostgresCredentials();
	const settings: CreateServiceOptions = {
		Name: containerName,
		TaskTemplate: {
			ContainerSpec: {
				Image: imageName,
				...credentials,
				Mounts: [
					{
						Type: "volume",
						Source: "dokploy-postgres",
						Target: "/var/lib/postgresql/data",
					},
				],
			},
			Networks: [{ Target: "dokploy-network" }],
			Placement: {
				Constraints: ["node.role==manager"],
			},
		},
		Mode: {
			Replicated: {
				Replicas: 1,
			},
		},
		...(process.env.NODE_ENV === "development" && {
			EndpointSpec: {
				Ports: [
					{
						TargetPort: 5432,
						PublishedPort: 5432,
						Protocol: "tcp",
						PublishMode: "host",
					},
				],
			},
		}),
	};
	try {
		await pullImage(imageName);

		const service = docker.getService(containerName);
		const inspect = await service.inspect();
		await service.update({
			version: Number.parseInt(inspect.Version.Index),
			...settings,
		});
		console.log("Postgres Started ✅");
	} catch (_) {
		try {
			await docker.createService(settings);
		} catch (error: any) {
			if (error?.statusCode !== 409) {
				throw error;
			}
			console.log("Postgres service already exists, continuing...");
		}
		console.log("Postgres Not Found: Starting ✅");
	}
};
