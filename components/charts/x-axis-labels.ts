export type AxisLabelJustify = "center" | "end" | "start";

/**
 * Edge ticks sit on the plot bounds. Centering those labels paints past the
 * chart and creates a horizontal scrollbar. Anchor the first label to the
 * right of its tick and the last to the left; a lone tick stays centered.
 */
export function axisLabelJustify(
  index: number,
  count: number
): AxisLabelJustify {
  if (count <= 1) {
    return "center";
  }
  if (index === 0) {
    return "start";
  }
  if (index === count - 1) {
    return "end";
  }
  return "center";
}

export const AXIS_LABEL_TRANSFORM: Record<AxisLabelJustify, string | undefined> =
  {
    center: "translateX(-50%)",
    end: undefined,
    start: undefined,
  };

/**
 * Transforms do not affect layout overflow. The last tick sits on the plot's
 * right edge, so a `left` box would still expand `scrollWidth`. Pin that label
 * with `right` so its border box stays inside the chart.
 */
export function axisLabelBoxStyle(x: number, justify: AxisLabelJustify) {
  if (justify === "end") {
    return {
      left: "auto",
      right: `calc(100% - ${x}px)`,
    };
  }

  return {
    left: x,
    right: "auto",
  };
}
