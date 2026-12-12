import { Fragment, useEffect, useState, type ReactNode } from "react";
import { settingsSaved } from "../neoread-settings";
import { useReaderStore } from "../store";
import { currentLanguage, setLanguage, type Language } from "./index";

/**
 * Applies the first language as the interface language. Text is read through
 * `t()` while rendering, so the tree below remounts once the language has
 * switched instead of every component subscribing to it.
 */
export function LanguageBoundary({
  initial,
  children,
}: {
  initial: Language;
  children: ReactNode;
}) {
  const chosen = useReaderStore((state) => state.theme.primaryLanguage);
  const [active, setActive] = useState(currentLanguage);
  useEffect(() => {
    const wanted = chosen ?? initial;
    if (wanted === active) return;
    let live = true;
    // The remount reloads settings from disk, so the choice must be saved first.
    void settingsSaved()
      .then(() => (live ? setLanguage(wanted) : undefined))
      .then(() => {
        if (live) setActive(wanted);
      });
    return () => {
      live = false;
    };
  }, [chosen, initial, active]);
  return <Fragment key={active}>{children}</Fragment>;
}
