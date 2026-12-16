import type { CSSProperties } from "react";
import "./workbench-mascot.css";

export type WorkbenchMascotStatus = "idle" | "thinking" | "notify" | "sleeping";

/** 灵感云形象：呼吸、眨眼与外围圆点全部是 CSS 动画，只动 transform / opacity。 */
export function WorkbenchMascot({
  status = "idle",
  size = 64,
  color = "#F0766B",
  className = "",
}: {
  status?: WorkbenchMascotStatus;
  size?: number;
  color?: string;
  className?: string;
}) {
  const style: CSSProperties & { "--bot": string } = { "--bot": color };
  return (
    <svg
      viewBox="0 0 120 120"
      width={size}
      height={size}
      className={`workbench-mascot ${className}`}
      data-status={status}
      style={style}
      aria-hidden="true"
    >
      <g className="workbench-mascot-dots">
        <circle className="workbench-mascot-dot" cx="92" cy="24" r="2.5" />
        <circle className="workbench-mascot-dot badge" cx="102" cy="21" r="5" />
        <circle className="workbench-mascot-dot" cx="107" cy="34" r="3" />
        <circle className="workbench-mascot-dot" cx="24" cy="90" r="4.5" />
        <circle className="workbench-mascot-dot" cx="34" cy="97" r="2.5" />
      </g>
      <g className="workbench-mascot-body">
        <path d="M37.18 43.12A23 23 0 0 1 82.82 43.12A20 20 0 1 1 86.01 82.97A17 17 0 0 1 60 87.96A17 17 0 0 1 33.99 82.97A20 20 0 1 1 37.18 43.12Z" />
        {status === "thinking" ? (
          <path
            d="M38 53l14 5m30-5-14 5M47 62v3m26-3v3M56 72h8"
            fill="none"
            stroke="white"
            strokeWidth="5"
            strokeLinecap="round"
          />
        ) : status === "notify" ? (
          <path
            d="M37 60q8-15 16 0m14 0q8-15 16 0M51 68q9 13 18 0"
            fill="none"
            stroke="white"
            strokeWidth="5"
            strokeLinecap="round"
          />
        ) : (
          <g className="workbench-mascot-eyes">
            <path d="M37.5 60C37.5 54.5 54.5 54.5 54.5 60C54.5 62.6 51.6 63.8 49.2 62.7C47.4 61.9 44.6 61.9 42.8 62.7C40.4 63.8 37.5 62.6 37.5 60Z" />
            <path d="M65.5 60C65.5 54.5 82.5 54.5 82.5 60C82.5 62.6 79.6 63.8 77.2 62.7C75.4 61.9 72.6 61.9 70.8 62.7C68.4 63.8 65.5 62.6 65.5 60Z" />
          </g>
        )}
        <path
          className="workbench-mascot-shut"
          d="M38.5 59Q46 63.5 53.5 59M66.5 59Q74 63.5 81.5 59"
        />
      </g>
    </svg>
  );
}
