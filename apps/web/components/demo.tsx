'use client';

import { useEffect, useState } from 'react';

const PEOPLE = {
  Maya: '#e4572e',
  Jonas: '#2e86ab',
} as const;
type Name = keyof typeof PEOPLE;

/** Both people type at once: each has a line that fills in from the left. */
const LINES: { text: string; by?: Name; from?: number }[] = [
  { text: 'def shipping(order):' },
  { text: '    if order.total >= 50:', by: 'Maya', from: 7 },
  { text: '        return 0' },
  { text: '    return order.weight * RATE', by: 'Jonas', from: 11 },
];
const STEPS = Math.max(...LINES.map((l) => l.text.length - (l.from ?? l.text.length)));

/** The sign-in page's illustration: what the product does, in miniature. */
export function Demo() {
  const [step, setStep] = useState(STEPS);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let current = 0;
    const timer = setInterval(() => {
      setStep(current);
      current += 1;
      if (current > STEPS) clearInterval(timer);
    }, 110);
    return () => clearInterval(timer);
  }, []);

  return (
    <figure aria-label="Maya and Jonas editing the same function at the same time">
      <pre
        aria-hidden
        className="overflow-hidden font-mono text-[clamp(0.95rem,2.1vw,1.45rem)] leading-[2.3]"
      >
        {LINES.map(({ text, by, from = 0 }) => (
          <div key={text}>
            {by ? text.slice(0, from + step) : text}
            {by && (
              <span className="relative">
                <span
                  className="absolute inset-y-0 -top-0.5 h-[1.4em] w-0.5"
                  style={{ background: PEOPLE[by] }}
                />
                <span
                  className="absolute -top-[1.35em] left-0 rounded-sm rounded-bl-none px-1.5 font-sans text-xs/5 font-semibold text-white"
                  style={{ background: PEOPLE[by] }}
                >
                  {by}
                </span>
              </span>
            )}
          </div>
        ))}
      </pre>
    </figure>
  );
}
