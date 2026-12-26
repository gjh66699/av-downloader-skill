/*
 * kf_cli.cpp -- tiny CLI wrapper around libKeyFinder + BTrack (both GPLv3).
 *
 * Reads raw signed 16-bit little-endian PCM from stdin and prints the estimated
 * musical key (libKeyFinder) and tempo / BPM (BTrack).
 *
 *   ffmpeg -i song.mp3 -ac 1 -ar 44100 -f s16le - | kf.exe --json
 *
 * Options:
 *   --rate <hz>          input sample rate (default 44100)
 *   --max-seconds <n>    only analyse the first n seconds (default 0 = all)
 *   --json               print one line of JSON instead of text
 */

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cstdint>
#include <string>
#include <vector>
#include <algorithm>

#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

#include "keyfinder.h"
#include "toneprofiles.h"
#include "workspace.h"
#include "chromagram.h"
#include "bpm_tracker.h"

static const char* KEY_NAMES[24] = {
  "A major",  "A minor",  "Bb major", "Bb minor",
  "B major",  "B minor",  "C major",  "C minor",
  "Db major", "Db minor", "D major",  "D minor",
  "Eb major", "Eb minor", "E major",  "E minor",
  "F major",  "F minor",  "Gb major", "Gb minor",
  "G major",  "G minor",  "Ab major", "Ab minor"
};

static const char* KEY_SHORT[24] = {
  "A",   "Am",  "Bb",  "Bbm",
  "B",   "Bm",  "C",   "Cm",
  "Db",  "Dbm", "D",   "Dm",
  "Eb",  "Ebm", "E",   "Em",
  "F",   "Fm",  "Gb",  "Gbm",
  "G",   "Gm",  "Ab",  "Abm"
};

struct Cand {
  int index;
  double score;
};

static bool candDesc(const Cand& a, const Cand& b) { return a.score > b.score; }

int main(int argc, char** argv) {
#ifdef _WIN32
  // stdin 必须按二进制读，否则 0x1A 会被当成 EOF、CRLF 会被改写
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
#endif
  unsigned int rate = 44100;
  double maxSeconds = 0.0;
  bool json = false;

  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "--rate") && i + 1 < argc) {
      rate = (unsigned int)atoi(argv[++i]);
    } else if (!strcmp(argv[i], "--max-seconds") && i + 1 < argc) {
      maxSeconds = atof(argv[++i]);
    } else if (!strcmp(argv[i], "--json")) {
      json = true;
    } else if (!strcmp(argv[i], "-h") || !strcmp(argv[i], "--help")) {
      fprintf(stderr,
        "usage: kf [--rate HZ] [--max-seconds N] [--json] < raw_s16le_mono\n"
        "pipe PCM in with ffmpeg, e.g.\n"
        "  ffmpeg -i in.mp3 -ac 1 -ar 44100 -f s16le - | kf --json\n");
      return 0;
    } else {
      fprintf(stderr, "unknown argument: %s\n", argv[i]);
      return 2;
    }
  }

  if (rate < 8000 || rate > 192000) {
    fprintf(stderr, "unsupported sample rate: %u\n", rate);
    return 2;
  }

  try {
    KeyFinder::KeyFinder kf;
    KeyFinder::Workspace ws;
    KeyFinder::ToneProfile majorProfile(KeyFinder::toneProfileMajor());
    KeyFinder::ToneProfile minorProfile(KeyFinder::toneProfileMinor());
    BpmTracker bpm;

    const size_t CHUNK = 16384;
    std::vector<int16_t> buf(CHUNK);
    std::vector<double> raw;
    long long limit = (maxSeconds > 0) ? (long long)(maxSeconds * rate) : -1;
    long long total = 0;

    for (;;) {
      size_t want = CHUNK;
      if (limit > 0 && total + (long long)CHUNK > limit) {
        want = (size_t)std::max(0LL, limit - total);
        if (want == 0) break;
      }
      size_t got = fread(&buf[0], sizeof(int16_t), want, stdin);
      if (got == 0) break;

      KeyFinder::AudioData chunk;
      chunk.setChannels(1);
      chunk.setFrameRate(rate);
      chunk.addToSampleCount((unsigned int)got);
      raw.resize(got);
      for (size_t i = 0; i < got; i++) {
        double v = (double)buf[i] / 32768.0;
        chunk.setSample((unsigned int)i, v);
        raw[i] = v;
      }
      kf.progressiveChromagram(chunk, ws);
      bpm.push(raw.data(), got, rate);
      total += (long long)got;
    }

    if (total == 0) {
      fprintf(stderr, "no audio on stdin\n");
      return 1;
    }

    kf.finalChromagram(ws);
    std::vector<double> chroma = ws.chromagram->collapseToOneHop();

    std::vector<Cand> cands;
    for (int i = 0; i < 12; i++) {
      Cand mj; mj.index = i * 2;     mj.score = majorProfile.cosineSimilarity(chroma, i);
      Cand mn; mn.index = i * 2 + 1; mn.score = minorProfile.cosineSimilarity(chroma, i);
      cands.push_back(mj);
      cands.push_back(mn);
    }
    std::sort(cands.begin(), cands.end(), candDesc);

    const Cand& best = cands[0];
    bool isSilence = best.score <= 0.0;
    BpmResult br = bpm.finish();

    if (json) {
      printf("{\"ok\":true,\"key\":\"%s\",\"key_short\":\"%s\",\"score\":%.4f,"
             "\"seconds\":%.1f,\"rate\":%u,\"bpm\":%.1f,\"bpm_exact\":%.1f,\"bpm_confidence\":%.2f,"
             "\"bpm_alternatives\":[",
             isSilence ? "silence" : KEY_NAMES[best.index],
             isSilence ? "-" : KEY_SHORT[best.index],
             best.score, (double)total / rate, rate, br.bpm, br.bpmExact, br.regularity);
      bool firstAlt = true;
      if (br.halfBpm > 0) { printf("{\"bpm\":%.0f,\"label\":\"half\"}", br.halfBpm); firstAlt = false; }
      if (br.doubleBpm > 0) { printf("%s{\"bpm\":%.0f,\"label\":\"double\"}", firstAlt ? "" : ",", br.doubleBpm); }
      printf("],\"candidates\":[");
      for (size_t i = 0; i < cands.size() && i < 5; i++) {
        printf("%s{\"key\":\"%s\",\"key_short\":\"%s\",\"score\":%.4f}",
               i ? "," : "", KEY_NAMES[cands[i].index], KEY_SHORT[cands[i].index],
               cands[i].score);
      }
      printf("]}\n");
    } else {
      if (br.bpm > 0) printf("BPM: %.0f (confidence %.2f; half/double: %.0f / %.0f)\n",
                             br.bpm, br.regularity, br.halfBpm, br.doubleBpm);
      else printf("BPM: unknown (track too short or no clear beat)\n");
      if (isSilence) {
        printf("silence\n");
      } else {
        printf("%s (%s)  score=%.3f\n", KEY_NAMES[best.index], KEY_SHORT[best.index], best.score);
        printf("runners-up:");
        for (size_t i = 1; i < cands.size() && i < 4; i++) {
          printf(" %s=%.3f", KEY_NAMES[cands[i].index], cands[i].score);
        }
        printf("\n");
      }
    }
    return 0;
  } catch (const KeyFinder::Exception& e) {
    fprintf(stderr, "libkeyfinder error: %s\n", e.what());
    return 1;
  } catch (const std::exception& e) {
    fprintf(stderr, "error: %s\n", e.what());
    return 1;
  }
}
