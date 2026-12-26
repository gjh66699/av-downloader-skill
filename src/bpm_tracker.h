/*
 * bpm_tracker.h -- BPM wrapper around BTrack (Adam Stark et al., GPLv3).
 *
 * Feeds mono audio frames into BTrack's real-time beat tracker, collects its
 * predicted beat positions, and estimates the song's tempo from the mean of
 * consistent inter-beat intervals (robust to phase jitter, exact on studio tracks).
 * Half/double tempos are also reported as alternatives since octave choice is
 * inherently ambiguous on some tracks.
 */

#ifndef KF_BPM_TRACKER_H
#define KF_BPM_TRACKER_H

#include <deque>
#include <vector>
#include <cmath>
#include <algorithm>
#include "BTrack.h"

struct BpmResult {
  double bpm;          // main tempo (rounded to integer when very close, else 1 decimal; 0 = unknown)
  double bpmExact;     // refined mean inter-beat tempo (1 decimal)
  double regularity;   // 0..1 fraction of beats keeping a steady tempo
  double halfBpm;      // half tempo (0 if outside 30..240)
  double doubleBpm;    // double tempo (0 if outside 30..240)
};

class BpmTracker {
public:
  BpmTracker() : bt_(512, 1024) {}

  void push(const double* samples, size_t n, unsigned int rate) {
    if (rate_ == 0) rate_ = rate;
    for (size_t i = 0; i < n; i++) buf_.push_back(samples[i]);
    while (buf_.size() >= 1024) {
      double frame[1024];
      for (int i = 0; i < 1024; i++) frame[i] = buf_[i];
      for (int i = 0; i < 512; i++) buf_.pop_front();
      bt_.processAudioFrame(frame);
      frCount_++;
      if (bt_.beatDueInCurrentFrame()) beatFrames_.push_back((double)frCount_);
      lastEst_ = bt_.getCurrentTempoEstimate();
    }
  }

  BpmResult finish() const {
    BpmResult r; r.bpm = 0; r.bpmExact = 0; r.regularity = 0; r.halfBpm = 0; r.doubleBpm = 0;
    const size_t nb = beatFrames_.size();
    if (nb < 8 || rate_ == 0) return r;

    size_t s = nb / 8, e = nb * 19 / 20;   // 跳过开头八分之五? 略去开头 1/8 与末尾 5% 的找拍阶段
    if (e <= s + 4) { s = 0; e = nb; }
    std::vector<double> ibis;
    for (size_t i = s + 1; i < e; i++) {
      double d = (beatFrames_[i] - beatFrames_[i - 1]) * 512.0 / rate_;
      if (d > 0.2 && d < 2.0) ibis.push_back(d);   // 30..300 BPM
    }
    if (ibis.size() < 5) return r;

    std::vector<double> sorted = ibis;
    std::sort(sorted.begin(), sorted.end());
    double med = (sorted.size() % 2) ? sorted[sorted.size() / 2]
                                     : 0.5 * (sorted[sorted.size() / 2 - 1] + sorted[sorted.size() / 2]);
    double sum = 0, sumAll = 0;
    int n = 0, nAll = 0;
    for (double d : ibis) {
      if (std::fabs(d - med) < med * 0.06) { sum += d; n++; }
      if (std::fabs(d - med) < med * 0.12) { sumAll += d; nAll++; }
    }
    double avgSec = n > 0 ? sum / n : med;
    double exact = 60.0 / avgSec;
    r.bpmExact = std::round(exact * 10.0) / 10.0;
    double ri = std::round(exact);
    r.bpm = (std::fabs(exact - ri) <= 0.25) ? ri : r.bpmExact;
    r.regularity = std::round((ibis.empty() ? 0.0 : (double)nAll / ibis.size()) * 100.0) / 100.0;
    r.halfBpm = (r.bpm / 2.0 >= 30.0) ? std::round(r.bpm * 5.0) / 10.0 : 0;
    r.doubleBpm = (r.bpm * 2.0 <= 240.0) ? std::round(r.bpm * 20.0) / 10.0 : 0;
    (void)sumAll;
    return r;
  }

private:
  BTrack bt_;
  unsigned int rate_ = 0;
  std::deque<double> buf_;
  std::vector<double> beatFrames_;
  size_t frCount_ = 0;
  double lastEst_ = 120;
};

#endif
