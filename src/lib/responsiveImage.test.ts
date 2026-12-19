import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildSrcSet,
  canVaryImageWidth,
  withImageWidth,
} from './responsiveImage.ts';

describe('responsiveImage', () => {
  it('detects sizable API paths', () => {
    assert.equal(canVaryImageWidth('/api/ha/entity-picture/media_player.tv?w=480'), true);
    assert.equal(canVaryImageWidth('/api/image-proxy?url=https%3A%2F%2Fx'), true);
    assert.equal(canVaryImageWidth('/api/audiobookshelf/items/abc/cover?width=160'), true);
    assert.equal(canVaryImageWidth('/api/jellyfin/items/abc/image?maxHeight=160'), true);
    assert.equal(canVaryImageWidth('/api/immich/assets/abc/thumbnail'), true);
    assert.equal(canVaryImageWidth('/hub-icons/smart-home.webp'), false);
  });

  it('rewrites w / width / maxHeight', () => {
    assert.equal(
      withImageWidth('/api/ha/entity-picture/x?w=480&v=1', 160),
      '/api/ha/entity-picture/x?w=160&v=1'
    );
    assert.equal(
      withImageWidth('/api/audiobookshelf/items/a/cover?width=200', 120),
      '/api/audiobookshelf/items/a/cover?width=120'
    );
    assert.equal(
      withImageWidth('/api/jellyfin/items/a/image?maxHeight=300&quality=80', 160),
      '/api/jellyfin/items/a/image?quality=80&maxWidth=160'
    );
    assert.equal(
      withImageWidth('/api/jellyfin/items/a/image?maxWidth=300&quality=80', 240),
      '/api/jellyfin/items/a/image?maxWidth=240&quality=80'
    );
  });

  it('builds srcset', () => {
    const set = buildSrcSet('/api/ha/entity-picture/x?w=480', [80, 160, 240]);
    assert.equal(
      set,
      '/api/ha/entity-picture/x?w=80 80w, /api/ha/entity-picture/x?w=160 160w, /api/ha/entity-picture/x?w=240 240w'
    );
  });
});
