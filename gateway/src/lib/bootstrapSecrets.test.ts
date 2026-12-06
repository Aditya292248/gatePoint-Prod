import { execFile } from "child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import path from "path";
import { pathToFileURL } from "url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadConfig } from "../config";
import {
  BootstrapSecretsError,
  applyBootstrapSecrets,
  describeBootstrapSecrets,
  isMountPoint,
  vaultKeyFromSecretsFile,
  type BootstrapSecretsOptions,
} from "./bootstrapSecrets";

const BASE_ENV = {
  DATABASE_URL: "postgresql://test:test@localhost:5432/test",
  OPENAI_API_KEY: "test-openai-key",
  NODE_ENV: "production",
  PUBLIC_BASE_URL: "https://gatepoint.example.com",
};

const POSIX = process.platform !== "win32";
// root ignores file modes, so "unreadable" and "read-only" files are neither.
const ROOT = POSIX && process.getuid?.() === 0;

let dataDir: string;
let file: string;

/**
 * The data directory as a mounted volume: the default path, with a mount table that lists it
 * (Windows has no mount table, so there the directory only has to exist).
 */
function mounted(dir = dataDir): BootstrapSecretsOptions {
  return {
    defaultDataDir: dir,
    readMountinfo: () => (POSIX ? `36 25 0:32 / ${dir} rw - ext4 /dev/sda1 rw\n` : null),
  };
}

function readFile(): { version: number; secrets: Record<string, string> } {
  return JSON.parse(readFileSync(file, "utf8")) as { version: number; secrets: Record<string, string> };
}

function refusal(env: NodeJS.ProcessEnv, options = mounted()): BootstrapSecretsError {
  try {
    applyBootstrapSecrets(env, options);
  } catch (error) {
    if (error instanceof BootstrapSecretsError) return error;
    throw error;
  }
  throw new Error("expected applyBootstrapSecrets to refuse");
}

beforeEach(() => {
  dataDir = mkdtempSync(path.join(tmpdir(), "gatepoint-data-"));
  file = path.join(dataDir, "secrets.json");
});

afterEach(() => {
  if (POSIX) chmodSync(dataDir, 0o700);
  rmSync(dataDir, { recursive: true, force: true });
});

