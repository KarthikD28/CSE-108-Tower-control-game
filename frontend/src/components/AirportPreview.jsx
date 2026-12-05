// Small SVG drawing of an airport's runways, used on the airport cards.
export default function AirportPreview({ airport }) {
  const [x0, y0, x1, y1] = airport.bounds;
  const pad = 400;
  const w = x1 - x0 + pad * 2, h = y1 - y0 + pad * 2;
  return (
    <svg className="preview" viewBox={`${x0 - pad} ${-(y1 + pad)} ${w} ${h}`} preserveAspectRatio="xMidYMid meet">
      <defs>
        <radialGradient id={`g-${airport.icao}`} cx="50%" cy="50%" r="60%">
          <stop offset="0%" stopColor="#12223d" />
          <stop offset="100%" stopColor="#060b16" />
        </radialGradient>
      </defs>
      <rect x={x0 - pad * 4} y={-(y1 + pad * 4)} width={w + pad * 6} height={h + pad * 6} fill={`url(#g-${airport.icao})`} />
      {[1, 2, 3].map((k) => (
        <circle key={k} cx={(x0 + x1) / 2} cy={-(y0 + y1) / 2} r={k * Math.max(w, h) * 0.2} fill="none" stroke="#1e3a5f" strokeWidth={Math.max(w, h) / 400} opacity="0.6" />
      ))}
      {airport.runways.map((r) => (
        <line
          key={r.id}
          x1={r.a[0]} y1={-r.a[1]} x2={r.b[0]} y2={-r.b[1]}
          stroke="#8ea3c2" strokeWidth={Math.max(r.width * 1.6, w / 90)} strokeLinecap="butt"
        />
      ))}
    </svg>
  );
}
