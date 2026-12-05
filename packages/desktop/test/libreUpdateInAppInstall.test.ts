import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─────────────────────────────────────────────────────────────────────────────
// 本文件覆盖「自有 Release 应用内一键更新」（libreInAppUpdateInstall=true）这条链路。
//
// 与 autoUpdaterSelfHostedManualCheck.test.ts 的分工：那个文件守的是**只检测**
// 形态（手动检查不碰 electron-updater）；本文件守的是**可安装**形态。两者共用
// selfHostedReleaseUpdates=true，靠第二个开关分流，因此不能互相替代。
//
// 这里要钉死三件真实会出事的事：
//   1. 手动检查必须走 electron-updater 的可安装链路，而不是只返回一个下载页；
//      否则用户点「检查更新」永远只能拿到浏览器链接，一键更新形同虚设。
//   2. 结果里**不能带 downloadUrl**：UI 见到该字段就把主按钮换成「前往下载」，
//      那正是本次要去掉的体验。
//   3. 自有调度不得装上厂商轮询表：厂商 manifest 返回的是官方 ZCode 版本，
//      装回去会覆盖本分支品牌与默认关闭设置（2026-10-17 实测过一次点击后
//      15 分钟弹出官方 3.15.3）。
// ─────────────────────────────────────────────────────────────────────────────

const { loggerInfoMock, loggerWarnMock, loggerErrorMock, checkSelfHostedReleaseMock, readFileMock } =
  vi.hoisted(() => ({
    loggerInfoMock: vi.fn(),
    loggerWarnMock: vi.fn(),
    loggerErrorMock: vi.fn(),
    checkSelfHostedReleaseMock: vi.fn(),
    readFileMock: vi.fn(),
  }));

const { autoUpdaterMock } = vi.hoisted(() => {
  const { EventEmitter } = require("node:events") as typeof import("node:events");
  const mock = Object.assign(new EventEmitter(), {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    disableDifferentialDownload: false,
    forceDevUpdateConfig: false,
    currentVersion: null,
    downloadedUpdateHelper: null,
    installerPath: null,
    logger: null,
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    setFeedURL: vi.fn(),
    quitAndInstall: vi.fn(),
    verifyUpdateCodeSignature: undefined as unknown,
  });
  return { autoUpdaterMock: mock };
});

const sentChannels: Array<{ channel: string; payload: unknown }> = [];
const { windowMock } = vi.hoisted(() => ({ windowMock: { current: null as unknown } }));

vi.mock("electron", () => {
  const win = {
    isDestroyed: () => false,
    webContents: {
      id: 7,
      send: (channel: string, payload: unknown) => {
        sentChannels.push({ channel, payload });
      },
    },
  };
  windowMock.current = win;
  return {
    app: {
      isPackaged: true,
      getVersion: () => "4.0.0",
      getAppPath: () => "/tmp/zcode-libre-app",
      getPath: () => "/tmp/zcode-libre-cache",
      relaunch: vi.fn(),
      exit: vi.fn(),
      on: vi.fn(),
      whenReady: () => Promise.resolve(),
    },
    BrowserWindow: {
      getAllWindows: () => [win],
      getFocusedWindow: () => win,
    },
    Menu: { setApplicationMenu: vi.fn(), getApplicationMenu: () => null, buildFromTemplate: vi.fn() },
    dialog: { showMessageBox: vi.fn() },
    ipcMain: { handle: vi.fn(), on: vi.fn() },
    net: { request: vi.fn() },
    shell: { openExternal: vi.fn(), openPath: vi.fn() },
  };
});

vi.mock("electron-updater", () => {
  class CancellationToken {
    cancelled = false;
    cancel(): void {
      this.cancelled = true;
    }
  }
  class Provider {
    readonly isUseMultipleRangeRequest = false;
  }
  // autoUpdater.ts 用 instanceof 判定平台 updater 类型（Linux 包格式、NSIS 签名钩子），
  // 这些类必须存在，否则 init 直接抛 "Right-hand side of 'instanceof' is not an object"。
  class NsisUpdater {}
  class MacUpdater {}
  class DebUpdater {}
  class RpmUpdater {}
  class AppImageUpdater {}
  class PacmanUpdater {}
  // autoUpdater.ts 同时用到具名导入（Provider/CancellationToken）和默认导入上的
  // 平台类（pkg.NsisUpdater 等），两处都得给。
  const platformClasses = {
    NsisUpdater,
    MacUpdater,
    DebUpdater,
    RpmUpdater,
    AppImageUpdater,
    PacmanUpdater,
  };
  return {
    CancellationToken,
    Provider,
    ...platformClasses,
    default: { autoUpdater: autoUpdaterMock, ...platformClasses },
  };
});

