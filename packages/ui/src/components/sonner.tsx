"use client";

import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import { buttonVariants } from "@neoread/ui/components/button";
import { cn } from "@neoread/ui/lib/utils";

/**
 * shadcn Sonner toaster. Rendering into `document.body` keeps notifications
 * above this app's isolated shell, portalled dialogs and guided tour.
 *
 * Every toast uses one card layout: icon, title and close on the first row;
 * description and buttons below at full width. Tinted (rich color) toasts
 * switch buttons to ghost in `styles/sonner.css`.
 */
function Toaster({ style, toastOptions, ...props }: ToasterProps) {
  return createPortal(
    <Sonner
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
        close: <XIcon />,
      }}
      toastOptions={{
        unstyled: true,
        closeButtonAriaLabel: document.documentElement.lang.startsWith("en")
          ? "Close"
          : "关闭",
        ...toastOptions,
        classNames: {
          // DOM order is close, icon, content(title, description), buttons;
          // flex order puts icon, title and close on one row.
          toast:
            "flex w-(--width) flex-wrap items-start gap-x-2 gap-y-1.5 rounded-lg border border-border bg-popover px-3 py-2.5 text-sm text-popover-foreground shadow-lg",
          icon: "relative flex h-5 w-4 shrink-0 items-center justify-center [&_svg]:size-4",
          content: "contents",
          title: "min-w-0 flex-1 font-medium leading-5",
          description:
            "order-2 basis-full leading-5 whitespace-pre-line text-muted-foreground",
          closeButton: cn(
            buttonVariants({ variant: "ghost", size: "icon-xs" }),
            "order-1 -my-0.5 -mr-1",
          ),
          actionButton: cn(
            buttonVariants({ size: "sm" }),
            "order-3 mt-1 h-auto min-h-7 basis-full py-1 whitespace-normal",
          ),
          cancelButton: cn(
            buttonVariants({ variant: "ghost", size: "sm" }),
            "order-3 h-auto min-h-7 basis-full py-1 whitespace-normal",
          ),
          ...toastOptions?.classNames,
        },
      }}
      style={
        {
          "--border-radius": "var(--radius)",
          zIndex: 2147483647,
          ...style,
        } as CSSProperties
      }
      {...props}
    />,
    document.body,
  );
}

export { Toaster };
