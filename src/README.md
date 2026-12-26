# kf.exe 源码与重编译说明

`bin/kf.exe` 是自写的命令行封装（`kf_cli.cpp` + `bpm_tracker.h`），把两个算法库打包成一个程序：

- **调式**：libKeyFinder 2.2.2（https://github.com/ibsh/libKeyFinder ，GPLv3）
- **BPM**：BTrack 1.0.7（https://github.com/adamstark/BTrack ，GPLv3）——节拍跟踪后取稳定节拍间隔均值
- **FFT**：libKeyFinder 侧用 FFTW 3.3.10（GPLv2+，对应 `bin/fftw3.dll`）；
  BTrack 侧用 KISS FFT（BSD，见 `licenses/`）。`samplerate_shim.h` 是用来替代 libsamplerate 的小内联 sinc 插值（编译时改名/放到 shim 目录命名 `samplerate.h` 即可）。

## 编译（Windows，MinGW-w64，无需 MSVC / Windows SDK）

```
目录结构准备：
  work/
    kf_cli.cpp bpm_tracker.h build-kf.sh      # 本目录的文件（build-kf.sh 见下）
    samplerate.h                              # 复制自 samplerate_shim.h
    (libKeyFinder 的 *.cpp / *.h)
    fftw/fftw3.h fftw/fftw3.dll               # FFTW 3.3.10 dll64
    btrack/                                   # BTrack 的 src/*.cpp *.h 直接放这层
    btrack/shim/samplerate.h                  # 复制自 samplerate_shim.h
    btrack/kiss/                              # BTrack libs/kiss_fft130 的 kiss_fft.c/.h 和 _kiss_fft_guts.h

执行 build-kf.sh，产出 build/kf.exe 与 build/fftw3.dll。
```

libKeyFinder 与 kf.exe 的源码同属 GPLv3 覆盖范围（BTrack 同为 GPLv3）。
