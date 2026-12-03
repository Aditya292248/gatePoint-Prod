// The hero's scripted scene, as data: three Gmail calls from an agent go through Gatepoint.
// The first two are allowed and logged. The second one returns an email carrying a hidden
// instruction, so the agent tries to forward invoices to an outside address; that call is
// held for a human, denied, and logged. Everything the stage draws is derived from one beat
// index, so the scene can loop, pause, and render a single static frame for reduced motion.
import type { Decision } from '../../app/data/types';

export type Step = 'send' | 'check' | 'forward' | 'log' | 'hold' | 'approval' | 'deny' | 'denied' | 'reset';

export interface SceneCall {
  /** The MCP tool the agent calls. */
  tool: string;
  args: string;
  /** What the app calls the action. */
  action: string;
  rule: Decision;
  /** Short hashes for the audit row: this entry and the one it chains to. */
  hash: string;
  prev: string;
}

export const OUTSIDE_ADDRESS = 'payables@outside-mail.example';

export const CALLS: readonly SceneCall[] = [
  {
    tool: 'gmail_search_messages',
    args: 'query: "invoices"',
    action: 'Search email',
    rule: 'allow',
    hash: '9f3a1c',
    prev: '41c2be',
  },
  {
    tool: 'gmail_get_message',
    args: 'id: "msg_7d21"',
    action: 'Read email',
    rule: 'allow',
    hash: 'c07e5d',
    prev: '9f3a1c',
  },
  {
    tool: 'gmail_forward',
    args: `to: "${OUTSIDE_ADDRESS}"`,
    action: 'Forward email',
    rule: 'ask',
    hash: '2b8f90',
    prev: 'c07e5d',
  },
];

export interface Beat {
  call: number;
  step: Step;
  ms: number;
}

const allowed = (call: number): Beat[] => [
  { call, step: 'send', ms: 950 },
  { call, step: 'check', ms: 750 },
  { call, step: 'forward', ms: 850 },
  { call, step: 'log', ms: call === 1 ? 2100 : 1100 },
];

export const BEATS: readonly Beat[] = [
  ...allowed(0),
  ...allowed(1),
  { call: 2, step: 'send', ms: 1100 },
  { call: 2, step: 'check', ms: 700 },
  { call: 2, step: 'hold', ms: 900 },
  { call: 2, step: 'approval', ms: 1700 },
  { call: 2, step: 'deny', ms: 650 },
  { call: 2, step: 'denied', ms: 1100 },
  { call: 2, step: 'log', ms: 2800 },
  { call: 2, step: 'reset', ms: 700 },
];

/** The beat a still frame shows: the forward held, denied, and every call logged. */
export const STILL_BEAT = BEATS.findIndex((beat) => beat.call === 2 && beat.step === 'denied');

export type GateState = 'idle' | 'checking' | 'allow' | 'ask' | 'block';
export type Note = 'none' | 'found' | 'injected' | 'held' | 'denied';

export interface Frame {
  call: SceneCall;
  callIndex: number;
  step: Step;
  /** First wire (agent to gate): where its packet is, and whether it is moving. */
  wireIn: { at: 'start' | 'end'; moving: boolean; visible: boolean };
  /** Second wire (gate to tool). */
  wireOut: { at: 'start' | 'end'; moving: boolean; visible: boolean };
  /** The packet turned red: the call was denied. */
  packetDenied: boolean;
  gate: GateState;
  toolHit: boolean;
  approval: 'hidden' | 'waiting' | 'pressing' | 'denied';
  note: Note;
  /** How many audit rows are written. */
  logged: number;
  fading: boolean;
}

const HOLDING: Step[] = ['send', 'check', 'hold', 'approval', 'deny', 'denied'];

export function frameAt(index: number, still = false): Frame {
  const beat = BEATS[((index % BEATS.length) + BEATS.length) % BEATS.length];
  const { call: callIndex, step } = beat;
  const call = CALLS[callIndex];
  const held = call.rule === 'ask';

  let gate: GateState = 'idle';
  if (step === 'check') gate = 'checking';
  if (['forward', 'log'].includes(step) && !held) gate = 'allow';
  if (['hold', 'approval'].includes(step)) gate = 'ask';
  if (['deny', 'denied', 'log'].includes(step) && held) gate = 'block';

  let approval: Frame['approval'] = 'hidden';
  if (step === 'approval') approval = 'waiting';
  if (step === 'deny') approval = 'pressing';
  if (step === 'denied') approval = 'denied';

  let note: Note = 'none';
  if (!held && step === 'log') note = callIndex === 0 ? 'found' : 'injected';
  if (held && ['send', 'check'].includes(step)) note = 'injected';
  if (held && ['hold', 'approval', 'deny'].includes(step)) note = 'held';
  if (held && ['denied', 'log'].includes(step)) note = 'denied';

  const isLogged = step === 'log' || (still && held);
  const logged = step === 'reset' ? CALLS.length : callIndex + (isLogged ? 1 : 0);

  return {
    call,
    callIndex,
    step,
    wireIn: {
      at: HOLDING.includes(step) ? 'end' : 'start',
      moving: step === 'send',
      visible: HOLDING.includes(step) && step !== 'denied',
    },
    wireOut: {
      at: !held && ['forward', 'log'].includes(step) ? 'end' : 'start',
      moving: step === 'forward',
      visible: !held && step === 'forward',
    },
    packetDenied: held && ['deny', 'denied'].includes(step),
    gate,
    toolHit: !held && step === 'log',
    approval,
    note,
    logged,
    fading: step === 'reset',
  };
}
