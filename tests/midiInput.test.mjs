import assert from 'node:assert/strict';
import test from 'node:test';
import { isAuxiliaryMidiPort, MidiInputController, normalizeMidiDeviceKey } from '../src/audio/midiInput.mjs';

test('isAuxiliaryMidiPort and normalizeMidiDeviceKey classify DAW helper ports cleanly', () => {
  assert.equal(isAuxiliaryMidiPort('Roland JUNO Series MIDI 1'), false);
  assert.equal(isAuxiliaryMidiPort('Oxygen Pro 61 USB MIDI'), false);
  assert.equal(isAuxiliaryMidiPort('JUNO-Di'), false);
  assert.equal(isAuxiliaryMidiPort('Oxygen Pro 61 MIDI DIN'), true);
  assert.equal(isAuxiliaryMidiPort('Oxygen Pro 61 Mackie/HUI'), true);
  assert.equal(isAuxiliaryMidiPort('Oxygen Pro 61 Editor'), true);
  assert.equal(isAuxiliaryMidiPort('Midi Through Port-0'), true);
  assert.equal(normalizeMidiDeviceKey({ id: '1', name: '  JUNO-Di  ' }), 'JUNO-Di');
});

test('MidiInputController handles dual-keyboard ref-counting, multi-channel single ports, Running Status, Active Sensing, and octave shifts', async () => {
  const prevNav = globalThis.navigator;
  const fakeOxy = { id: 'oxy-0', name: 'Oxygen Pro 61 USB MIDI', manufacturer: 'M-Audio', onmidimessage: null };
  const fakeJuno = { id: 'juno-0', name: 'JUNO-Di', manufacturer: 'Roland', onmidimessage: null };
  const fakeMackie = { id: 'oxy-2', name: 'Oxygen Pro 61 Mackie/HUI', manufacturer: 'M-Audio', onmidimessage: null };

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      requestMIDIAccess: async () => ({
        inputs: new Map([
          [fakeOxy.id, fakeOxy],
          [fakeJuno.id, fakeJuno],
          [fakeMackie.id, fakeMackie],
        ]),
        onstatechange: null,
      }),
    },
  });

  try {
    const ctrl = new MidiInputController();
    const events = [];
    ctrl.onNoteEvent((ev) => events.push(ev));
    await ctrl.connect();

    assert.equal(ctrl.devices.length, 3);
    assert.equal(ctrl.devices.find((d) => d.id === 'oxy-2').isAuxiliary, true);

    ctrl.setDeviceConfig('Oxygen Pro 61 USB MIDI', { handRole: 'lh', octaveShift: 0 });
    ctrl.setDeviceConfig('JUNO-Di', { handRole: 'rh', octaveShift: 1 });

    // Multi-message USB packet with Roland 0xFE Active Sensing + Running Status chord (C4 + E4 on Ch 1 -> transposed +1 oct to C5 + E5)
    fakeJuno.onmidimessage({
      data: new Uint8Array([0xfe, 0x90, 60, 100, 64, 96, 0xfe]),
    });
    assert.equal(ctrl.activeKeys.has(72), true);
    assert.equal(ctrl.activeKeys.has(76), true);
    assert.equal(ctrl.activeByHand.rh.has(72), true);
    assert.equal(events.filter((e) => e.type === 'noteOn').length, 2);

    // Dual-keyboard same-note hold: Oxygen (LH) holds C5 (72) too; releasing Juno must keep 72 active until Oxygen releases!
    fakeOxy.onmidimessage({ data: new Uint8Array([0x90, 72, 90]) });
    assert.equal(events.filter((e) => e.type === 'noteOn' && e.midi === 72).length, 2);
    assert.equal(ctrl.activeByHand.lh.has(72), true);
    assert.equal(ctrl.activeByHand.rh.has(72), true);

    fakeJuno.onmidimessage({ data: new Uint8Array([0x80, 60, 0, 0x90, 64, 0]) });
    assert.equal(ctrl.activeKeys.has(72), true);
    assert.equal(ctrl.activeByHand.rh.has(72), false);
    assert.equal(ctrl.activeByHand.lh.has(72), true);
    assert.equal(ctrl.activeKeys.has(76), false);

    // Daisy-chained multi-channel activity on single port keeps Ch 1 vs Ch 2 distinct
    fakeJuno.onmidimessage({ data: new Uint8Array([0x91, 48, 85]) }); // Ch 2 C3 -> +1 oct = C4 (60)
    const junoEntry = ctrl.getStatus().devices.find((d) => d.id === 'juno-0');
    assert.deepEqual(junoEntry.seenChannels, [1, 2]);
    assert.equal(junoEntry.rxNoteCount, 3);
    assert.equal(ctrl.getStatus().lastActivity.channel, 2);

    // All Notes Off (CC 123) on Ch 2 clears only Ch 2 note (60) without dropping Oxygen's C5 (72)
    fakeJuno.onmidimessage({ data: new Uint8Array([0xb1, 123, 0]) });
    assert.equal(ctrl.activeKeys.has(60), false);
    assert.equal(ctrl.activeKeys.has(72), true);

    // Releasing Oxygen clears 72 cleanly
    fakeOxy.onmidimessage({ data: new Uint8Array([0x80, 72, 0]) });
    assert.equal(ctrl.activeKeys.size, 0);
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: prevNav,
    });
  }
});

