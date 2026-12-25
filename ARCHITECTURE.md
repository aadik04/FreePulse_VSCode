# Architecture

## Runtime

- React + TypeScript + Vite provides the interface.
- MediaPipe Face Landmarker runs in the browser and identifies stable facial landmarks.
- The browser extracts mean RGB/luminance values from forehead and cheek regions.
- FastAPI provides the backend/API boundary; raw video is not sent to it.
- NumPy and SciPy are reserved for verified POS/CHROM, filtering, FFT, quality, and assessment processing.

## Processing boundary

Camera capture and face-region sampling are browser-side. Future rPPG processing can run locally in a Web Worker or in FastAPI as a comparison implementation. API requests should contain timestamped aggregated RGB values and timing metadata, not raw frames.
