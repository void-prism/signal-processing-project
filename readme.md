# PPG Heart Rate

A simple browser-based app that estimates heart rate (BPM) using your phone or laptop camera and flash (photoplethysmography). Just hit Start, cover the camera lens and flash gently with your fingertip, and wait a few seconds for the waveform and BPM reading to show up. You can also download the raw recording as a CSV when you're done.

## Files

- `index.html` — The main page layout with the Start/Stop buttons, BPM display, signal quality badge, waveform canvas, and CSV download button.
- `app.js` — Handles camera access, torch control, grabbing frames, updating the UI and canvas, and exporting the CSV.
- `ppg.js` — The signal processing code (resampling, Butterworth bandpass filter, FFT spectrum, peak detection, SNR, and signal quality checks).
- `bootstrap.min.css` — Local copy of Bootstrap for styling.
- `jquery.min.js` — Local copy of jQuery used in `app.js`.

## How to run

Browsers block camera access on plain `http://` pages (and `file://`), so you need to serve the folder over `localhost` or `https://`.

### Option 1: Localhost with Python

1. Open a terminal in this folder.
2. Run:
   ```bash
   python3 -m http.server 8000
   ```
   *(On Windows, you can use `python -m http.server 8000`)*
3. Open `http://localhost:8000` in your browser.

### Option 2: Testing on a phone with Cloudflare Quick Tunnel

Since a phone needs a real HTTPS URL to access the camera (and the torch usually works best on Android Chrome), you can expose your local Python server with Cloudflare:

1. Start the Python server above in one terminal.
2. In another terminal, run:
   ```bash
   cloudflared tunnel --url http://localhost:8000
   ```
3. Open the generated `https://*.trycloudflare.com` link on your phone.

## Usage tips

- Keep your finger still and don't press too hard, or the signal will saturate.
- If the flash doesn't turn on automatically, use a bright light source nearby.
- The first reading takes about 10 seconds to fill the buffer.