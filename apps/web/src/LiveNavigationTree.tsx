import {
  memo,
  useLayoutEffect,
  useState,
  type ComponentProps,
  type RefObject,
} from "react";
import type { DocumentLocation } from "@neoread/core";
import { NavigationTree } from "./NavigationTree";

/** Update the outline without rendering the other reading panels on scroll. */
export const LiveNavigationTree = memo(function LiveNavigationTree({
  location,
  changed,
  ...props
}: Omit<ComponentProps<typeof NavigationTree>, "location"> & {
  location: RefObject<DocumentLocation | undefined>;
  changed: RefObject<
    ((next: DocumentLocation | undefined) => void) | undefined
  >;
}) {
  const [current, setCurrent] = useState(() => location.current);
  useLayoutEffect(() => {
    changed.current = setCurrent;
    setCurrent(location.current);
    return () => {
      changed.current = undefined;
    };
  }, [changed, location]);
  return <NavigationTree {...props} location={current} />;
});
