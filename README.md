# PulseProof

PulseProof is a browser-based physiological liveness analysis prototype that measures subtle facial color changes using remote photoplethysmography (rPPG).

## Run locally

### Frontend

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173`. Camera access requires localhost or HTTPS.

The live view samples RGB values from tracked forehead and cheek regions for a fixed 20-second scan. It applies POS rPPG processing with bandpass filtering, then reports a final pulse estimate only when at least two facial regions agree. Weak or interrupted signals are labeled inconclusive rather than presented as reliable measurements. Blink observations and independent regional waveforms are included in the completed report.

### Backend

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
PYTHONPATH=backend .venv/bin/uvicorn app.main:app --reload --port 8000
```

## Publish with GitHub Pages

`localhost` links only work on the computer running the app. To publish the frontend, push this repository to GitHub, open **Settings > Pages**, and set **Source** to **GitHub Actions**.

The included `.github/workflows/deploy-pages.yml` workflow builds `frontend/` and deploys the `dist` directory whenever changes are pushed to `main`. After the first successful run, GitHub provides a public HTTPS link in **Settings > Pages**:

```text
https://<github-username>.github.io/<repository-name>/
```

The deployment URL is required for sharing; keep the local-only backend and `localhost:8000` out of a public frontend deployment.

## Privacy boundary

The implementation performs camera capture, face tracking, and regional pixel measurement in the browser. Raw webcam video is not uploaded. The backend is currently the API boundary and health contract; future signal-processing requests should transmit timestamped aggregated RGB values, never raw frames, unless a separate upload workflow is explicitly added.

## Scientific limitations

PulseProof does not guarantee deepfake detection or physical presence. A physiological signal is evidence, not proof of authenticity. Synthetic video, replay attacks, and ordinary environmental conditions can produce ambiguous or misleading measurements.

See [SIGNAL_PROCESSING.md](./SIGNAL_PROCESSING.md) for the current estimation method and its limits.
