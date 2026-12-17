import { useState } from 'react';
import { css, LAYER_INFO, LAYERS, mm1, RAIN_CHIPS, rampAt, type Layer } from '../core/ramps';
import { fmtInt } from '../core/format';

type Props = {
  layer: Layer;
  heatOn: boolean;
  rainUnit: 'in' | 'mm';
  loadLb: number;
  onLayer(l: Layer): void;
  onHeat(on: boolean): void;
  onRainUnit(u: 'in' | 'mm'): void;
};

const SHORT: Record<Layer, string> = { wind: 'Wind', rain: 'Rain', snow: 'Snow', risk: 'Risk' };

/** Layer switch and its legend. Every legend band equals a risk-rule band. The legend is one
 *  slim row (title and colour bands); the labelled bands are one tap away. */
export function LayerPanel({ layer, heatOn, rainUnit, loadLb, onLayer, onHeat, onRainUnit }: Props) {
  const info = LAYER_INFO[layer], rain = layer === 'rain', mm = rainUnit === 'mm';
  const [open, setOpen] = useState(false);
  const unit = rain ? `${mm ? 'mm' : 'in'}/hr` : info.unit;
  // Five swatches, lowest band first, for every layer.
  const swatches = rain
    ? [...RAIN_CHIPS].reverse().map((c) => css(rampAt('rain', c.v), 1))
    : [0, 1, 2, 3, 4].map((b) => (layer === 'risk'
      ? css(rampAt('risk', b + 0.5), 1)
      : `linear-gradient(90deg,${css(rampAt(layer, info.ticks[b] + 1e-6), 1)},${css(rampAt(layer, info.ticks[b + 1] - 1e-6), 1)})`));
  return (
    <>
      <div className="panel layers" role="group" aria-label="Weather layer">
        {LAYERS.map((l) => (
          <button key={l} aria-pressed={layer === l} aria-label={`${LAYER_INFO[l].name} layer`} onClick={() => onLayer(l)}>
            <span aria-hidden="true">{LAYER_INFO[l].icon}</span> {SHORT[l]}
          </button>
        ))}
        <button aria-pressed={heatOn} aria-label={heatOn ? 'Hide weather layer' : 'Show weather layer'}
          title={heatOn ? 'Hide the weather layer' : 'Show the weather layer'} onClick={() => onHeat(!heatOn)}>
          <span aria-hidden="true">{heatOn ? '◉' : '○'}</span> <span className="layer-toggle-text">{heatOn ? 'On' : 'Off'}</span>
        </button>
      </div>
      <div className={`panel scale${open ? ' open' : ''}`}>
        <button className="lrow" aria-expanded={open} aria-controls="legend-bands" onClick={() => setOpen(!open)}
          title={open ? 'Hide the bands' : 'Show the bands and what they mean'}>
          <span className="ltitle" data-testid="legend-title">
            {info.name}{unit && <small> ({unit})</small>}{layer === 'risk' && <small> · {fmtInt(loadLb)} lb</small>}
          </span>
          <span className="ramp" aria-hidden="true">{swatches.map((bg, i) => <i key={i} style={{ background: bg }} />)}</span>
          <span className="chev" aria-hidden="true">{open ? '▴' : '▾'}</span>
        </button>
        {open && (
          <div id="legend-bands" className="bands">
            {rain ? (
              <>
                <div className="spread">
                  <span />
                  <div className="units" role="group" aria-label="Rain units">
                    {(['in', 'mm'] as const).map((u) => (
                      <button key={u} aria-pressed={rainUnit === u} onClick={() => onRainUnit(u)}>{u}/hr</button>
                    ))}
                  </div>
                </div>
                <div className="chips">
                  {RAIN_CHIPS.map((c) => {
                    const [r, g, b] = rampAt('rain', c.v), lum = 0.299 * r + 0.587 * g + 0.114 * b;
                    return (
                      <div key={c.lvl} title={c.lvl}>
                        <b style={{ background: css([r, g, b], 1), color: lum > 150 ? '#10161c' : '#fff' }}>{c.prefix}{mm ? mm1(c.lo) : c.lo.toFixed(2)}</b>
                        {c.lvl}
                      </div>
                    );
                  })}
                </div>
              </>
            ) : (
              <>
                <div className="steps">{swatches.map((bg, i) => <i key={i} style={{ background: bg }} />)}</div>
                <div className="steps labels">{info.labels.map((t) => <span key={t}>{t}</span>)}</div>
              </>
            )}
            <p className="legend-about">
              Each colour band is one risk-rule band, so the colours on the map are the rules.
              {mm && ' Rain is shown in mm/hr; the rules run on in/hr.'} The full rules are under Details → All the numbers.
            </p>
          </div>
        )}
      </div>
    </>
  );
}