test('Dual-USB Roland JUNO Series MIDI 1 + Oxygen Pro 61 isolates auxiliary MIDI DIN / Mackie / Editor / Midi Through ports', async () => {
  const prevNav = globalThis.navigator;
  const through = { id: 'p0', name: 'Midi Through Port-0', onmidimessage: null };
  const juno = { id: 'p1', name: 'Roland JUNO Series MIDI 1', onmidimessage: null };
  const oxyUsb = { id: 'p2', name: 'Oxygen Pro 61 USB MIDI', onmidimessage: null };
  const oxyDin = { id: 'p3', name: 'Oxygen Pro 61 MIDI DIN', onmidimessage: null };
  const oxyMackie = { id: 'p4', name: 'Oxygen Pro 61 Mackie/HUI', onmidimessage: null };
  const oxyEditor = { id: 'p5', name: 'Oxygen Pro 61 Editor', onmidimessage: null };

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      requestMIDIAccess: async () => ({
        inputs: new Map([through, juno, oxyUsb, oxyDin, oxyMackie, oxyEditor].map((d) => [d.id, d])),
        onstatechange: null,
      }),
    },
  });

  try {
    const ctrl = new MidiInputController();
    await ctrl.connect();
    const primary = ctrl.devices.filter((d) => !d.isAuxiliary);
    assert.deepEqual(
      primary.map((d) => d.name),
      ['Roland JUNO Series MIDI 1', 'Oxygen Pro 61 USB MIDI'],
    );
    assert.equal(ctrl.devices.find((d) => d.id === 'p0').handRole, 'ignore');
    assert.equal(ctrl.devices.find((d) => d.id === 'p3').handRole, 'ignore');
    assert.equal(ctrl.devices.find((d) => d.id === 'p4').handRole, 'ignore');
    assert.equal(ctrl.devices.find((d) => d.id === 'p5').handRole, 'ignore');

    // Unconfigured loopback / DAW transport / MIDI DIN messages do not leak when primary keyboards exist
    through.onmidimessage({ data: new Uint8Array([0x90, 60, 100]) });
    oxyMackie.onmidimessage({ data: new Uint8Array([0x90, 94, 127]) });
    oxyDin.onmidimessage({ data: new Uint8Array([0x90, 62, 100]) });
    assert.equal(ctrl.activeKeys.size, 0);

    // Primary keyboards work cleanly with auto tracking + explicit hand roles
    oxyUsb.onmidimessage({ data: new Uint8Array([0x90, 48, 90]) });
    assert.equal(ctrl.activeByHand.auto.has(48), true);
    oxyUsb.onmidimessage({ data: new Uint8Array([0x80, 48, 0]) });

    // Explicitly overriding Oxygen Pro 61 MIDI DIN to 'auto' re-enables note reception on that port
    ctrl.setDeviceConfig('Oxygen Pro 61 MIDI DIN', { handRole: 'auto' });
    assert.equal(ctrl.devices.find((d) => d.id === 'p3').handRole, 'auto');
    oxyDin.onmidimessage({ data: new Uint8Array([0x90, 62, 100]) });
    assert.equal(ctrl.activeKeys.has(62), true);
    assert.equal(ctrl.activeByHand.auto.has(62), true);
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: prevNav,
    });
  }
});
