import { t } from "../i18n";
import { ShortcutPanel } from "../shortcuts/ShortcutPanel";
import { useState, type KeyboardEvent } from "react";
import { toast } from "sonner";
import {
  ChevronLeft,
  ChevronRight,
  Star,
  MessageSquare,
  Keyboard,
  MousePointerClick,
} from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import { ScrollArea } from "@neoread/ui/components/scroll-area";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@neoread/ui/components/tabs";
import { SceneCanvas } from "./SceneCanvas";
import { sceneFor } from "./scenes";
import {
  guideTopics,
  type GuideAction,
  type GuidePage,
  type GuideTopic,
} from "./topics";
import type { ReleaseItem } from "./releases";
import "./guide.css";

/** One step: the demonstration, then its explanation. */
function GuideStepView({ page }: { page: GuidePage }) {
  const { step, topic } = page;
  return (
    <>
      <div className="guide-stage">
        <SceneCanvas
          key={step.id}
          scene={sceneFor(step.scene)}
          label={t("演示：{{title}}", { title: step.title })}
        />
      </div>
      <DialogHeader className="gap-1.5">
        <p className="text-xs text-muted-foreground">
          {topic.title}
          {topic.steps.length > 1 &&
            ` · ${page.index + 1}/${topic.steps.length}`}
        </p>
        <DialogTitle className="text-base">{step.title}</DialogTitle>
        <DialogDescription className="leading-6">{step.body}</DialogDescription>
      </DialogHeader>
    </>
  );
}

function Dots({ count, current }: { count: number; current: number }) {
  if (count < 2) return <span />;
  return (
    <span className="guide-dots" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <span key={i} data-active={i === current || undefined} />
      ))}
    </span>
  );
}

const arrowKeys =
  (back: () => void, next: () => void) => (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest('[role="tablist"]')) return;
    if (event.key === "ArrowLeft") back();
    if (event.key === "ArrowRight") next();
  };

function TopicPanel({
  topic,
  onNextTopic,
  onPreviousTopic,
  onAction,
}: {
  topic: GuideTopic;
  onNextTopic?: () => void;
  onPreviousTopic?: () => void;
  onAction: (action: GuideAction) => void;
}) {
  const [index, setIndex] = useState(0);
  const step = Math.min(index, topic.steps.length - 1);
  const back = () => (step > 0 ? setIndex(step - 1) : onPreviousTopic?.());
  const next = () =>
    step < topic.steps.length - 1 ? setIndex(step + 1) : onNextTopic?.();
  return (
    <div className="guide-panel" onKeyDown={arrowKeys(back, next)}>
      <GuideStepView page={{ topic, step: topic.steps[step], index: step }} />
      <div className="guide-footer">
        <Dots count={topic.steps.length} current={step} />
        {topic.action && (
          <Button variant="ghost" onClick={() => onAction(topic.action!.kind)}>
            {topic.action.label}
          </Button>
        )}
        <Button
          variant="outline"
          size="icon"
          aria-label={t("上一步")}
          disabled={step === 0 && !onPreviousTopic}
          onClick={back}
        >
          <ChevronLeft />
        </Button>
        <Button
          variant="outline"
          size="icon"
          aria-label={t("下一步")}
          disabled={step === topic.steps.length - 1 && !onNextTopic}
          onClick={next}
        >
          <ChevronRight />
        </Button>
      </div>
    </div>
  );
}

