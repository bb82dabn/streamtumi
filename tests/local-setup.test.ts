import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = process.cwd();
const tempDirs: string[] = [];

function makeSetupDirectory() {
  const dir = mkdtempSync(join(tmpdir(), "streamtumi-local-setup-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "scripts"));
  copyFileSync(join(repoRoot, "scripts/local-setup.py"), join(dir, "scripts/local-setup.py"));
  copyFileSync(join(repoRoot, ".env.example"), join(dir, ".env.example"));
  copyFileSync(join(repoRoot, "compose.yaml"), join(dir, "compose.yaml"));
  return dir;
}

function parseEnvFile(path: string) {
  const values: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator === -1) continue;
    values[line.slice(0, separator)] = line.slice(separator + 1);
  }
  return values;
}

function setEnvValue(content: string, key: string, value: string) {
  const pattern = new RegExp(`^${key}=.*$`, "m");
  expect(content).toMatch(pattern);
  return content.replace(pattern, `${key}=${value}`);
}

function runSetup(dir: string) {
  return spawnSync("python3", [join(dir, "scripts/local-setup.py"), "--config-only"], {
    cwd: dir,
    encoding: "utf8",
  });
}

function composeConfig(dir: string, envFile: string) {
  const env = { ...process.env };
  for (const key of Object.keys(parseEnvFile(envFile))) delete env[key];
  delete env.COMPOSE_PROJECT_NAME;
  delete env.COMPOSE_FILE;
  delete env.COMPOSE_PROFILES;
  const result = spawnSync(
    "docker",
    ["compose", "--project-name", "streamtumi-local-setup-test", "--env-file", envFile, "-f", "compose.yaml", "config", "--format", "json"],
    { cwd: dir, encoding: "utf8", env },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || result.stdout);
  return JSON.parse(result.stdout) as {
    services: Record<string, { environment?: Record<string, string>; ports?: Array<Record<string, unknown>> }>;
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("local setup", () => {
  it("creates a private, ignored, loopback-only .env and never overwrites it", () => {
    const ignored = spawnSync("git", ["check-ignore", "-q", ".env"], { cwd: repoRoot });
    expect(ignored.status).toBe(0);

    const dir = makeSetupDirectory();
    const first = runSetup(dir);
    expect(first.status, first.stderr).toBe(0);

    const envPath = join(dir, ".env");
    expect(statSync(envPath).mode & 0o777).toBe(0o600);
    const env = parseEnvFile(envPath);
    expect(env.APP_URL).toBe("http://localhost:3000");
    expect(env.APP_DOMAIN).toBe("localhost");
    expect(env.APP_BIND_ADDRESS).toBe("127.0.0.1");
    expect(env.ALLOW_INSECURE_HTTP).toBe("true");
    expect(env.REGISTRATION_ENABLED).toBe("false");
    expect(env.APP_SECRET).toMatch(/^[0-9a-f]{96}$/);
    expect(env.POSTGRES_PASSWORD).toMatch(/^[0-9a-f]{72}$/);
    expect(env.MINIO_ROOT_PASSWORD).toMatch(/^[0-9a-f]{72}$/);
    expect(new Set([env.APP_SECRET, env.POSTGRES_PASSWORD, env.MINIO_ROOT_PASSWORD]).size).toBe(3);
    expect(env.DATABASE_URL).toBe("");
    expect(env.S3_SECRET_KEY).toBe("");

    const config = composeConfig(dir, envPath);
    const appEnv = config.services.app.environment!;
    expect(appEnv.REGISTRATION_ENABLED).toBe("false");
    expect(appEnv.ALLOW_INSECURE_HTTP).toBe("true");
    expect(appEnv.APP_SECRET).toBe(env.APP_SECRET);
    expect(appEnv.DATABASE_URL).toBe(
      `postgresql://${env.POSTGRES_USER}:${env.POSTGRES_PASSWORD}@postgres:5432/${env.POSTGRES_DB}`,
    );
    expect(new URL(appEnv.DATABASE_URL).password).toBe(env.POSTGRES_PASSWORD);
    expect(appEnv.S3_SECRET_KEY).toBe(env.MINIO_ROOT_PASSWORD);
    expect(config.services.minio.environment?.MINIO_ROOT_PASSWORD).toBe(env.MINIO_ROOT_PASSWORD);
    expect(config.services.app.ports).toContainEqual(
      expect.objectContaining({ host_ip: "127.0.0.1", target: 3000, published: "3000" }),
    );

    const before = readFileSync(envPath, "utf8");
    const second = runSetup(dir);
    expect(second.status).not.toBe(0);
    expect(second.stderr).toContain("Existing .env left untouched");
    expect(readFileSync(envPath, "utf8")).toBe(before);
    expect(statSync(envPath).mode & 0o777).toBe(0o600);
  });

  it("keeps the manual template working with bundled and external storage", () => {
    const template = readFileSync(join(repoRoot, ".env.example"), "utf8");
    expect(template).toMatch(/^S3_SECRET_KEY=$/m);
    expect(template).toMatch(/^REGISTRATION_ENABLED=false$/m);

    const appSecret = "a".repeat(96);
    const databasePassword = "0123456789abcdef".repeat(4) + "01234567";
    const storagePassword = "fedcba9876543210".repeat(4) + "fedcba98";
    let manual = template;
    manual = setEnvValue(manual, "APP_URL", "http://localhost:3000");
    manual = setEnvValue(manual, "APP_DOMAIN", "localhost");
    manual = setEnvValue(manual, "ALLOW_INSECURE_HTTP", "true");
    manual = setEnvValue(manual, "APP_SECRET", appSecret);
    manual = setEnvValue(manual, "POSTGRES_PASSWORD", databasePassword);
    manual = setEnvValue(manual, "MINIO_ROOT_PASSWORD", storagePassword);

    const dir = makeSetupDirectory();
    const envPath = join(dir, ".env");
    writeFileSync(envPath, manual);
    chmodSync(envPath, 0o600);
    const config = composeConfig(dir, envPath);
    const appEnv = config.services.app.environment!;
    expect(appEnv.REGISTRATION_ENABLED).toBe("false");
    expect(appEnv.DATABASE_URL).toBe(`postgresql://streamtumi:${databasePassword}@postgres:5432/streamtumi`);
    expect(appEnv.S3_SECRET_KEY).toBe(storagePassword);

    const externalDir = makeSetupDirectory();
    const externalEnvPath = join(externalDir, ".env");
    let external = setEnvValue(manual, "S3_ENDPOINT", "s3.example.test");
    external = setEnvValue(external, "S3_ACCESS_KEY", "external-access");
    external = setEnvValue(external, "S3_SECRET_KEY", "external-secret");
    external = setEnvValue(external, "S3_USE_SSL", "true");
    writeFileSync(externalEnvPath, external);
    chmodSync(externalEnvPath, 0o600);
    const externalConfig = composeConfig(externalDir, externalEnvPath);
    const externalAppEnv = externalConfig.services.app.environment!;
    expect(externalAppEnv.S3_ENDPOINT).toBe("s3.example.test");
    expect(externalAppEnv.S3_ACCESS_KEY).toBe("external-access");
    expect(externalAppEnv.S3_SECRET_KEY).toBe("external-secret");
    expect(externalAppEnv.S3_USE_SSL).toBe("true");
  });
});
