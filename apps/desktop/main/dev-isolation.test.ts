import { expect, it } from "vitest";
import { devIsolation } from "./dev-isolation";

it("keeps packaged behavior regardless of development opt-ins", () => {
  for (const env of [
    {},
    { NEOREAD_DEV_PROTOCOL: "0", NEOREAD_DEV_CONNECTOR: "0" },
  ]) {
    expect(devIsolation({ isPackaged: true, env })).toEqual({
      userDataDirectory: null,
      registerProtocol: true,
      enableConnector: true,
    });
  }
});

it("isolates unpackaged runs by default", () => {
  expect(devIsolation({ isPackaged: false, env: {} })).toEqual({
    userDataDirectory: "NeoRead Dev",
    registerProtocol: false,
    enableConnector: false,
  });
});

it("disables native integrations for an isolated packaged profile", () => {
  const profile = process.platform === "win32" ? "C:\\preview" : "/tmp/preview";
  expect(
    devIsolation({
      isPackaged: true,
      env: {
        NEOREAD_ISOLATED_PROFILE: profile,
        NEOREAD_DEV_PROTOCOL: "1",
        NEOREAD_DEV_CONNECTOR: "1",
      },
    }),
  ).toMatchObject({
    profileDirectory: profile,
    registerProtocol: false,
    enableConnector: false,
  });
  expect(() =>
    devIsolation({
      isPackaged: true,
      env: { NEOREAD_ISOLATED_PROFILE: "relative" },
    }),
  ).toThrow("绝对路径");
});

it("enables only explicitly opted-in development integrations", () => {
  expect(
    devIsolation({ isPackaged: false, env: { NEOREAD_DEV_PROTOCOL: "1" } }),
  ).toEqual({
    userDataDirectory: "NeoRead Dev",
    registerProtocol: true,
    enableConnector: false,
  });
  expect(
    devIsolation({ isPackaged: false, env: { NEOREAD_DEV_CONNECTOR: "1" } }),
  ).toEqual({
    userDataDirectory: "NeoRead Dev",
    registerProtocol: false,
    enableConnector: true,
  });
});