/** Every guide topic, browsable at any time. */
export function GuideDialog({
  open,
  onOpenChange,
  topic,
  onTopicChange,
  onAction,
  onStartTour,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  topic: string;
  onTopicChange: (topic: string) => void;
  onAction: (action: GuideAction) => void;
  /** Runs the first-run tour again. */
  onStartTour?: () => void;
}) {
  const topics = guideTopics();
  const index = Math.max(
    0,
    topics.findIndex((entry) => entry.id === topic),
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="guide-dialog guide-browser sm:max-w-4xl">
        <DialogTitle className="sr-only">{t("指南")}</DialogTitle>
        <Tabs
          orientation="vertical"
          value={topic === "shortcuts" ? "shortcuts" : topics[index].id}
          onValueChange={(value) => onTopicChange(String(value))}
          className="guide-layout"
        >
          <div className="guide-nav">
            <h2 className="mb-3 px-2 text-sm font-medium">{t("指南")}</h2>
            <TabsList
              variant="line"
              aria-label={t("指南主题")}
              className="w-full"
            >
              <TabsTrigger value="shortcuts" className="h-9 px-2">
                <Keyboard />
                {t("快捷键")}
              </TabsTrigger>
              <div className="my-2 w-full border-t" role="separator" />
              {topics.map((entry) => (
                <TabsTrigger
                  key={entry.id}
                  value={entry.id}
                  className="h-9 px-2"
                >
                  <entry.icon />
                  {entry.title}
                </TabsTrigger>
              ))}
            </TabsList>
            {onStartTour && (
              <Button
                variant="ghost"
                className="mt-2 h-9 w-full justify-start px-2 font-normal"
                onClick={onStartTour}
              >
                <MousePointerClick />
                {t("重新开始新手引导")}
              </Button>
            )}
          </div>
          <TabsContent value="shortcuts" className="min-w-0">
            <ShortcutPanel />
          </TabsContent>
          {topics.map((entry, i) => (
            <TabsContent key={entry.id} value={entry.id} className="min-w-0">
              <TopicPanel
                topic={entry}
                onAction={onAction}
                onPreviousTopic={
                  i > 0 ? () => onTopicChange(topics[i - 1].id) : undefined
                }
                onNextTopic={
                  i < topics.length - 1
                    ? () => onTopicChange(topics[i + 1].id)
                    : undefined
                }
              />
            </TabsContent>
          ))}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

/** What changed in this version; topics link to their demonstration. */
export function ReleaseNotesDialog({
  open,
  version,
  items,
  onClose,
  onShowTopic,
}: {
  open: boolean;
  version: string;
  items: ReleaseItem[];
  onClose: () => void;
  onShowTopic: (topic: string) => void;
}) {
  const [opening, setOpening] = useState(false);
  const visitGitHub = async (issues: boolean) => {
    const url = `https://github.com/cynicalight/NeoRead${issues ? "/issues/new/choose" : ""}`;
    setOpening(true);
    try {
      if (window.neoreadDesktop?.openExternal) {
        await window.neoreadDesktop.openExternal(url);
      } else {
        const opened = window.open(url, "_blank");
        if (!opened)
          throw new Error(t("无法打开浏览器，请允许弹出窗口后重试。"));
        opened.opener = null;
      }
      onClose();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : t("无法打开链接，请重试。"),
      );
    } finally {
      setOpening(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(value) => !value && onClose()}>
      <DialogContent
        showCloseButton={false}
        className="release-dialog sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>
            {t("NeoRead {{version}} 更新内容", { version })}
          </DialogTitle>
          <DialogDescription>
            {items.length ? t("本次更新的主要变化") : t("已更新到新版本。")}
          </DialogDescription>
        </DialogHeader>
        <ScrollArea className="release-body">
          {items.length > 0 && (
            <ul className="space-y-4">
              {items.map((item) => (
                <li key={item.title} className="space-y-1">
                  <p className="font-medium">{item.title}</p>
                  {item.body && (
                    <p className="leading-6 text-muted-foreground">
                      {item.body}
                    </p>
                  )}
                  {item.topic &&
                    guideTopics().some((entry) => entry.id === item.topic) && (
                      <Button
                        variant="link"
                        className="h-auto p-0"
                        onClick={() => onShowTopic(item.topic!)}
                      >
                        {t("查看演示")}
                      </Button>
                    )}
                </li>
              ))}
            </ul>
          )}
          <p className="text-sm leading-6 text-muted-foreground">
            {t(
              "如果 NeoRead 对你有帮助，欢迎在 GitHub 点个 Star。遇到问题或有建议，也欢迎提交 Issue。",
            )}
          </p>
        </ScrollArea>
        <DialogFooter variant="action" className="release-actions">
          <Button
            autoFocus
            disabled={opening}
            onClick={() => void visitGitHub(false)}
          >
            <Star />
            {t("去 GitHub 点 Star")}
          </Button>
          <Button
            variant="outline"
            disabled={opening}
            onClick={() => void visitGitHub(true)}
          >
            <MessageSquare />
            {t("已点 Star，去提 Issue")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
