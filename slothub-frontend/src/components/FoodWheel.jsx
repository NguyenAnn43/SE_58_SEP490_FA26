import React, { useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';

/**
 * Vòng quay "Hôm nay ăn gì?" trong chatbot — 10 món bán chạy trong tuần, xếp theo thứ hạng (#1 ở đỉnh, theo chiều kim đồng hồ).
 * Món trúng do server chọn (winnerIndex) — vòng quay chỉ diễn hoạt cảnh rồi dừng đúng ô đó.
 * Mỗi lần spinKey đổi là quay lại từ góc hiện tại.
 */
const COLORS = ['#F27124', '#FFB347', '#FF8A5B', '#FFD166', '#F4A261', '#FFC9A3', '#E76F51', '#FFE0B2', '#FB923C', '#FDBA74'];
const SPIN_MS = 4200;
const SIZE = 280;
const R = SIZE / 2;

const polar = (deg, radius) => {
  const rad = ((deg - 90) * Math.PI) / 180;
  return [R + radius * Math.cos(rad), R + radius * Math.sin(rad)];
};

const slicePath = (start, end) => {
  const [x1, y1] = polar(start, R - 4);
  const [x2, y2] = polar(end, R - 4);
  const large = end - start > 180 ? 1 : 0;
  return `M ${R} ${R} L ${x1} ${y1} A ${R - 4} ${R - 4} 0 ${large} 1 ${x2} ${y2} Z`;
};

const shortName = (s = '', max = 14) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

const FoodWheel = ({ items = [], winnerIndex = 0, spinKey = 0, done = false, canRespin = false, onDone, onRespin }) => {
  const [rotation, setRotation] = useState(0);
  const rotationRef = useRef(0);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const n = items.length;
  const seg = 360 / Math.max(n, 1);
  const reduceMotion = typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const duration = reduceMotion ? 300 : SPIN_MS;

  useEffect(() => {
    if (!n || done) return undefined;
    // Ô i nằm ở góc (i + 0.5) * seg tính từ đỉnh theo chiều kim đồng hồ → xoay thêm (360 - góc đó) để ô dừng dưới kim
    const center = (winnerIndex + 0.5) * seg;
    const jitter = (Math.random() - 0.5) * seg * 0.6;
    const base = Math.ceil(rotationRef.current / 360) * 360;
    const target = base + 360 * (reduceMotion ? 1 : 6) + (360 - center) + jitter;
    const raf = requestAnimationFrame(() => {
      rotationRef.current = target;
      setRotation(target);
    });
    const timer = setTimeout(() => onDoneRef.current?.(), duration + 150);
    return () => { cancelAnimationFrame(raf); clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spinKey]);

  if (!n) return null;

  return (
    <div className="flex flex-col items-center gap-2 bg-white border border-orange-100 rounded-3xl p-3 shadow-sm">
      <div className="relative" style={{ width: SIZE, height: SIZE }}>
        {/* Kim chỉ */}
        <div className="absolute left-1/2 -translate-x-1/2 -top-1 z-10 w-0 h-0 border-l-[11px] border-r-[11px] border-t-[20px] border-l-transparent border-r-transparent border-t-[#D9480F] drop-shadow" />
        <svg
          width={SIZE}
          height={SIZE}
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          style={{
            transform: `rotate(${rotation}deg)`,
            transition: `transform ${duration}ms cubic-bezier(0.17, 0.67, 0.12, 1)`,
          }}
          role="img"
          aria-label={`Vòng quay gồm: ${items.map((i) => i.name).join(', ')}`}
        >
          <circle cx={R} cy={R} r={R - 1} fill="#FFF4EC" stroke="#F27124" strokeWidth="2" />
          {items.map((item, i) => {
            const start = i * seg;
            const mid = start + seg / 2;
            const [tx, ty] = polar(mid, R * 0.58);
            const win = done && i === winnerIndex;
            return (
              <g key={String(item._id)}>
                <path
                  d={n === 1 ? `M ${R} 4 A ${R - 4} ${R - 4} 0 1 1 ${R - 0.01} 4 Z` : slicePath(start, start + seg)}
                  fill={COLORS[i % COLORS.length]}
                  stroke="#fff"
                  strokeWidth="2"
                  opacity={done && !win ? 0.55 : 1}
                />
                <text
                  x={tx}
                  y={ty}
                  fill="#3b1d0a"
                  fontSize={n > 8 ? 9.5 : n > 6 ? 10 : 11.5}
                  fontWeight="800"
                  textAnchor="middle"
                  dominantBaseline="middle"
                  transform={`rotate(${mid - 90} ${tx} ${ty})`}
                >
                  {`${item.rank || i + 1}. ${shortName(item.name, n > 8 ? 12 : n > 6 ? 13 : 16)}`}
                </text>
              </g>
            );
          })}
          <circle cx={R} cy={R} r={22} fill="#fff" stroke="#F27124" strokeWidth="3" />
        </svg>
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none text-xl">🍽️</div>
      </div>

      <p className="text-[10.5px] font-bold text-gray-400">Top món bán chạy trong tuần · cập nhật mỗi thứ Hai</p>
      {!done ? (
        <p className="text-xs font-bold text-gray-500 animate-pulse">Đang quay…</p>
      ) : canRespin && n > 1 ? (
        <button
          type="button"
          onClick={onRespin}
          className="flex items-center gap-1.5 text-xs font-black px-4 py-1.5 rounded-xl border border-orange-200 text-[#D95F1B] bg-orange-50 hover:bg-orange-100"
        >
          <RotateCcw size={13} /> Quay lại
        </button>
      ) : null}
    </div>
  );
};

export default FoodWheel;
