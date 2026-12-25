# Signal processing

## Fixed capture and local processing

Each scan runs for a fixed 20 seconds and then stops automatically. During capture, MediaPipe face landmarks keep the forehead and cheek regions aligned; landmark positions are smoothed to reduce ROI jitter. RGB values are sampled from each region up to about ten times per second. Each channel mean is calculated after removing 10% of samples from each tail, limiting the effect of isolated pixel outliers.

Camera frames and landmarks remain in the browser. The app does not upload video or send the captured RGB samples to the backend. Face blendshape scores are used to count observed blink events during the capture.

## POS rPPG and filtering

Each region is processed independently with a sliding-window Plane-Orthogonal-to-Skin projection. For each 1.6-second window, channels are normalized by their window mean:

```text
S1 = G_normalized - B_normalized
S2 = G_normalized + B_normalized - 2 * R_normalized
alpha = standard_deviation(S1) / standard_deviation(S2)
pulse = S1 + alpha * S2
```

Adjacent windows overlap by 50% and are combined with a Hann weighting window. The projected signal is detrended, then passed through a forward/reverse second-order Butterworth bandpass filter from 0.7 to 3.5 Hz (42–210 BPM). Captured timestamps are used to estimate the sample interval and linearly resample onto a uniform time grid before spectral analysis. The strongest in-band spectral peak is refined with parabolic interpolation in log power.

## Final estimate and quality

The app does not show a changing BPM while capture is in progress. At the end of the fixed window, regional estimates are calculated from the full scan. A regional peak is considered usable only when it is at least 5 dB above the median spectral background. The spatially fused signal is preferred when its peak is usable and at least two regions have continuous measured traces; this lets spatial averaging improve signal-to-noise instead of requiring each individual ROI to pass the same peak threshold. If the fused signal is weak, a result can still be reported when at least two independently usable regions agree within 3 BPM. Otherwise, the report withholds a fused BPM and explains the inconclusive result.

At least 18 seconds of samples, an effective sampling rate of 8 Hz or higher, and no sample gap over 400 ms are required for an estimate. Interrupted tracking or insufficient coverage results in an inconclusive scan rather than a partial-window reading.

The report includes the independently filtered regional waveforms and their peak prominence. Waveforms are normalized to their own standard deviation for visibility and clipped at ±3 standard deviations. This changes display scale only; waveform amplitude is not a measure of pulse strength. Blink counts are observations from MediaPipe blendshape scores, not a medical measurement.

These are engineering quality heuristics, not calibrated probabilities or validated clinical measurements. A pulse-like signal does not prove physical presence, identity, or video authenticity, and a 20-second scan cannot guarantee a pulse-rate accuracy tolerance for every person, camera, or lighting condition.
