# Changelog

All notable changes to StreamTumi will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project intends to use
[Semantic Versioning](https://semver.org/spec/v2.0.0.html) for public releases.

## [Unreleased]

## [0.2.0] - 2026-12-29

### Fixed

- Restore clean Docker installs with a digest-pinned MinIO compatibility image. Preserve the named volume and document access for UID 1001.
- Exercise image pulls, startup, administrator login and persistent S3 range reads in GitHub Actions.
- Align S3 credentials with local setup and update the S3 client, mobile SDK and dependencies.

## [0.1.0] - 2026-09-24

### Added

- Public licensing, trademark, third-party notice, contribution, security,
  conduct, support, and operational documentation.
- GitHub issue and pull request templates for public collaboration.

### Target scope

- Standalone StreamTumi application under the MIT License.
- Local password authentication.
- PostgreSQL, Valkey, MinIO, Caddy, and FFmpeg service stack.
- CPU media processing by default, with optional GPU acceleration.
- Optional vendored WeatherStar 4000+ weather profile with public
  NOAA-related network egress.
- Optional YouTube import through yt-dlp, disabled by default.
- Expo/React Native mobile source and generic Roku source for local builds.

### Validation

- Clean CPU-first deployment and optional service profiles verified.
- Real upload, FFmpeg transcode, synchronized playback, and lifecycle browser
  flows verified.
- Published on 2026-09-24.
