import { describe, expect, it } from 'vitest';
import { jellyfinAudioStreamUrl, jellyfinItemImageUrl } from './jellyfinCast.js';

describe('jellyfinCast', () => {
  it('builds a universal audio URL with ApiKey query (cast-reachable)', () => {
    const url = jellyfinAudioStreamUrl('abc-123', { playSessionId: 'sess-1' });
    expect(url).toContain('/Audio/abc-123/universal?');
    expect(url).toContain('PlaySessionId=sess-1');
    expect(url).toContain('ApiKey=');
    expect(url).toContain('TranscodingContainer=mp3');
  });

  it('builds a primary image URL with ApiKey', () => {
    const url = jellyfinItemImageUrl('abc-123', 200);
    expect(url).toContain('/Items/abc-123/Images/Primary?');
    expect(url).toContain('maxHeight=200');
    expect(url).toContain('ApiKey=');
  });
});
