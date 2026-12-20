interface SparklineChartProps {
  values: number[];
  max?: number;
  color: string;
  height?: number;
}

export function SparklineChart({ values, max = 100, color, height = 44 }: SparklineChartProps) {
  const width = 220;
  const pts = (values.length > 1 ? values : [0, values[0] ?? 0]).map((v) =>
    Number.isFinite(v) ? v : 0,
  );
  const effectiveMax = Math.max(max, ...pts, 1);

  const coords = pts.map((val, idx) => {
    const x = (idx / Math.max(1, pts.length - 1)) * width;
    const y = height - (Math.max(0, val) / effectiveMax) * (height - 6) - 3;
    return { x, y };
  });

  const linePath = coords
    .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L ${width} ${height} L 0 ${height} Z`;
  const gradId = `spark-${color.replace(/[^a-zA-Z0-9]/g, '')}-${height}`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full overflow-visible"
      style={{ height }}
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.35" />
          <stop offset="100%" stopColor={color} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path d={linePath} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
