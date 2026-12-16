import { create } from "zustand";
import { getChatSession } from "../chat/session-registry";

interface QuickChatState {
  open: boolean;
  /** Distance of the opening button's bottom-right corner from the viewport's. */
  anchor?: { right: number; bottom: number };
  trigger?: HTMLElement;
  /** The conversation shown when the panel was last open. */
  session?: { id: string; title: string };
  /** The conversation the panel resumes with when it opens. */
  resume?: string;
}

export const useQuickChat = create<QuickChatState>(() => ({ open: false }));

export function closeQuickChat() {
  const { trigger } = useQuickChat.getState();
  useQuickChat.setState({ open: false });
  trigger?.focus({ preventScroll: true });
}

/** Opens the quick chat from `trigger`, or closes it when already open. A
 *  conversation still generating is resumed; otherwise a new one starts. */
export function toggleQuickChat(trigger: HTMLElement) {
  const { open, session } = useQuickChat.getState();
  if (open) return closeQuickChat();
  const rect = trigger.getBoundingClientRect();
  const running =
    !!session && getChatSession("", session.id).getSnapshot().busy;
  useQuickChat.setState({
    open: true,
    trigger,
    anchor: {
      right: window.innerWidth - rect.right,
      bottom: window.innerHeight - rect.bottom,
    },
    resume: running ? session.id : undefined,
    session: running ? session : undefined,
  });
}

/** Width range of the quick chat panel, in CSS pixels. */
export const quickChatWidthLimits = { min: 320, max: 800 };
export const clampQuickChatWidth = (width: number) =>
  Math.round(
    Math.max(
      quickChatWidthLimits.min,
      Math.min(quickChatWidthLimits.max, width),
    ),
  );

/** The remembered width; the stylesheet still caps it to the viewport. */
export const quickChatWidth = (saved: number | undefined) =>
  typeof saved === "number" && Number.isFinite(saved)
    ? clampQuickChatWidth(saved)
    : undefined;
