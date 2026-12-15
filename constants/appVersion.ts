type PlatformPolicy = {
  latestVersion: string;
  minimumSupportedVersion: string;
  storeUrl: string | null;
};

export type AppVersionConfig = Record<"ios" | "android", PlatformPolicy | null>;
type AppVersionEnv = Record<string, string | undefined>;

const APP_VERSIONS = {
  IOS: { latestVersion: "1.0.0", minimumSupportedVersion: "1.0.0" },
  ANDROID: { latestVersion: "1.0.0", minimumSupportedVersion: "1.0.0" },
} as const;

const normalizeVersion = (raw: string): string | null => {
  const version = raw.trim().replace(/^[vV]/, "");
  return /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(version) ? version : null;
};

const platformPolicy = (
  env: AppVersionEnv,
  platform: keyof typeof APP_VERSIONS,
): PlatformPolicy | null => {
  const versions = APP_VERSIONS[platform];
  const latestVersion = normalizeVersion(versions.latestVersion);
  const minimumSupportedVersion = normalizeVersion(versions.minimumSupportedVersion);
  if (!latestVersion || !minimumSupportedVersion) return null;

  const latest = latestVersion.split(".").map(Number);
  const minimum = minimumSupportedVersion.split(".").map(Number);
  for (const [index, part] of minimum.entries()) {
    if (part > latest[index]!) return null;
    if (part < latest[index]!) break;
  }
  return {
    latestVersion,
    minimumSupportedVersion,
    storeUrl: env[`APP_STORE_URL_${platform}`]?.trim() || null,
  };
};

export const getAppVersionConfig = (
  env: AppVersionEnv = process.env,
): AppVersionConfig => ({
  ios: platformPolicy(env, "IOS"),
  android: platformPolicy(env, "ANDROID"),
});
