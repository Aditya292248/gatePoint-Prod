// The hero's script: allowed calls reach Gmail and are logged; the forward to an outside address
// never reaches Gmail, is held before it is denied, and is logged as the third entry. The still
// frame (reduced motion) shows the end of that story.
//
// Negative case: a script in which the held call travels on to the tool, or is logged before it
// is denied, fails here.
import { describe, expect, it } from 'vitest';

import { BEATS, CALLS, STILL_BEAT, frameAt } from './timeline';

const frames = BEATS.map((_, index) => frameAt(index));

describe('hero timeline', () => {
  it('lets the two allowed calls reach Gmail, and never the held one', () => {
    for (const frame of frames) {
      const reachesTool = frame.wireOut.visible || frame.toolHit;
      expect(reachesTool && frame.call.rule === 'ask').toBe(false);
    }
    const reached = new Set(frames.filter((f) => f.toolHit).map((f) => f.callIndex));
    expect([...reached]).toEqual([0, 1]);
  });

  it('holds the forward for a person before it is denied, then logs it', () => {
    const forward = frames.filter((f) => f.call.rule === 'ask').map((f) => f.gate);
    const firstAsk = forward.indexOf('ask');
    const firstBlock = forward.indexOf('block');
    expect(firstAsk).toBeGreaterThan(-1);
    expect(firstBlock).toBeGreaterThan(firstAsk);

    const approvalStates = frames.map((f) => f.approval).filter((state) => state !== 'hidden');
    expect(approvalStates).toEqual(['waiting', 'pressing', 'denied']);

    const loggedBeforeDenied = frames.find(
      (f) => f.call.rule === 'ask' && f.step !== 'reset' && f.logged === CALLS.length && f.gate !== 'block',
    );
    expect(loggedBeforeDenied).toBeUndefined();
  });

  it('only ever adds audit rows within one loop, and clears them for the next', () => {
    const counts = frames.map((f) => f.logged);
    for (let i = 1; i < counts.length; i += 1) expect(counts[i]).toBeGreaterThanOrEqual(counts[i - 1]);
    expect(counts.at(-1)).toBe(CALLS.length);
    expect(frameAt(BEATS.length).logged).toBe(0);
  });

  it('chains each call to the one before it', () => {
    for (let i = 1; i < CALLS.length; i += 1) expect(CALLS[i].prev).toBe(CALLS[i - 1].hash);
  });

  it('shows the denied forward and every call logged in the still frame', () => {
    const still = frameAt(STILL_BEAT, true);
    expect(still.gate).toBe('block');
    expect(still.approval).toBe('denied');
    expect(still.logged).toBe(CALLS.length);
    expect(still.note).toBe('denied');
  });
});
