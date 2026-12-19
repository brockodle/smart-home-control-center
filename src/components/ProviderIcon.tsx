import {
  preferCuratedProviderGlyph,
  resolveProviderGlyph,
  type ProviderGlyph,
} from '../lib/providerIcons';
import { proxyMediaUrl } from '../lib/mediaUrl';
import ResponsiveImg from './ResponsiveImg';

type Props = {
  id: number;
  name: string;
  logoUrl?: string | null;
  size?: number;
};

function GlyphIcon({ glyph, name, size }: { glyph: ProviderGlyph; name: string; size: number }) {
  if (glyph.kind === 'paths') {
    return (
      <span className="provider-icon" style={{ width: size, height: size }} title={name}>
        <svg viewBox="0 0 24 24" width={Math.round(size * 0.62)} height={Math.round(size * 0.62)} aria-hidden>
          {glyph.paths.map((d) => (
            <path key={d.slice(0, 24)} d={d} fill={glyph.color} />
          ))}
        </svg>
      </span>
    );
  }

  const fontSize = Math.round(size * (glyph.textScale ?? 0.5));
  return (
    <span
      className="provider-icon provider-icon--mark"
      style={{ width: size, height: size, background: glyph.color }}
      title={name}
    >
      <span style={{ fontSize }}>{glyph.text}</span>
    </span>
  );
}

/**
 * Prefer TMDB/JustWatch provider logos, except for brands with curated marks
 * (e.g. Max — TMDB often serves Amazon Channel / bundle plates).
 */
export default function ProviderIcon({ id, name, logoUrl, size = 28 }: Props) {
  const glyph = resolveProviderGlyph(id, name);
  if (glyph && preferCuratedProviderGlyph(id, name)) {
    return <GlyphIcon glyph={glyph} name={name} size={size} />;
  }

  const src = logoUrl ? proxyMediaUrl(logoUrl) || logoUrl : null;
  if (src) {
    return (
      <span className="provider-icon provider-icon--raster" style={{ width: size, height: size }} title={name}>
        <ResponsiveImg
          src={src}
          preset="providerIcon"
          sizes={`${size}px`}
          widths={[80, 160]}
          alt=""
          width={size}
          height={size}
        />
      </span>
    );
  }

  if (glyph) {
    return <GlyphIcon glyph={glyph} name={name} size={size} />;
  }

  return (
    <span className="provider-icon provider-icon--fallback" style={{ width: size, height: size }} title={name}>
      <span>{name.slice(0, 1)}</span>
    </span>
  );
}
