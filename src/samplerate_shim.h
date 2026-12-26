// Minimal shim for BTrack's single src_simple() call (no libsamplerate DLL needed).
// Windowed-sinc interpolation for SRC_SINC_BEST_QUALITY-equivalent quality.
#pragma once
#include <cmath>
#include <algorithm>

#define SRC_SINC_BEST_QUALITY 0

typedef struct {
    const float* data_in;
    float* data_out;
    long input_frames;
    long output_frames;
    double src_ratio;
} SRC_DATA;

inline int src_simple(SRC_DATA* d, int /*converter_type*/, int /*channels*/) {
    const double ratio = d->src_ratio; // output/input
    const double cut = std::min(1.0, ratio) * 0.92;
    const int K = 24; // half kernel width
    for (long i = 0; i < d->output_frames; i++) {
        double pos = (double)i / ratio;
        long c = (long)std::floor(pos);
        double acc = 0.0, wsum = 0.0;
        for (long k = c - K + 1; k <= c + K; k++) {
            if (k < 0 || k >= d->input_frames) continue;
            double x = (pos - k) * cut;
            double sinc = (std::fabs(x) < 1e-12) ? 1.0 : std::sin(M_PI * x) / (M_PI * x);
            double u = (double)(pos - k) / K;
            double win = (std::fabs(u) < 1.0) ? (0.42 + 0.5 * std::cos(M_PI * u) + 0.08 * std::cos(2 * M_PI * u)) : 0.0;
            double w = sinc * win;
            acc += d->data_in[k] * w;
            wsum += w;
        }
        d->data_out[i] = wsum != 0 ? (float)(acc / wsum) : 0.0f;
    }
    return 0;
}
