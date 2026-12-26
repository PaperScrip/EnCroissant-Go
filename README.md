# EnCroissant-Go

**EnCroissant-Go** 是上游 [En Croissant](https://github.com/franciscoBSalgueiro/en-croissant) `v0.16.2` 的 Android `arm64-v8a` 移植版，遵循 GPL-3.0 许可证。

EnCroissant-Go is an Android `arm64-v8a` port of upstream En Croissant `v0.16.2`, distributed under the GPL-3.0 license.

## 内置引擎 / Bundled engines

Release APK 内置以下引擎（源码仓库不包含引擎二进制和权重文件）：

- Stockfish 19（NNUE）
- Lc0（OpenCL GPU，CPU 回退；权重 `128x10.T17.6-swa-20000.pb.gz`）
- Patricia 5.1
- RubiChess
- Rodent IV（39 种个性 / personalities）

The Release APK bundles Stockfish 19 (NNUE), Lc0 (OpenCL GPU with CPU fallback, weights `128x10.T17.6-swa-20000.pb.gz`), Patricia 5.1, RubiChess, and Rodent IV (39 personalities).

## Android 增强 / Android enhancements

- 横屏与触控优化（landscape layout and touch interaction）
- 本地 DuckDB 数据库与习题

## 源码与发布包 / Source and Release APK

引擎二进制、引擎权重，以及可选的视觉模型 `chessq-lite-v4.safetensors`，不包含在本 Git 源码中，而是随 [Release](https://github.com/PaperScrip/EnCroissant-Go/releases) 的 APK 一起发布。

Engine binaries, engine weights, and the optional vision model `chessq-lite-v4.safetensors` are excluded from this git source and are shipped in the Release APK.

Android 工程位于 `src-tauri/gen/android/`，其中包含横屏、沉浸式系统栏和内置权重解包等移植改动。

---

以下为上游 En Croissant 的说明。 / The upstream En Croissant README follows.

<br />
<div align="center">
  <a href="https://github.com/franciscoBSalgueiro/en-croissant">
    <img width="115" height="115" src="https://github.com/franciscoBSalgueiro/en-croissant/blob/master/src-tauri/icons/icon.png" alt="Logo">
  </a>

<h3 align="center">En Croissant</h3>

  <p align="center">
    The Ultimate Chess Toolkit
    <br />
    <a href="https://www.encroissant.org"><strong>encroissant.org</strong></a>
    <br />
    <br />
    <a href="https://discord.gg/tdYzfDbSSW">Discord Server</a>
    ·
    <a href="https://www.encroissant.org/download">Download</a>
    .
    <a href="https://www.encroissant.org/docs">Explore the docs</a>
  </p>
</div>

En-Croissant is an open-source, cross-platform chess GUI that aims to be powerful, customizable and easy to use.

## Features

- Store and analyze your games from [lichess.org](https://lichess.org) and [chess.com](https://chess.com)
- Multi-engine analysis. Supports all UCI engines
- Prepare a repertoire and train it with spaced repetition
- Simple engine and database installation and management
- Absolute or partial position search in the database

![Stockfish, Leela Chess Zero, and Komodo analyzing the same position in En Croissant](https://raw.githubusercontent.com/franciscoBSalgueiro/encroisssant-site/master/public/showcase.webp)

## Building from source

Refer to the [Tauri documentation](https://tauri.app/start/prerequisites/) for the requirements on your platform.

En-Croissant uses pnpm as the package manager for dependencies. Refer to the [pnpm install instructions](https://pnpm.io/installation) for how to install it on your platform.

```bash
git clone https://github.com/franciscoBSalgueiro/en-croissant
cd en-croissant
pnpm install
pnpm build
```

The built app can be found at `src-tauri/target/release`

## Donate

If you wish to support the development of this GUI, you can do so [here](https://encroissant.org/support). All donations are greatly appreciated!

## Contributing

For contributing to this project please refer to the [Contributing guide](./CONTRIBUTING.md).

## License

This software is licensed under GPL-3.0 License.
Some bundled chess piece sets are distributed under separate licenses.
