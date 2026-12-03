import { describe, expect, it } from "vitest";
import {
  AXIS_LABEL_TRANSFORM,
  axisLabelBoxStyle,
  axisLabelJustify,
} from "@/components/charts/x-axis-labels";

describe("axisLabelJustify", () => {
  it("centers a single tick", () => {
    expect(axisLabelJustify(0, 1)).toBe("center");
  });

  it("anchors the first label rightward and the last leftward", () => {
    expect(axisLabelJustify(0, 5)).toBe("start");
    expect(axisLabelJustify(4, 5)).toBe("end");
  });

  it("keeps interior ticks centered", () => {
    expect(axisLabelJustify(1, 5)).toBe("center");
    expect(axisLabelJustify(2, 5)).toBe("center");
    expect(axisLabelJustify(3, 5)).toBe("center");
  });

  it("anchors both ends when only two ticks are shown", () => {
    expect(axisLabelJustify(0, 2)).toBe("start");
    expect(axisLabelJustify(1, 2)).toBe("end");
  });

  it("keeps start labels flush left and end labels flush right", () => {
    expect(AXIS_LABEL_TRANSFORM.start).toBeUndefined();
    expect(AXIS_LABEL_TRANSFORM.center).toBe("translateX(-50%)");
    expect(AXIS_LABEL_TRANSFORM.end).toBeUndefined();
    expect(axisLabelBoxStyle(16, "start")).toEqual({
      left: 16,
      right: "auto",
    });
    expect(axisLabelBoxStyle(836, "end")).toEqual({
      left: "auto",
      right: "calc(100% - 836px)",
    });
  });
});
