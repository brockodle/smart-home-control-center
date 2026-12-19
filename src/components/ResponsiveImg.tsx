import type { ImgHTMLAttributes } from 'react';
import {
  buildResponsiveImageProps,
  hubIconResponsive,
  RESPONSIVE_PRESETS,
} from '../lib/responsiveImage';

type PresetName = keyof typeof RESPONSIVE_PRESETS;

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'srcSet' | 'sizes'> & {
  src?: string | null;
  /** Static hub icon basename (`smart-home`, `photos`, …) — ignores `src`. */
  hubIcon?: string;
  /** Named layout preset, or pass `widths` + `sizes` explicitly. */
  preset?: PresetName;
  widths?: readonly number[];
  sizes?: string;
  /** Preferred `src` candidate (defaults to the middle width). */
  srcWidth?: number;
};

/**
 * <img> with srcset/sizes for API-optimized and hub-icon assets.
 * Falls back to a plain src when the URL cannot vary width.
 */
export default function ResponsiveImg({
  src,
  hubIcon,
  preset,
  widths,
  sizes,
  srcWidth,
  loading = 'lazy',
  decoding = 'async',
  alt = '',
  ...rest
}: Props) {
  const fromPreset = preset ? RESPONSIVE_PRESETS[preset] : null;
  const resolvedSizes = sizes ?? fromPreset?.sizes;
  const resolvedWidths = widths ?? fromPreset?.widths;

  const built = hubIcon
    ? hubIconResponsive(hubIcon)
    : src && resolvedSizes
      ? buildResponsiveImageProps(src, {
          widths: resolvedWidths,
          sizes: resolvedSizes,
          srcWidth,
        })
      : src
        ? { src }
        : null;

  if (!built?.src) return null;

  return (
    <img
      {...rest}
      alt={alt}
      loading={loading}
      decoding={decoding}
      src={built.src}
      srcSet={built.srcSet}
      sizes={built.sizes}
      width={rest.width ?? built.width}
      height={rest.height ?? built.height}
    />
  );
}
