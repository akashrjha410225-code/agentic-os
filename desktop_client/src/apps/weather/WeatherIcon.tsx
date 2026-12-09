"use client";
import React from "react";

export type WxIcon = "clear" | "partly" | "cloud" | "fog" | "rain" | "snow" | "storm";

const CSS = `
@keyframes wx-spin{to{transform:rotate(360deg)}}
@keyframes wx-drift{0%,100%{transform:translateX(-2px)}50%{transform:translateX(3px)}}
@keyframes wx-fall{0%{transform:translateY(-4px);opacity:0}30%{opacity:1}100%{transform:translateY(10px);opacity:0}}
@keyframes wx-flake{0%{transform:translate(0,-4px);opacity:0}30%{opacity:1}100%{transform:translate(3px,10px);opacity:0}}
@keyframes wx-flash{0%,60%,100%{opacity:0}65%,75%{opacity:1}}
@keyframes wx-fog{0%,100%{transform:translateX(-3px);opacity:.5}50%{transform:translateX(3px);opacity:1}}
.wx-sun{transform-origin:32px 32px;animation:wx-spin 24s linear infinite}
.wx-cloud{animation:wx-drift 6s ease-in-out infinite}
.wx-drop{animation:wx-fall 1.1s linear infinite}
.wx-flake{animation:wx-flake 2.2s linear infinite}
.wx-bolt{animation:wx-flash 2.6s linear infinite}
.wx-fogline{animation:wx-fog 4s ease-in-out infinite}
@media (prefers-reduced-motion:reduce){.wx-sun,.wx-cloud,.wx-drop,.wx-flake,.wx-bolt,.wx-fogline{animation:none}.wx-bolt{opacity:1}}
`;

const Cloud = ({ fill = "#cbd5e1", dx = 0, dy = 0 }: { fill?: string; dx?: number; dy?: number }) => (
  <g className="wx-cloud" transform={`translate(${dx} ${dy})`}>
    <path d="M18 44a9 9 0 0 1 1.5-17.9A12 12 0 0 1 42.6 24 10 10 0 0 1 46 44Z" fill={fill} />
  </g>
);
const Sun = ({ cx = 32, cy = 32, r = 9 }: { cx?: number; cy?: number; r?: number }) => (
  <g className="wx-sun" style={{ transformOrigin: `${cx}px ${cy}px` }}>
    {Array.from({ length: 8 }, (_, i) => (
      <line key={i} x1={cx} y1={cy - r - 4} x2={cx} y2={cy - r - 8} stroke="#fbbf24" strokeWidth={2.5} strokeLinecap="round" transform={`rotate(${i * 45} ${cx} ${cy})`} />
    ))}
    <circle cx={cx} cy={cy} r={r} fill="#fbbf24" />
  </g>
);
const Moon = () => <path d="M40 40a14 14 0 0 1-16-22 15 15 0 1 0 16 22Z" fill="#e2e8f0" transform="translate(4 4)" />;

/** Animated SVG weather glyph (CSS-only animation, honours prefers-reduced-motion). */
export function WeatherIcon({ icon, day = true, size = 48, label }: { icon: WxIcon | string; day?: boolean; size?: number; label?: string }) {
  const i = icon as WxIcon;
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} role="img" aria-label={label ?? i} style={{ overflow: "visible" }}>
      <style>{CSS}</style>
      {i === "clear" && (day ? <Sun /> : <Moon />)}
      {i === "partly" && (<>{day ? <Sun cx={26} cy={26} r={8} /> : <g transform="translate(-6 -6) scale(.9)"><Moon /></g>}<Cloud dx={4} dy={4} /></>)}
      {i === "cloud" && (<><Cloud fill="#94a3b8" dx={-6} dy={-4} /><Cloud dx={4} dy={4} /></>)}
      {i === "fog" && (<><Cloud fill="#cbd5e1" dy={-6} />{[0, 1, 2].map((k) => <line key={k} className="wx-fogline" style={{ animationDelay: `${k * 0.5}s` }} x1={16 + k * 3} y1={48 + k * 5} x2={48 - k * 3} y2={48 + k * 5} stroke="#94a3b8" strokeWidth={2.5} strokeLinecap="round" />)}</>)}
      {i === "rain" && (<><Cloud fill="#94a3b8" dy={-6} />{[0, 1, 2, 3].map((k) => <line key={k} className="wx-drop" style={{ animationDelay: `${k * 0.27}s` }} x1={22 + k * 7} y1={44} x2={20 + k * 7} y2={50} stroke="#38bdf8" strokeWidth={2.5} strokeLinecap="round" />)}</>)}
      {i === "snow" && (<><Cloud fill="#cbd5e1" dy={-6} />{[0, 1, 2, 3].map((k) => <circle key={k} className="wx-flake" style={{ animationDelay: `${k * 0.5}s` }} cx={22 + k * 7} cy={46} r={2} fill="#e0f2fe" />)}</>)}
      {i === "storm" && (<><Cloud fill="#64748b" dy={-6} /><path className="wx-bolt" d="M34 38 26 50h6l-3 10 11-15h-6l3-7Z" fill="#fbbf24" /></>)}
    </svg>
  );
}
