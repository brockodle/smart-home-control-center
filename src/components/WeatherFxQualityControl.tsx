import Button from './Button';
import { useWeatherFxQuality, type WeatherFxQuality } from '../lib/weatherFxPrefs';

const MODES: { id: WeatherFxQuality; label: string; hint: string }[] = [
  {
    id: 'light',
    label: 'Light',
    hint: 'CSS + soft particles — smoother on the Pi kiosk',
  },
  {
    id: 'full',
    label: 'Full',
    hint: 'Richer WebGL scene — opt-in for desktop / capable displays',
  },
];

export default function WeatherFxQualityControl() {
  const { quality, setQuality, reducedMotion } = useWeatherFxQuality();

  return (
    <div className="status-card">
      <div className="status-card__name">Weather effects</div>
      <div className="status-card__meta">
        {reducedMotion
          ? 'Reduced motion is on — effects stay minimal'
          : MODES.find((m) => m.id === quality)?.hint || ''}
      </div>
      <div className="row status-card__actions" role="group" aria-label="Weather effect quality">
        {MODES.map((m) => (
          <Button
            key={m.id}
            size="small"
            variant={quality === m.id ? 'gold' : 'default'}
            disabled={reducedMotion}
            onClick={() => setQuality(m.id)}
          >
            {m.label}
          </Button>
        ))}
      </div>
    </div>
  );
}
