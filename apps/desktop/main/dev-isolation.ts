import { isAbsolute } from "node:path";

export function devIsolation({
  isPackaged,
  env,
}: {
  isPackaged: boolean;
  env: NodeJS.ProcessEnv;
}) {
  const profileDirectory = env.NEOREAD_ISOLATED_PROFILE;
  if (profileDirectory !== undefined && !isAbsolute(profileDirectory))
    throw new Error("NEOREAD_ISOLATED_PROFILE 必须是已存在的绝对路径");
  return {
    userDataDirectory: isPackaged ? null : "NeoRead Dev",
    profileDirectory,
    registerProtocol:
      !profileDirectory && (isPackaged || env.NEOREAD_DEV_PROTOCOL === "1"),
    enableConnector:
      !profileDirectory && (isPackaged || env.NEOREAD_DEV_CONNECTOR === "1"),
  };
}
