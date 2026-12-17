import { use, useEffect, useRef, useSyncExternalStore } from "react";
import {
  AnimatePresence,
  motion,
  useReducedMotion as useSystemReducedMotion,
} from "motion/react";
import { SquareArrowOutUpRight, X } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import { t } from "../i18n";
import { useReducedMotion } from "../motion";
import { useReaderStore } from "../store";
import { closeQuickChat, quickChatWidth, useQuickChat } from "./quick-chat";
import type { WorkbenchComposerStore } from "./composer-store";
import { ActivityContext } from "./workbench-activity";
import { LiveWorkbench } from "./LiveWorkbench";
import { QuickChatResizer } from "./QuickChatResizer";

const subscribeResize = (listener: () => void) => {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
};
// A conversation fills this height; the stylesheet still caps it to the viewport.
const conversationHeight = () =>
  Math.round(Math.min(Math.max(420, window.innerHeight * 0.5), 720));

/** A small panel over the library holding the workbench's new-task view. Its
 *  conversations are ordinary workbench sessions. */
export function WorkbenchQuickChat({
  visible,
  composerStore,
  onSettings,
  onAbout,
  onQuickFind,
}: {
  visible: boolean;
  composerStore: WorkbenchComposerStore;
  onSettings: () => void;
  onAbout: () => void;
  onQuickFind: () => void;
}) {
  const { open, anchor, session } = useQuickChat();
  const activity = use(ActivityContext);
  const openWorkbench = useReaderStore((state) => state.openWorkbench);
  const width = useReaderStore((state) =>
    quickChatWidth(state.theme.quickChatWidth),
  );
  const systemReduced = useSystemReducedMotion() === true;
  const appReduced = useReducedMotion();
  const reduced = systemReduced || appReduced;
  const panel = useRef<HTMLDivElement>(null);
  const shown = open && visible && !!anchor;
  const expandedHeight = useSyncExternalStore(
    subscribeResize,
    conversationHeight,
  );
  // A new task only needs its greeting and composer; once sent, the panel
  // grows into the conversation with the composer at its bottom.
  const height = session ? expandedHeight : "auto";
  useEffect(() => {
    if (!shown) return;
    // The composer mounts with the panel; focus it once it exists.
    const frame = requestAnimationFrame(() =>
      panel.current
        ?.querySelector<HTMLTextAreaElement>("textarea")
        ?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  }, [shown]);
  const openInWorkbench = () => {
    if (session) activity?.setTarget({ sessionId: session.id });
    useQuickChat.setState({ open: false });
    openWorkbench();
  };
  const collapsed = { opacity: 0, scale: reduced ? 1 : 0.1 };
  return (
    <AnimatePresence>
      {shown && (
        <motion.div
          ref={panel}
          role="dialog"
          aria-label={session?.title || t("新会话")}
          className="workbench-quick-chat"
          style={{
            right: anchor.right,
            bottom: anchor.bottom,
            width,
            transformOrigin: "100% 100%",
          }}
          initial={{ ...collapsed, height }}
          animate={{ opacity: 1, scale: 1, height }}
          exit={collapsed}
          transition={
            reduced
              ? { duration: 0 }
              : { type: "spring", duration: 0.4, bounce: 0.12 }
          }
          onKeyDown={(event) => {
            if (
              event.key !== "Escape" ||
              event.defaultPrevented ||
              event.nativeEvent.isComposing ||
              // Menus and popovers are portalled elsewhere and close themselves.
              !(event.target instanceof Node) ||
              !panel.current?.contains(event.target)
            )
              return;
            event.preventDefault();
            closeQuickChat();
          }}
        >
          <QuickChatResizer panel={panel} />
          <header className="workbench-quick-chat-header">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("在工作台打开")}
              title={t("在工作台打开")}
              onClick={openInWorkbench}
            >
              <SquareArrowOutUpRight />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("关闭浮窗")}
              title={t("关闭浮窗")}
              onClick={closeQuickChat}
            >
              <X />
            </Button>
          </header>
          <LiveWorkbench
            compact
            active
            composerStore={composerStore}
            // Hiding the library unmounts the panel; it comes back on the
            // same conversation.
            initialSessionId={session?.id}
            onSessionChange={(next) => useQuickChat.setState({ session: next })}
            onSettings={onSettings}
            onAbout={onAbout}
            onQuickFind={onQuickFind}
          />
        </motion.div>
      )}
    </AnimatePresence>
  );
}
