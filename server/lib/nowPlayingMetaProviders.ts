import { correctionStatus } from './nowPlayingCorrections.js';
import { youtubeHqThumbUrl, type YoutubeVideoDto } from './youtubeClient.js';
import { type MusicBrainzReleaseGroupDto } from './musicBrainzClient.js';
import { parseAudibleAsin, getAudnexusBook, type AudnexusBookDto } from './audnexusClient.js';
import {
  loadAudibleLibraryBooks,
  matchAudibleLibraryBook,
} from './audibleLibraryMatch.js';
import {
  parseAudiobookChapter,
  audiobookChapterLabel,
  type OpenLibraryBookDto,
} from './openLibraryClient.js';
import {
  absItemCoverApiPath,
  findAbsItemByAsin,
  itemAuthor,
  itemDescription,
  itemTitle,
  matchAbsLibraryItem,
  type AbsLibraryItem,
} from './audiobookshelfClient.js';
import type { NowPlayingMeta } from './nowPlayingMetaTypes.js';

export function metaFromYoutubeVideo(
  video: YoutubeVideoDto,
  opts: {
    matchScore: number;
    source: 'youtube' | 'override';
    corrKey: string;
    username?: string | null;
    stickyPoster?: string | null;
  }
): NowPlayingMeta {
  const poster = video.thumbnailUrl || opts.stickyPoster || youtubeHqThumbUrl(video.id);
  return {
    matched: true,
    confident: true,
    matchScore: opts.matchScore,
    source: opts.source === 'override' ? 'override' : 'youtube',
    type: 'youtube',
    youtubeVideoId: video.id,
    title: video.title,
    artist: video.channelTitle || null,
    overview: video.description || null,
    posterUrl: poster,
    backdropUrl: poster,
    correction: correctionStatus(opts.corrKey, opts.username),
  };
}

export function metaFromYoutubeOverride(
  override: { youtubeVideoId: string; title?: string; posterUrl?: string },
  opts: { corrKey: string; username?: string | null }
): NowPlayingMeta {
  const poster = override.posterUrl || youtubeHqThumbUrl(override.youtubeVideoId);
  return {
    matched: true,
    confident: true,
    matchScore: 100,
    source: 'override',
    type: 'youtube',
    youtubeVideoId: override.youtubeVideoId,
    title: override.title || 'YouTube',
    artist: null,
    overview: null,
    posterUrl: poster,
    backdropUrl: poster,
    correction: correctionStatus(opts.corrKey, opts.username),
  };
}

export function metaFromMusicRelease(
  album: MusicBrainzReleaseGroupDto,
  opts: {
    matchScore: number;
    source: 'musicbrainz' | 'override';
    corrKey: string;
    username?: string | null;
    stickyPoster?: string | null;
  }
): NowPlayingMeta {
  const poster = opts.stickyPoster || album.posterUrl;
  return {
    matched: true,
    confident: true,
    matchScore: opts.matchScore,
    source: opts.source === 'override' ? 'override' : 'musicbrainz',
    type: 'music',
    musicBrainzId: album.id,
    title: album.title,
    artist: album.artist,
    year: album.year,
    overview: album.overview,
    posterUrl: poster,
    backdropUrl: poster,
    correction: correctionStatus(opts.corrKey, opts.username),
  };
}

export function withAudiobookChapter(
  meta: NowPlayingMeta,
  chapter: number | null,
  chapterLabel?: string | null
): NowPlayingMeta {
  if (!chapter) return meta;
  return {
    ...meta,
    episodeNumber: chapter,
    episodeName: (chapterLabel || '').trim() || `Chapter ${chapter}`,
  };
}

export function chapterOpts(title?: string | null): { chapter: number | null; label: string | null } {
  const chapter = parseAudiobookChapter(title);
  return { chapter, label: chapter != null ? audiobookChapterLabel(title) : null };
}