describe("applyBootstrapSecrets", () => {
  it("generates the missing secrets once, saves them, and reuses them on the next start", () => {
    const first: NodeJS.ProcessEnv = { ...BASE_ENV };
    const report = applyBootstrapSecrets(first, mounted());

    expect(report.file).toBe(file);
    expect(report.generated).toEqual([
      "ROOT_ADMIN_TOKEN",
      "VAULT_KEK_V1",
      "VAULT_KEK_CURRENT_VERSION",
      "GW_CA_ED25519_PRIVATE_B64",
    ]);
    expect(first.ROOT_ADMIN_TOKEN).toMatch(/^[0-9a-f]{64}$/);
    expect(Buffer.from(first.VAULT_KEK_V1!, "base64")).toHaveLength(32);
    expect(first.VAULT_KEK_CURRENT_VERSION).toBe("1");
    expect(readFile()).toEqual({
      version: 1,
      secrets: {
        ROOT_ADMIN_TOKEN: first.ROOT_ADMIN_TOKEN,
        VAULT_KEK_V1: first.VAULT_KEK_V1,
        VAULT_KEK_CURRENT_VERSION: "1",
        GW_CA_ED25519_PRIVATE_B64: first.GW_CA_ED25519_PRIVATE_B64,
      },
    });

    // Production requires a KEK; the file satisfies it, and the CA key signs checkpoints.
    const config = loadConfig(first);
    expect(config.vault.configured).toBe(true);
    expect(config.caSigningKey).not.toBeNull();
    expect(config.env.ROOT_ADMIN_TOKEN).toBe(first.ROOT_ADMIN_TOKEN);

    const before = readFileSync(file, "utf8");
    const second: NodeJS.ProcessEnv = { ...BASE_ENV };
    const again = applyBootstrapSecrets(second, mounted());
    expect(again.generated).toEqual([]);
    expect(again.loaded).toHaveLength(4);
    for (const name of again.loaded) expect(second[name]).toBe(first[name]);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it.skipIf(!POSIX)("creates the file with mode 0600", () => {
    applyBootstrapSecrets({ ...BASE_ENV }, mounted());
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("generates over the empty values compose passes when .env leaves the secrets out", () => {
    // docker-compose.yml: ROOT_ADMIN_TOKEN: ${GATEPOINT_ROOT_ADMIN_TOKEN:-}, and the same for the KEK.
    const env: NodeJS.ProcessEnv = { ...BASE_ENV, ROOT_ADMIN_TOKEN: "", VAULT_KEK_V1: "" };
    const report = applyBootstrapSecrets(env, mounted());

    expect(report.generated).toContain("ROOT_ADMIN_TOKEN");
    expect(env.ROOT_ADMIN_TOKEN).toBe(readFile().secrets.ROOT_ADMIN_TOKEN);
    expect(env.VAULT_KEK_V1).toBe(readFile().secrets.VAULT_KEK_V1);
    expect(loadConfig(env).vault.configured).toBe(true);
  });

  it("lets the environment win over the file, and treats an empty value as unset", () => {
    applyBootstrapSecrets({ ...BASE_ENV }, mounted());
    const saved = readFile().secrets;
    const before = readFileSync(file, "utf8");

    // Compose passes `${GATEPOINT_ROOT_ADMIN_TOKEN:-}`, an empty string, when .env leaves it out.
    const env: NodeJS.ProcessEnv = { ...BASE_ENV, ROOT_ADMIN_TOKEN: "from-the-environment", VAULT_KEK_V1: " " };
    const report = applyBootstrapSecrets(env, mounted());

    expect(env.ROOT_ADMIN_TOKEN).toBe("from-the-environment");
    expect(env.VAULT_KEK_V1).toBe(saved.VAULT_KEK_V1);
    expect(report.loaded).not.toContain("ROOT_ADMIN_TOKEN");
    expect(report.generated).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(before);
    // Said once per start, by name: an env value that silently shadows the file is how keys get lost.
    expect(report.warnings).toEqual([
      `ROOT_ADMIN_TOKEN is set in the environment and differs from the one in ${file}; the environment's value is used.`,
    ]);
    expect(
      applyBootstrapSecrets({ ...BASE_ENV, ROOT_ADMIN_TOKEN: saved.ROOT_ADMIN_TOKEN }, mounted()).warnings,
    ).toEqual([]);
  });

  it("generates nothing the environment already sets, and leaves an operator's keyring alone", () => {
    const kek = Buffer.alloc(32, 7).toString("base64");
    const env: NodeJS.ProcessEnv = { ...BASE_ENV, VAULT_KEK_CURRENT_VERSION: "2", VAULT_KEK_V2: kek };
    const report = applyBootstrapSecrets(env, mounted());

    expect(report.generated).toEqual(["ROOT_ADMIN_TOKEN", "GW_CA_ED25519_PRIVATE_B64"]);
    expect(env.VAULT_KEK_V1).toBeUndefined();
    expect(Object.keys(readFile().secrets).sort()).toEqual(["GW_CA_ED25519_PRIVATE_B64", "ROOT_ADMIN_TOKEN"]);

    // Everything set: no file at all.
    rmSync(file);
    const full: NodeJS.ProcessEnv = { ...env, ROOT_ADMIN_TOKEN: "t", GW_CA_ED25519_PRIVATE_B64: kek };
    expect(applyBootstrapSecrets(full, mounted()).generated).toEqual([]);
    expect(() => statSync(file)).toThrow();
  });

  it("keeps an older generated KEK when the operator rotates to a new version in the environment", () => {
    applyBootstrapSecrets({ ...BASE_ENV }, mounted());
    const saved = readFile().secrets;
    const env: NodeJS.ProcessEnv = {
      ...BASE_ENV,
      VAULT_KEK_CURRENT_VERSION: "2",
      VAULT_KEK_V2: Buffer.alloc(32, 9).toString("base64"),
    };
    applyBootstrapSecrets(env, mounted());

    expect(env.VAULT_KEK_CURRENT_VERSION).toBe("2");
    expect(env.VAULT_KEK_V1).toBe(saved.VAULT_KEK_V1);
    expect(loadConfig(env).vault.currentVersion).toBe(2);
  });

  it("adds a secret the file is missing without touching the ones it has", () => {
    writeFileSync(file, JSON.stringify({ version: 1, secrets: { ROOT_ADMIN_TOKEN: "kept" } }), { mode: 0o600 });
    const env: NodeJS.ProcessEnv = { ...BASE_ENV };
    const report = applyBootstrapSecrets(env, mounted());

    expect(report.loaded).toEqual(["ROOT_ADMIN_TOKEN"]);
    expect(report.generated).toEqual(["VAULT_KEK_V1", "VAULT_KEK_CURRENT_VERSION", "GW_CA_ED25519_PRIVATE_B64"]);
    expect(env.ROOT_ADMIN_TOKEN).toBe("kept");
    expect(readFile().secrets.ROOT_ADMIN_TOKEN).toBe("kept");
    expect(readFile().secrets.VAULT_KEK_V1).toBe(env.VAULT_KEK_V1);
  });

  // Real processes, released at the same moment: the race is between separate gateways on one volume.
  it.each([
    ["adding a key to an existing file", { ROOT_ADMIN_TOKEN: "kept", GW_CA_ED25519_PRIVATE_B64: "kept-ca" }],
    ["creating the file", null],
  ])(
    "gives gateways starting together one vault key when %s",
    async (_, existing) => {
      if (existing) writeFileSync(file, JSON.stringify({ version: 1, secrets: existing }), { mode: 0o600 });
      const scriptDir = mkdtempSync(path.join(tmpdir(), "gatepoint-race-"));
      try {
        const script = path.join(scriptDir, "start.ts");
        writeFileSync(
          script,
          [
            `import { applyBootstrapSecrets } from ${JSON.stringify(pathToFileURL(path.resolve(__dirname, "bootstrapSecrets.ts")).href)};`,
            "const [dir, at] = process.argv.slice(2);",
            "while (Date.now() < Number(at)) {}",
            "const env: NodeJS.ProcessEnv = {};",
            "applyBootstrapSecrets(env, { defaultDataDir: dir, readMountinfo: () => null });",
            "process.stdout.write(env.VAULT_KEK_V1 ?? '');",
          ].join("\n"),
        );
        const tsx = path.resolve(__dirname, "../../node_modules/tsx/dist/cli.mjs");
        const at = String(Date.now() + 5_000);
        const keks = await Promise.all(
          Array.from(
            { length: 6 },
            () =>
              new Promise<string>((resolve, reject) => {
                execFile(process.execPath, [tsx, script, dataDir, at], (error, stdout, stderr) =>
                  error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve(stdout),
                );
              }),
          ),
        );

        const saved = readFile().secrets;
        expect(saved.VAULT_KEK_V1).toMatch(/^[A-Za-z0-9+/]{43}=$/);
        expect(new Set(keks)).toEqual(new Set([saved.VAULT_KEK_V1]));
        if (existing) expect(saved).toMatchObject(existing);
        expect(readdirSync(dataDir)).toEqual(["secrets.json"]);
      } finally {
        rmSync(scriptDir, { recursive: true, force: true });
      }
    },
    60_000,
  );

  it("waits for another gateway's lock, and refuses to start if it is never released", () => {
    writeFileSync(`${file}.lock`, "123\n");
    const env: NodeJS.ProcessEnv = { ...BASE_ENV };
    const error = refusal(env, { ...mounted(), lockTimeoutMs: 200 });

    expect(error.message).toBe(
      `${file}.lock was held for 0s by another gateway saving secrets on this volume. If no other gateway is starting, delete ${file}.lock and start again.`,
    );
    expect(env).toEqual(BASE_ENV);
    expect(() => statSync(file)).toThrow();
  });

  it("takes over a lock left by a gateway that died holding it", () => {
    writeFileSync(`${file}.lock`, "123\n");
    const old = new Date(Date.now() - 60_000);
    utimesSync(`${file}.lock`, old, old);

    const report = applyBootstrapSecrets({ ...BASE_ENV }, mounted());

    expect(report.generated).toContain("VAULT_KEK_V1");
    expect(readdirSync(dataDir)).toEqual(["secrets.json"]);
  });

  it("creates the file where the filesystem has no hard links (SMB, FAT, some Docker Desktop mounts)", () => {
    const env: NodeJS.ProcessEnv = { ...BASE_ENV };
    const noLinks = () => {
      throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
    };
    const report = applyBootstrapSecrets(env, { ...mounted(), link: noLinks });

    expect(report.generated).toContain("VAULT_KEK_V1");
    expect(readFile().secrets.VAULT_KEK_V1).toBe(env.VAULT_KEK_V1);
    expect(readdirSync(dataDir)).toEqual(["secrets.json"]);
    if (POSIX) expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("says when the vault key came from the file, so startup can check it against stored credentials", () => {
    expect(vaultKeyFromSecretsFile(applyBootstrapSecrets({ ...BASE_ENV }, mounted()))).toBe(true);
    expect(vaultKeyFromSecretsFile(applyBootstrapSecrets({ ...BASE_ENV }, mounted()))).toBe(true);
    const kek = Buffer.alloc(32, 7).toString("base64");
    expect(vaultKeyFromSecretsFile(applyBootstrapSecrets({ ...BASE_ENV, VAULT_KEK_V1: kek }, mounted()))).toBe(false);
    expect(vaultKeyFromSecretsFile(undefined)).toBe(false);
  });

  it.each([
    ["not JSON", "{ not json", "is not valid JSON."],
    ["truncated", '{"version":1,"secrets":{"VAULT_KEK_V1":"abc', "is not valid JSON."],
    ["the wrong version", JSON.stringify({ version: 2, secrets: {} }), "has version 2; this gateway reads version 1."],
    ["without a secrets object", JSON.stringify({ version: 1 }), 'has no "secrets" object.'],
    [
      "with an unexpected entry",
      JSON.stringify({ version: 1, secrets: { DATABASE_URL: "x" } }),
      "holds an unexpected entry (DATABASE_URL).",
    ],
    [
      "with an empty value",
      JSON.stringify({ version: 1, secrets: { VAULT_KEK_V1: "" } }),
      "has an empty or non-string VAULT_KEK_V1.",
    ],
  ])("refuses to start, and regenerates nothing, when the file is %s", (_, contents, reason) => {
    writeFileSync(file, contents);
    const env: NodeJS.ProcessEnv = { ...BASE_ENV };

    const error = refusal(env);

    expect(error.message.split("\n")[0]).toBe(`${file} ${reason}`);
    expect(error.message).toMatch(/refuses to start/);
    expect(env).toEqual(BASE_ENV);
    expect(readFileSync(file, "utf8")).toBe(contents);
  });

  it("refuses to start when the file can't be read", () => {
    mkdirSync(file); // EISDIR on every platform
    const env: NodeJS.ProcessEnv = { ...BASE_ENV };
    expect(refusal(env).message).toMatch(/can't be read \(EISDIR\)/);
    expect(env).toEqual(BASE_ENV);
  });

  it.skipIf(!POSIX || ROOT)("refuses to start when the file's permissions keep the gateway out", () => {
    writeFileSync(file, JSON.stringify({ version: 1, secrets: {} }), { mode: 0o000 });
    expect(refusal({ ...BASE_ENV }).message).toMatch(/can't be read \(EACCES\)/);
  });

  it.skipIf(!POSIX || ROOT)("refuses to start with secrets it can't save", () => {
    chmodSync(dataDir, 0o500);
    const env: NodeJS.ProcessEnv = { ...BASE_ENV };
    expect(refusal(env).message).toMatch(/Can't write .*secrets\.json \(EACCES\)/);
    expect(env).toEqual(BASE_ENV);
  });

  it.skipIf(!POSIX)("warns when other users can read the file", () => {
    // A complete file, so nothing is generated (a rewrite would leave it at 0600).
    applyBootstrapSecrets({ ...BASE_ENV }, mounted());
    chmodSync(file, 0o644);
    expect(applyBootstrapSecrets({ ...BASE_ENV }, mounted()).warnings).toEqual([
      `${file} is readable by other users (mode 644): run chmod 600 on it.`,
    ]);
  });

  it("does nothing without a data directory, or when the default one is not a mount point", () => {
    const env: NodeJS.ProcessEnv = { ...BASE_ENV };
    expect(applyBootstrapSecrets(env, { defaultDataDir: path.join(dataDir, "missing") }).file).toBeNull();
    // The image's own /data: secrets written there would vanish with the container.
    expect(applyBootstrapSecrets(env, { defaultDataDir: dataDir, readMountinfo: () => "" }).file).toBeNull();
    expect(env).toEqual(BASE_ENV);
    expect(() => statSync(file)).toThrow();
  });

  it("uses GATEPOINT_DATA_DIR without a mount check, and refuses one that does not exist", () => {
    const env: NodeJS.ProcessEnv = { ...BASE_ENV, GATEPOINT_DATA_DIR: dataDir };
    expect(applyBootstrapSecrets(env, { readMountinfo: () => "" }).file).toBe(file);

    const missing = path.join(dataDir, "missing");
    expect(() => applyBootstrapSecrets({ ...BASE_ENV, GATEPOINT_DATA_DIR: missing })).toThrow(
      `GATEPOINT_DATA_DIR is ${missing}, which is not a directory.`,
    );
  });

  it("logs names and the file's location, never a value", () => {
    const env: NodeJS.ProcessEnv = { ...BASE_ENV };
    const lines = describeBootstrapSecrets(applyBootstrapSecrets(env, mounted()));
    const text = lines.map((line) => line.msg).join("\n");

    expect(text).toContain(`saved them to ${file}`);
    expect(text).toContain(`The root admin token is ROOT_ADMIN_TOKEN in ${file}`);
    for (const name of ["ROOT_ADMIN_TOKEN", "VAULT_KEK_V1", "GW_CA_ED25519_PRIVATE_B64"]) {
      expect(text).not.toContain(env[name]);
    }
    expect(describeBootstrapSecrets(undefined)).toEqual([]);
  });
});

describe("isMountPoint", () => {
  const mountinfo = [
    "22 1 8:1 / / rw,relatime - overlay overlay rw",
    "36 22 0:32 / /data rw,relatime - ext4 /dev/sda1 rw",
    "37 22 0:33 / /my\\040data rw - ext4 /dev/sdb1 rw",
  ].join("\n");

  it("finds a mount point, decoding escaped spaces", () => {
    expect(isMountPoint("/data", mountinfo)).toBe(true);
    expect(isMountPoint("/data/", mountinfo)).toBe(true);
    expect(isMountPoint("/my data", mountinfo)).toBe(true);
  });

  it("does not take a directory inside a mount for a mount point", () => {
    expect(isMountPoint("/data/sub", mountinfo)).toBe(false);
    expect(isMountPoint("/srv", mountinfo)).toBe(false);
  });
});
