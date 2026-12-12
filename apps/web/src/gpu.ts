import { t } from "./i18n";
import { api, type GPUStatus } from "@neoread/api";
import { toast } from "sonner";
import { create } from "zustand";

const toastId = "gpu-fallback";
const refreshGapMs = 2000;

export const useGPUStore = create<{
  status: GPUStatus | null;
  /** Settings section requested by the notification; consumed by App. */
  settingsRequest: number;
}>(() => ({ status: null, settingsRequest: 0 }));

let shown = false;
let closingQuietly = false;
let inflight: Promise<void> | undefined;
let lastRefresh = 0;

async function dismiss() {
  try {
    apply(await api.updateGPU({ action: "dismiss" }));
  } catch {
    // The notice stays on the server and returns after a restart.
  }
}

function closeToast() {
  if (!shown) return;
  shown = false;
  closingQuietly = true;
  toast.dismiss(toastId);
  closingQuietly = false;
}

function apply(status: GPUStatus) {
  useGPUStore.setState({ status });
  if (!status.notice) return closeToast();
  if (shown) return;
  shown = true;
  toast.info(t("显卡推理无响应，已改用 CPU"), {
    id: toastId,
    description: t("已关闭 GPU 加速，可在设置中重新开启。"),
    duration: Infinity,
    closeButton: true,
    action: {
      label: t("去设置"),
      onClick: () => {
        useGPUStore.setState((s) => ({
          settingsRequest: s.settingsRequest + 1,
        }));
        void dismiss();
      },
    },
    onDismiss: () => {
      if (closingQuietly) return;
      void dismiss();
    },
  });
}

/**
 * Reads the GPU acceleration state. Processing polls call this on every
 * change; requests are spaced by a short gap unless forced.
 */
export function refreshGPU(force = false): Promise<void> {
  if (inflight) return inflight;
  if (!force && Date.now() - lastRefresh < refreshGapMs)
    return Promise.resolve();
  lastRefresh = Date.now();
  inflight = api
    .gpu()
    .then(apply)
    .catch(() => {
      // Keep the last known state; the next poll retries.
    })
    .finally(() => {
      inflight = undefined;
    });
  return inflight;
}

export async function setGPUAcceleration(enabled: boolean) {
  try {
    apply(await api.updateGPU({ action: enabled ? "enable" : "disable" }));
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error));
  }
}
