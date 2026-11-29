# TS-404 Web

From the workspace root, run `node web/serve.mjs` and open `http://127.0.0.1:4040` in a browser that supports AudioWorklet. The app uses local files and has no package dependencies. Pass a port after the command to use another port.

Press **Play** or **Space** to hear the initial pattern. Choose one of the 16 supplied patterns from **Pattern library**, or use **Open pattern** to load an original `V1.0A` `.pat` file. Edit notes, gates, slides, and the selected track's synth parameters while playing. A slide targets the next step's pitch.

**Song mode** uses the loaded or edited song order. **Export WAV** renders one pass of the selected pattern or song, followed by an effects tail. **Save project** writes editable `.ts404.json` files that can be reopened in this web app.

The browser engine reproduces the original timing, fixed-point oscillators and filters, envelope, distortion, and stereo delay for imported patterns. One full 44.1 kHz stereo cycle of each of the 16 bundled patterns matched the original executable's renderer sample for sample. The original exporter can omit part of the last stereo buffer. The web export writes the full cycle and an effects tail.

Run `node web/compare-audio.mjs '303 Sequence.raw' '303 Sequence.pat' --lag-ms 0` to compare an original Windows RAW export with the web renderer. The report measures the samples in the shared portion of the two recordings.
