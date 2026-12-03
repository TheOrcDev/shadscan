export const CHART_OVERFLOW_VIEWPORTS = [
  { height: 820, label: "mobile-320", width: 320 },
  { height: 812, label: "mobile-375", width: 375 },
  { height: 900, label: "tablet-768", width: 768 },
  { height: 900, label: "desktop-1024", width: 1024 },
  { height: 900, label: "desktop-1280", width: 1280 },
  { height: 900, label: "desktop-1440", width: 1440 },
  { height: 1080, label: "desktop-1920", width: 1920 },
] as const;

export interface ChartOverflowReport {
  clippedLabels: { issues: string[]; text: string }[];
  labels: string[];
  overflowing: {
    className: string;
    clientWidth: number;
    dx: number;
    overflowX: string;
    scrollWidth: number;
    tag: string;
  }[];
}

export const measureDownloadsChartOverflow = (): ChartOverflowReport => {
  const heading = [...document.querySelectorAll("h2")].find(
    (node) => node.textContent === "Downloads per day"
  );
  const section = heading?.closest("section");
  const chart = section?.querySelector("[data-slot='chart']");

  if (!(section && chart instanceof HTMLElement)) {
    return {
      clippedLabels: [{ issues: ["missing-chart"], text: "" }],
      overflowing: [
        {
          className: "",
          clientWidth: 0,
          dx: 1,
          overflowX: "missing",
          scrollWidth: 1,
          tag: "MISSING",
        },
      ],
      labels: [],
    };
  }

  const chartBox = chart.getBoundingClientRect();
  const overflowing = [...section.querySelectorAll("*")].flatMap((element) => {
    if (!(element instanceof HTMLElement || element instanceof SVGElement)) {
      return [];
    }
    if (element.clientWidth <= 0) {
      return [];
    }
    const dx = element.scrollWidth - element.clientWidth;
    if (dx <= 0) {
      return [];
    }
    const style = getComputedStyle(element);
    return [
      {
        className:
          typeof element.className === "string"
            ? element.className.slice(0, 180)
            : element.tagName,
        clientWidth: element.clientWidth,
        dx,
        overflowX: style.overflowX,
        scrollWidth: element.scrollWidth,
        tag: element.tagName,
      },
    ];
  });

  const labelNodes = [...section.querySelectorAll(".text-chart-label")];
  const labels = labelNodes
    .map((node) => node.textContent?.trim() ?? "")
    .filter(Boolean);
  const clippedLabels = labelNodes.flatMap((node) => {
    const text = node.textContent?.trim() ?? "";
    const box = node.getBoundingClientRect();
    const issues: string[] = [];
    if (box.left < chartBox.left - 0.5) {
      issues.push("clipped-left");
    }
    if (box.right > chartBox.right + 0.5) {
      issues.push("clipped-right");
    }
    if (text.length > 0 && box.width < 8) {
      issues.push("too-narrow");
    }
    return issues.length > 0 ? [{ issues, text }] : [];
  });

  return { clippedLabels, overflowing, labels };
};
