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

export const AXIS_LABEL_JUSTIFY_CONTENT: Record<
  AxisLabelJustify,
  "center" | "flex-end" | "flex-start"
> = {
  center: "center",
  end: "flex-end",
  start: "flex-start",
};
