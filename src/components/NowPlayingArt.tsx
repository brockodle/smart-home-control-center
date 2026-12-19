import { useEffect, useRef, useState } from 'react';
import {
  buildResponsiveImageProps,
  RESPONSIVE_PRESETS,
  type ResponsiveImageProps,
} from '../lib/responsiveImage';

/** Keys that have painted at least once this session — skip hide-until-load on remount. */
const warmedMediaKeys = new Set<string>();

/** Clears previous artwork when `mediaKey` changes; reuses warmed art for the same key. */
export default function NowPlayingArt({
  mediaKey,
  src,
  className,
  placeholderClassName,
  preset = 'pageArt',
  sizes,
  widths,
}: {
  mediaKey: string;
  src: string | null;
  className: string;
  placeholderClassName: string;
  preset?: keyof typeof RESPONSIVE_PRESETS;
  sizes?: string;
  widths?: readonly number[];
}) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(() =>
    warmedMediaKeys.has(mediaKey) ? mediaKey : null
  );

  const fromPreset = RESPONSIVE_PRESETS[preset];
  const responsive: ResponsiveImageProps | null = src
    ? buildResponsiveImageProps(src, {
        widths: widths ?? fromPreset.widths,
        sizes: sizes ?? fromPreset.sizes,
      })
    : null;

  useEffect(() => {
    if (warmedMediaKeys.has(mediaKey)) {
      setLoadedKey(mediaKey);
      return;
    }
    setLoadedKey(null);
  }, [mediaKey, src]);

  useEffect(() => {
    const img = imgRef.current;
    if (!img || !responsive?.src) return;
    if (img.complete && img.naturalWidth > 0) {
      warmedMediaKeys.add(mediaKey);
      setLoadedKey(mediaKey);
    }
  }, [mediaKey, responsive?.src]);

  const showImage = Boolean(responsive?.src && loadedKey === mediaKey);

  const onLoad = () => {
    warmedMediaKeys.add(mediaKey);
    setLoadedKey(mediaKey);
  };

  return (
    <>
      {responsive?.src ? (
        <img
          ref={imgRef}
          key={mediaKey}
          className={className}
          src={responsive.src}
          srcSet={responsive.srcSet}
          sizes={responsive.sizes}
          alt=""
          decoding="async"
          onLoad={onLoad}
          onError={() => {
            warmedMediaKeys.delete(mediaKey);
            setLoadedKey(null);
          }}
          style={showImage ? undefined : { display: 'none' }}
        />
      ) : null}
      {!showImage ? <div className={`${className} ${placeholderClassName}`} aria-hidden /> : null}
    </>
  );
}
