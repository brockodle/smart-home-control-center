import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  dedupeSessionsByDeviceFamily,
  friendlySyncDeviceLabel,
  jellyfinSyncDeviceFamily,
} from './jellyfinSyncDevices.js';

describe('jellyfinSyncDevices', () => {
  it('collapses Streaming Stick 4K with Rock U', () => {
    assert.equal(jellyfinSyncDeviceFamily('Streaming Stick 4K'), 'rock-u');
    assert.equal(jellyfinSyncDeviceFamily('Rock U'), 'rock-u');
    assert.equal(
      friendlySyncDeviceLabel('rock-u', 'Streaming Stick 4K', [{ id: 'rock-u', name: 'Rock U' }]),
      'Rock U'
    );
  });

  it('dedupes sessions on the same family by furthest playhead', () => {
    const out = dedupeSessionsByDeviceFamily([
      {
        Id: 'a',
        DeviceName: 'Streaming Stick 4K',
        PlayState: { PositionTicks: 10 },
      },
      {
        Id: 'b',
        DeviceName: 'Rock U',
        PlayState: { PositionTicks: 50 },
      },
      {
        Id: 'c',
        DeviceName: 'Power Crystal',
        PlayState: { PositionTicks: 20 },
      },
    ]);
    assert.equal(out.length, 2);
    assert.equal(out.find((s) => s.Id === 'b')?.Id, 'b');
    assert.equal(out.find((s) => s.Id === 'c')?.Id, 'c');
  });
});
