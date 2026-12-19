import { trustedMeta, type NowPlayingMeta } from '../lib/nowPlaying';
import ResponsiveImg from './ResponsiveImg';

type Props = {
  title: string;
  meta: NowPlayingMeta | null;
  className?: string;
  logoClassName?: string;
  as?: 'h1' | 'strong' | 'div';
  /** Force text title (e.g. music / hub album queue — never show a TV logo). */
  preferText?: boolean;
};

/** Show TMDB title logo when matched; otherwise the cast title text.
 * Music / audiobook never use logos — covers live in the art column. */
export default function NowPlayingTitle({
  title,
  meta,
  className = '',
  logoClassName = '',
  as = 'div',
  preferText = false,
}: Props) {
  const enrich = trustedMeta(meta);
  const skipLogo =
    preferText || enrich?.type === 'music' || enrich?.type === 'audiobook';
  const logoUrl = !skipLogo ? enrich?.logoUrl || null : null;
  const Tag = as;

  if (logoUrl) {
    return (
      <Tag className={`now-playing-title now-playing-title--logo${className ? ` ${className}` : ''}`}>
        <ResponsiveImg
          className={`now-playing-title__logo${logoClassName ? ` ${logoClassName}` : ''}`}
          src={logoUrl}
          preset="logo"
          alt={title}
          loading="eager"
        />
      </Tag>
    );
  }

  return (
    <Tag className={`now-playing-title now-playing-title--text${className ? ` ${className}` : ''}`}>
      {title}
    </Tag>
  );
}
