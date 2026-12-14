# TS-404 Web

Run these commands from the app directory with Node.js 20.19+ or 22.12+ and pnpm 10.

```sh
pnpm install
pnpm dev
```

Open [the local development server](http://127.0.0.1:4040) in a browser that supports AudioWorklet. Use `pnpm dev --port 4041` if port 4040 is busy. Run `pnpm build` to generate `dist/`, then `pnpm preview` to try the production build at [the local preview server](http://127.0.0.1:4173).

**Open folder** gives quick access to the `.pat` and `.ts404-pattern` files in a local folder and its subfolders. The browser remembers a snapshot of the last folder’s patterns across reloads. Open the folder again to pick up changes on disk. The project, selected pattern, and selected track autosave in this browser and reopen when you return to the app.

Press **Play sequence** or **Space** to loop the pattern sequence in order, or **Play selected pattern** to audition a single tile. Select a tile to edit it. **Open** and the folder dropdown load pattern files into the selected tile. **Open** also accepts complete `.ts404` projects and older `.ts404.json` projects. A loaded pattern keeps its voices, original tempo, and waveforms.

Use the step header’s split control or right-click a step to divide it into four inline columns. Each quarter has its own gate, note, and slide. Splitting copies the original event into the first quarter and starts the others with their gates off. Merging keeps the first quarter. Click a note to choose its pitch on the chromatic circle. **+** and **−** move it up or down an octave and leave the circle open. Drag the envelope handles or use the arrow keys to edit them.

Drag tiles to reorder them across rows. Drag **+** between tiles to insert a blank pattern, or click it to append one. Drop pattern files directly into the sequence to insert them. Right-click a tile or press **Shift+F10** to rename, save, duplicate, move, or remove it. A duplicate keeps the pattern name and has its own editable notes, synth settings, and tempo. Lock the tempo in the transport to apply one BPM to the whole sequence.

**Save web pattern** downloads one `.ts404-pattern` file with its notes, synth settings, and effects. **Save legacy .pat** uses the pattern name for the filename and writes the Windows format. The app flags settings that the Windows format cannot store, such as split steps and track insert effects.

Use **+** in **Track effects** to add chorus, reverb, EQ, compressor, bitcrusher, or tremolo to the selected track. Signal flows through the effects in order. You can bypass, move, and remove each one. **Export WAV** renders one pass of the sequence, followed by the last pattern’s effects tail. **Save** downloads a versioned `.ts404` project containing the entire pattern bank and sequence, including tempo, synth patches, step subdivisions, and track effects.

The **Drum Sampler** tab shares the pattern sequence, tempo, and transport with TS404. Add a sample track, load a mono or stereo one-shot, and click the steps for the selected pattern. Use **Step settings** to split a step and set each hit’s velocity. The kit, trim, tuning, and effects apply across the project. Each pattern has its own drum steps.

The browser stores sample audio alongside the autosaved project. **Save** embeds the samples in the `.ts404` project. **Save web pattern** includes the drum tracks and samples used by that pattern. Windows `.pat` files carry the synth part. **Export WAV** mixes both instruments and includes drum tails.

The browser engine reproduces the original timing, fixed-point oscillators and filters, envelope, distortion, and stereo delay for imported patterns. One full 44.1 kHz stereo cycle of each of the 16 supplied patterns matched the original executable's renderer sample for sample. The original exporter can omit part of the last stereo buffer. The web export writes the full cycle and an effects tail.

Run `node compare-audio.mjs '303 Sequence.raw' '../303 Sequence.pat' --lag-ms 0` from the app directory to compare an original Windows RAW export with the web renderer. The report measures the samples in the shared portion of the two recordings.
