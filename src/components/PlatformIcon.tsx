import {
  platformIconUrl,
  type MainPlatformChip,
  type PlatformIconDef,
  resolvePlatformIcon,
} from '../lib/platformIcons';

type Props = {
  name?: string;
  /** When set (deduped main row), skip per-name resolve. */
  def?: PlatformIconDef | MainPlatformChip;
  size?: number;
  title?: string;
};

/**
 * Official console / store brand marks for Gamebase platforms
 * (same chip treatment as Up Next provider icons).
 */
export default function PlatformIcon({ name = '', def: defProp, size = 30, title }: Props) {
  const def = defProp || resolvePlatformIcon(name);
  const tip =
    title ||
    (defProp && 'names' in defProp && defProp.names.length ? defProp.names.join(' · ') : name);

  if (def) {
    return (
      <span className="provider-icon provider-icon--raster" style={{ width: size, height: size }} title={tip}>
        <img src={platformIconUrl(def.slug)} alt="" loading="lazy" decoding="async" />
      </span>
    );
  }

  const initial = name.trim().slice(0, 1) || '?';
  return (
    <span className="provider-icon provider-icon--fallback" style={{ width: size, height: size }} title={tip || name}>
      <span>{initial}</span>
    </span>
  );
}
