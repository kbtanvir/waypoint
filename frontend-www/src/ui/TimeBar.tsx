import { useEffect, useRef } from 'react';
import { clock, HOUR_MS } from '../core/format';
import { useHour } from '../app/hooks';
import { hourStore } from '../app/store';

/** Play, the 0–48 h slider and a clock label. Hour changes never re-render the rest of the app. */
export function TimeBar({ frameStartMs, departMs, playing, onPlaying }: {
  frameStartMs: number; departMs: number; playing: boolean; onPlaying(on: boolean): void;
}) {
  const hour = useHour(), valid = frameStartMs + hour * HOUR_MS, raf = useRef(0);

  useEffect(() => {
    if (!playing) return;
    if (hourStore.get() >= 48) hourStore.set(0);
    let last = 0;
    const loop = (ts: number) => {
      raf.current = requestAnimationFrame(loop);
      if (ts - last < 300) return;
      last = ts;
      if (hourStore.get() >= 48) return onPlaying(false);
      hourStore.set(hourStore.get() + 1);
    };
    raf.current = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf.current);
  }, [playing, onPlaying]);

  return (
    <div className="panel timebar">
      <button className="play" aria-label={playing ? 'Pause forecast' : 'Play forecast'} onClick={() => onPlaying(!playing)}>{playing ? '❚❚' : '▶'}</button>
      <input type="range" min={0} max={48} step={1} value={hour} aria-label="Forecast hour after departure"
        aria-valuetext={`${hour} hours after departure hour, ${clock(valid, departMs)}`}
        onChange={(e) => { onPlaying(false); hourStore.set(+e.target.value); }} />
      <span className="clock" data-testid="clock">{clock(valid, departMs)}<small>+{hour} h</small></span>
    </div>
  );
}
