import React, { useCallback, useEffect, useMemo, useState } from 'react';

const COLORS = ['#1f6b47', '#5cc896', '#e8b84b', '#111311', '#9fd6b9'];
const COUNT = 34;

// One burst counter and trigger for a view. Skipped when the Mac asks for less motion.
export function useConfetti() {
  const [burst, setBurst] = useState(0);
  const celebrate = useCallback(() => {
    if (
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }
    setBurst((n) => n + 1);
  }, []);
  return [burst, celebrate];
}

export default function Confetti({ burst }) {
  const [visible, setVisible] = useState(false);

  const pieces = useMemo(() => {
    if (!burst) return [];
    return Array.from({ length: COUNT }, (_, index) => {
      const spread = Math.random() - 0.5;
      const size = 5 + Math.floor(Math.random() * 5);
      return {
        left: `${50 + (Math.random() - 0.5) * 12}vw`,
        '--x1': `${(spread * 34).toFixed(2)}vw`,
        '--x2': `${(spread * 46).toFixed(2)}vw`,
        '--y1': `${(-13 - Math.random() * 16).toFixed(2)}vh`,
        '--y2': `${(20 + Math.random() * 24).toFixed(2)}vh`,
        '--r1': `${Math.round((Math.random() - 0.5) * 420)}deg`,
        '--r2': `${Math.round((Math.random() - 0.5) * 760)}deg`,
        '--dur': `${(1.05 + Math.random() * 0.55).toFixed(2)}s`,
        '--delay': `${(Math.random() * 0.1).toFixed(2)}s`,
        '--color': COLORS[Math.floor(Math.random() * COLORS.length)],
        '--w': `${size}px`,
        '--h': `${index % 4 === 0 ? size * 2 : size}px`,
        '--radius': index % 5 === 0 ? '50%' : '2px',
      };
    });
  }, [burst]);

  useEffect(() => {
    if (!burst) return undefined;
    setVisible(true);
    const timer = setTimeout(() => setVisible(false), 2300);
    return () => clearTimeout(timer);
  }, [burst]);

  if (!burst || !visible || pieces.length === 0) return null;

  return (
    <div className="confetti" key={burst} aria-hidden="true">
      {pieces.map((style, index) => (
        <span key={index} className="confetti-piece" style={style} />
      ))}
    </div>
  );
}