export async function enrichAudiobookCoverArt(
  meta: NowPlayingMeta,
  opts: {
    title?: string | null;
    artist?: string | null;
    asin?: string | null;
    fallbackPosterUrl?: string | null;
  }
): Promise<NowPlayingMeta> {
  // Shelf-bound titles: always prefer ABS cover (stable same-origin) over Amazon CDN.
  if (meta.absItemId) {
    const cover = absItemCoverApiPath(meta.absItemId, 480);
    if (cover) {
      return { ...meta, posterUrl: cover, backdropUrl: cover };
    }
  }

  // OL covers often win first — still try to bind Audible ASIN by title.
  const titleForAsin = (opts.title || meta.title || '').trim();
  if (!meta.audibleAsin && titleForAsin) {
    const library = await loadAudibleLibraryBooks();
    const libHit = matchAudibleLibraryBook(library, {
      title: titleForAsin,
      artist: opts.artist || meta.artist,
    });
    if (libHit) {
      meta = {
        ...meta,
        audibleAsin: libHit.book.asin,
        posterUrl: libHit.book.coverUrl || meta.posterUrl,
        backdropUrl: libHit.book.coverUrl || meta.backdropUrl || meta.posterUrl,
      };
    }
  }

  if (meta.posterUrl) return meta;
  if (opts.fallbackPosterUrl) {
    return {
      ...meta,
      posterUrl: opts.fallbackPosterUrl,
      backdropUrl: meta.backdropUrl || opts.fallbackPosterUrl,
    };
  }

  const asin = parseAudibleAsin(opts.asin || meta.audibleAsin || '') || '';
  if (asin) {
    const library = await loadAudibleLibraryBooks();
    const libBook = library.find((b) => b.asin === asin);
    if (libBook?.coverUrl) {
      return {
        ...meta,
        audibleAsin: meta.audibleAsin || asin,
        posterUrl: libBook.coverUrl,
        backdropUrl: libBook.coverUrl,
      };
    }
    const book = await getAudnexusBook(asin);
    if (book?.coverUrl) {
      return {
        ...meta,
        audibleAsin: meta.audibleAsin || asin,
        title: meta.title || book.title,
        artist: meta.artist || book.author,
        posterUrl: book.coverUrl,
        backdropUrl: book.coverUrl,
      };
    }
    const absByAsin = await findAbsItemByAsin(asin);
    if (absByAsin) {
      const cover = absItemCoverApiPath(absByAsin.id, 480);
      if (cover) {
        return { ...meta, posterUrl: cover, backdropUrl: cover };
      }
    }
  }

  const title = (opts.title || meta.title || '').trim();
  if (title) {
    const library = await loadAudibleLibraryBooks();
    const libHit = matchAudibleLibraryBook(library, {
      title,
      artist: opts.artist || meta.artist,
    });
    if (libHit?.book.coverUrl) {
      return {
        ...meta,
        audibleAsin: meta.audibleAsin || libHit.book.asin,
        posterUrl: libHit.book.coverUrl,
        backdropUrl: libHit.book.coverUrl,
      };
    }
    const absHit = await matchAbsLibraryItem({
      title,
      artist: opts.artist || meta.artist,
      album: title,
    });
    if (absHit) {
      const cover = absItemCoverApiPath(absHit.item.id, 480);
      if (cover) {
        return {
          ...meta,
          audibleAsin:
            meta.audibleAsin ||
            parseAudibleAsin(absHit.item.media?.metadata?.asin || '') ||
            undefined,
          posterUrl: cover,
          backdropUrl: cover,
        };
      }
    }
  }
  return meta;
}

export function metaFromOpenLibraryBook(
  book: OpenLibraryBookDto,
  opts: {
    matchScore: number;
    source: 'audiobook' | 'override';
    corrKey: string;
    username?: string | null;
    chapter?: number | null;
    chapterLabel?: string | null;
  }
): NowPlayingMeta {
  return withAudiobookChapter(
    {
      matched: true,
      confident: true,
      matchScore: opts.matchScore,
      source: opts.source === 'override' ? 'override' : 'audiobook',
      type: 'audiobook',
      openLibraryKey: book.key,
      title: book.title,
      artist: book.author,
      overview: book.overview,
      year: book.year,
      posterUrl: book.coverUrl,
      backdropUrl: book.coverUrl,
      correction: correctionStatus(opts.corrKey, opts.username),
    },
    opts.chapter ?? null,
    opts.chapterLabel
  );
}

export function metaFromAudnexusBook(
  book: AudnexusBookDto,
  opts: {
    matchScore: number;
    source: 'audiobook' | 'override';
    corrKey: string;
    username?: string | null;
    chapter?: number | null;
    chapterLabel?: string | null;
  }
): NowPlayingMeta {
  const genres = book.seriesName
    ? [book.seriesName + (book.seriesPosition ? ` #${book.seriesPosition}` : '')]
    : [];
  return withAudiobookChapter(
    {
      matched: true,
      confident: true,
      matchScore: opts.matchScore,
      source: opts.source === 'override' ? 'override' : 'audiobook',
      type: 'audiobook',
      audibleAsin: book.asin,
      title: book.title,
      artist: book.author,
      overview: book.overview,
      year: book.year,
      genres,
      posterUrl: book.coverUrl,
      backdropUrl: book.coverUrl,
      correction: correctionStatus(opts.corrKey, opts.username),
    },
    opts.chapter ?? null,
    opts.chapterLabel
  );
}

export function metaFromAbsLibraryItem(
  item: AbsLibraryItem,
  opts: {
    matchScore: number;
    source: 'audiobook' | 'override';
    corrKey: string;
    username?: string | null;
    chapter?: number | null;
    chapterLabel?: string | null;
    stickyPoster?: string | null;
  }
): NowPlayingMeta {
  const cover = absItemCoverApiPath(item.id, 480) || opts.stickyPoster || null;
  const asin = parseAudibleAsin(item.media?.metadata?.asin || '') || undefined;
  return withAudiobookChapter(
    {
      matched: true,
      confident: true,
      matchScore: opts.matchScore,
      source: opts.source === 'override' ? 'override' : 'audiobook',
      type: 'audiobook',
      absItemId: item.id,
      audibleAsin: asin,
      title: itemTitle(item),
      artist: itemAuthor(item) || null,
      overview: itemDescription(item),
      year: item.media?.metadata?.publishedYear || null,
      posterUrl: cover,
      backdropUrl: cover,
      correction: correctionStatus(opts.corrKey, opts.username),
    },
    opts.chapter ?? null,
    opts.chapterLabel
  );
}