vi.mock("../src/main/githubReleaseUpdates.js", () => ({
  checkSelfHostedRelease: checkSelfHostedReleaseMock,
}));

vi.mock("../src/main/logger.js", () => ({
  logger: { info: loggerInfoMock, warn: loggerWarnMock, error: loggerErrorMock, debug: vi.fn() },
}));

vi.mock("node:fs/promises", () => ({
  readFile: readFileMock,
  stat: vi.fn().mockRejectedValue(new Error("missing")),
  mkdir: vi.fn().mockResolvedValue(undefined),
  rm: vi.fn().mockResolvedValue(undefined),
  open: vi.fn().mockRejectedValue(new Error("missing")),
  copyFile: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("node:child_process", () => ({
  execFile: vi.fn(),
  spawn: vi.fn(),
}));

// Provider / 缓存 / 闸门都用真实实现的替身：本文件测的是接线，不是它们的内部逻辑
// （各自有独立单测）。
vi.mock("../src/main/libreUpdate/installSha256Cache.js", () => ({
  installSha256DownloadCache: vi.fn().mockResolvedValue(true),
  resolveLibreUpdateCacheDir: vi.fn().mockResolvedValue("/tmp/zcode-libre-cache"),
}));

vi.mock("../src/main/libreUpdate/libreReleaseProvider.js", () => ({
  LibreReleaseProvider: class {},
}));

vi.mock("../src/main/libreUpdate/installGate.js", () => ({
  verifyLibreUpdateInstaller: vi.fn().mockResolvedValue(null),
}));

vi.mock("../src/main/libreUpdate/sharedDataSafety.js", () => ({
  snapshotSharedData: vi.fn().mockResolvedValue({ backupDir: null, backedUp: [], skipped: [] }),
  isOfficialZCodeRunning: vi.fn().mockResolvedValue(false),
}));

import { checkForUpdateMenuClick, initAutoUpdater } from "../src/main/autoUpdater.js";

function findPayload(channel: string): unknown {
  return sentChannels.find((entry) => entry.channel === channel)?.payload;
}

describe("自有 Release 应用内一键更新：手动检查走可安装链路", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sentChannels.length = 0;
    readFileMock.mockRejectedValue(new Error("missing update config"));
    autoUpdaterMock.checkForUpdates.mockResolvedValue(null);
    autoUpdaterMock.downloadUpdate.mockResolvedValue([]);
    // 回落到只检测时也要给出真实形状的结果：checkSelfHostedRelease 永不抛异常，
    // 返回 undefined 会让 runSelfHostedReleaseCheck 读 outcome.kind 时崩在测试之外。
    checkSelfHostedReleaseMock.mockResolvedValue({ kind: "up-to-date", currentVersion: "4.0.0" });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("手动检查调用 electron-updater，而不是只检测的 checkSelfHostedRelease", async () => {
    await initAutoUpdater({ enabled: true });

    await checkForUpdateMenuClick(windowMock.current as never);

    // 关键：可安装形态必须让 electron-updater 真的去查自有 Provider。
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalled();
    // 只检测路径不该被走到，否则用户只能拿到浏览器下载页。
    expect(checkSelfHostedReleaseMock).not.toHaveBeenCalled();
    // 也不该退回「开发环境不检查更新」。
    expect(findPayload("zcode:update-check-result")).not.toMatchObject({ kind: "dev-skipped" });
  });

  it("feed 指向自有 Release 的自定义 Provider，且关掉差分下载", () => {
    initAutoUpdater({ enabled: true });

    const feed = autoUpdaterMock.setFeedURL.mock.calls.at(-1)?.[0] as
      | { provider?: string; updateProvider?: unknown }
      | undefined;
    expect(feed?.provider).toBe("custom");
    expect(feed?.updateProvider).toBeDefined();
    // 本仓库不发 *.blockmap；开着差分只会白发两次请求再回落全量。
    expect(autoUpdaterMock.disableDifferentialDownload).toBe(true);
    // 自动下载/退出即安装必须保持关闭：只有显式入口能接管安装。
    expect(autoUpdaterMock.autoDownload).toBe(false);
    expect(autoUpdaterMock.autoInstallOnAppQuit).toBe(false);
  });

  it("发现新版本时结果不带 downloadUrl —— 主按钮应是「下载并更新」", async () => {
    // init 是异步的，事件监听在函数体后半段注册；不等它跑完就点击，
    // update-available 会发给一个还没挂监听的 emitter，结果被静默丢掉。
    await initAutoUpdater({ enabled: true });
    autoUpdaterMock.checkForUpdates.mockImplementation(async () => {
      autoUpdaterMock.emit("update-available", {
        version: "4.1.0",
        files: [
          {
            url: "https://github.com/BaiLuNuanKong/ZCode-Libre-AutoUpdate/releases/download/v4.1.0/ZCode-Libre-4.1.0-win-x64.exe",
            sha2: "a".repeat(64),
          },
        ],
        releaseDate: "2026-12-01T00:00:00Z",
      });
      return null;
    });

    await checkForUpdateMenuClick(windowMock.current as never);
    await vi.waitFor(() => {
      expect(findPayload("zcode:update-check-result")).toBeDefined();
    });

    const result = findPayload("zcode:update-check-result") as Record<string, unknown>;
    expect(result["kind"]).toBe("available");
    expect(result["version"]).toBe("4.1.0");
    // 带上 downloadUrl 会让 UI 换成「前往下载」，一键更新就没了。
    expect(result["downloadUrl"]).toBeUndefined();
  });

  it("自有检查后不会装上厂商轮询表（跨 15min / 2min 两个厂商间隔）", async () => {
    vi.useFakeTimers();
    // enabled 必须为 true：false 时 init 顶部就返回，recheckAfterDownload 根本没装，
    // 这条断言会变成假绿。
    await initAutoUpdater({ enabled: true });
    autoUpdaterMock.checkForUpdates.mockClear();

    await checkForUpdateMenuClick(windowMock.current as never);
    await vi.advanceTimersByTimeAsync(0);

    // init 时配置 feed 本身不发请求，这里清零后只统计后续轮询。
    autoUpdaterMock.checkForUpdates.mockClear();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);

    expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled();
  });

  // 这条守的是本次实现中真实踩到的坑：initAutoUpdater({ enabled: false }) 在顶部就
  // return，applyLibreReleaseProvider 从未执行，feed 仍是打包进来的占位
  // http://localhost:8081。此时若手动检查仍走 checkForUpdates()，就是拿占位 feed
  // 发真请求 —— 正是 autoUpdaterDisabledForProductFlavor 要防的事。
  // 所以「策略开启」不等于「链路就绪」，两者必须分别判断。
  it("构建期未启用时不得对占位 feed 发请求，回落只检测", async () => {
    await initAutoUpdater({ enabled: false });

    await checkForUpdateMenuClick(windowMock.current as never);

    expect(autoUpdaterMock.setFeedURL).not.toHaveBeenCalled();
    expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled();
    // 回落到只检测形态：仍然给用户一个结果，而不是静默无响应。
    expect(checkSelfHostedReleaseMock).toHaveBeenCalled();
  });

  it("构建期未启用时不装自有 6h 调度", async () => {
    vi.useFakeTimers();
    await initAutoUpdater({ enabled: false });
    autoUpdaterMock.checkForUpdates.mockClear();

    await vi.advanceTimersByTimeAsync(7 * 60 * 60 * 1000);

    expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled();
  });

  it("6 小时自有调度确实会触发一次检查", async () => {
    vi.useFakeTimers();
    await initAutoUpdater({ enabled: true });
    await vi.advanceTimersByTimeAsync(0);
    autoUpdaterMock.checkForUpdates.mockClear();

    // 5 小时还不该查。
    await vi.advanceTimersByTimeAsync(5 * 60 * 60 * 1000);
    expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled();

    // 跨过 6 小时边界后应查一次。
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1);
  });
});