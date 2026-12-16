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

/** Layer switch and its legend. Every legend band equals a risk-rule band. */
export function LayerPanel({ layer, heatOn, rainUnit, loadLb, onLayer, onHeat, onRainUnit }: Props) {
  const info = LAYER_INFO[layer], rain = layer === 'rain', mm = rainUnit === 'mm';
  return (
    <>
      <div className="panel layers" role="group" aria-label="Weather layer">
        {LAYERS.map((l) => (
          <button key={l} aria-pressed={layer === l} onClick={() => onLayer(l)}>{LAYER_INFO[l].icon} {LAYER_INFO[l].name}</button>
        ))}
        <button aria-pressed={heatOn} aria-label={heatOn ? 'Hide weather layer' : 'Show weather layer'}
          title={heatOn ? 'Hide the weather layer' : 'Show the weather layer'} onClick={() => onHeat(!heatOn)}>
          <span aria-hidden="true">{heatOn ? '◉' : '○'}</span> <span className="layer-toggle-text">{heatOn ? 'On' : 'Off'}</span>
        </button>
      </div>
      <div className="panel scale">
        <div className="spread">
          <div className="micro">
            {rain ? `Rain · ${mm ? 'mm' : 'in'}/hr` : `${info.unit}${layer === 'risk' ? ` ${fmtInt(loadLb)} lb` : ''} · bands = risk rules`}
          </div>
          {rain && (
            <div className="units" role="group" aria-label="Rain units">
              {(['in', 'mm'] as const).map((u) => (
                <button key={u} aria-pressed={rainUnit === u} onClick={() => onRainUnit(u)}>{u}/hr</button>
              ))}
            </div>
          )}
        </div>
        {rain ? (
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
            <div className="note">Bands = risk rules{mm ? ' · rules run on in/hr' : ''}</div>
          </div>
        ) : (
          <>
            <div className="steps">
              {[0, 1, 2, 3, 4].map((b) => (
                <i key={b} style={{ background: layer === 'risk'
                  ? css(rampAt('risk', b + 0.5), 1)
                  : `linear-gradient(90deg,${css(rampAt(layer, info.ticks[b] + 1e-6), 1)},${css(rampAt(layer, info.ticks[b + 1] - 1e-6), 1)})` }} />
              ))}
            </div>
            <div className="steps labels">{info.labels.map((t) => <span key={t}>{t}</span>)}</div>
          </>
        )}
      </div>
    </>
  );
}
