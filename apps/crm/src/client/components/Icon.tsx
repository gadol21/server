import { useId } from "react";
import { ICONS, type IconName, type SvgPrimitive } from "../icons.js";

export interface IconProps {
  name: IconName;
  size?: number;
  className?: string;
  label?: string;
}

function renderShape(shape: SvgPrimitive, index: number, brandGradId: string | null) {
  switch (shape.tag) {
    case "path":
      return <path key={index} d={shape.d} fill={shape.fill} />;
    case "circle":
      return <circle key={index} cx={shape.cx} cy={shape.cy} r={shape.r} />;
    case "line":
      return <line key={index} x1={shape.x1} y1={shape.y1} x2={shape.x2} y2={shape.y2} />;
    case "polyline":
      return <polyline key={index} points={shape.points} />;
    case "rect":
      return (
        <rect
          key={index}
          width={shape.width}
          height={shape.height}
          x={shape.x}
          y={shape.y}
          rx={shape.rx}
          ry={shape.ry}
          fill={shape.fill ?? (brandGradId ? `url(#${brandGradId})` : undefined)}
        />
      );
  }
}

export function Icon({ name, size = 16, className, label }: IconProps) {
  const uniqueId = useId();
  const spec = ICONS[name];
  const cls = className ? `ui-icon ${className}` : "ui-icon";
  const brandGradId = spec.mode === "brand" ? `crm-brand-grad-${uniqueId.replace(/:/g, "")}` : null;

  const paintProps =
    spec.mode === "stroke"
      ? {
          fill: "none" as const,
          stroke: "currentColor",
          strokeWidth: spec.strokeWidth ?? 1.9,
          strokeLinecap: "round" as const,
          strokeLinejoin: "round" as const,
        }
      : spec.mode === "fill"
        ? { fill: "currentColor" }
        : {};

  const a11yProps = label
    ? ({ role: "img", "aria-label": label } as const)
    : ({ "aria-hidden": true } as const);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox={spec.viewBox}
      className={cls}
      focusable="false"
      {...paintProps}
      {...a11yProps}
    >
      {brandGradId && (
        <defs>
          <linearGradient id={brandGradId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#6b4dff" />
            <stop offset="100%" stopColor="#3558e6" />
          </linearGradient>
        </defs>
      )}
      {spec.shapes.map((shape, idx) => renderShape(shape, idx, brandGradId))}
    </svg>
  );
}
