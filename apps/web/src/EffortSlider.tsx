import { effortLabel } from "./model-efforts";
import { useState, type CSSProperties } from "react";
import type { ReasoningEffort } from "@neoread/core";
import { Slider } from "@neoread/ui/components/slider";

// Base UI emits a scalar for a single-thumb pointer interaction, even when
// the controlled value is a one-element array. Keyboard input can emit an array.
const effortFromSlider = (
  levels: ReasoningEffort[],
  value: number | readonly number[],
) => levels[typeof value === "number" ? value : value[0]!]!;
export function EffortSlider({
  levels,
  effort,
  disabled,
  label,
  onChange,
  onCommit,
}: {
  levels: ReasoningEffort[];
  effort: ReasoningEffort;
  disabled: boolean;
  label: string;
  onChange: (value: ReasoningEffort) => void;
  onCommit: (value: ReasoningEffort) => void;
}) {
  const [animateEffort, setAnimateEffort] = useState(true);
  return (
    <div className="effort-slider-wrap">
      <Slider
        className="effort-slider"
        min={0}
        max={Math.max(1, levels.length - 1)}
        step={1}
        value={[levels.indexOf(effort)]}
        disabled={disabled || levels.length < 2}
        data-instant={!animateEffort || undefined}
        style={
          {
            "--effort-position":
              levels.indexOf(effort) / Math.max(1, levels.length - 1),
          } as CSSProperties
        }
        thumbLabel={label}
        getAriaValueText={(_, value) => effortLabel(levels[value] ?? effort)}
        onValueChange={(value, details) => {
          setAnimateEffort(details.reason !== "keyboard");
          onChange(effortFromSlider(levels, value));
        }}
        onValueCommitted={(value) => onCommit(effortFromSlider(levels, value))}
      />
      <div className="effort-ticks" aria-hidden="true">
        {levels.map((value) => (
          <span key={value} />
        ))}
      </div>
    </div>
  );
}
