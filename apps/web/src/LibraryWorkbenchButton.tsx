import { t } from "./i18n";
import { Button } from "@neoread/ui/components/button";
import { cn } from "@neoread/ui/lib/utils";
import { toggleQuickChat, useQuickChat } from "./workbench/quick-chat";
import darkLogo from "./assets/workbench-logo-light.png";
import lightLogo from "./assets/workbench-logo-dark.png";

/** The app mark, dark on light surfaces and light on dark ones. */
export function WorkbenchLogo({ className }: { className?: string }) {
  const image = (src: string, shown: string) => (
    <img
      src={src}
      alt=""
      draggable={false}
      className={cn("shrink-0", shown, className)}
    />
  );
  return (
    <>
      {image(darkLogo, "dark:hidden")}
      {image(lightLogo, "hidden dark:block")}
    </>
  );
}

/** Quick-chat entry floating at the bottom right of a library body. */
export function LibraryWorkbenchButton() {
  const open = useQuickChat((state) => state.open);
  return (
    <Button
      size="icon-lg"
      variant="outline"
      className="library-fab"
      aria-label={t("新会话")}
      aria-expanded={open}
      aria-haspopup="dialog"
      title={t("新会话")}
      onClick={(event) => toggleQuickChat(event.currentTarget)}
    >
      <WorkbenchLogo className="size-5" />
    </Button>
  );
}
