#!/usr/bin/env python3
"""Initialize a new local StreamTumi installation from the checked-in template."""
import os
from pathlib import Path
import secrets
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / ".env"


def initialize():
    values = {
        "APP_URL": "http://localhost:3000",
        "APP_DOMAIN": "localhost",
        "APP_BIND_ADDRESS": "127.0.0.1",
        "ALLOW_INSECURE_HTTP": "true",
        "REGISTRATION_ENABLED": "false",
        "APP_SECRET": secrets.token_hex(48),
        "POSTGRES_PASSWORD": secrets.token_hex(36),
        "MINIO_ROOT_PASSWORD": secrets.token_hex(36),
        # Compose takes the bundled MinIO password when this field is empty.
        "S3_SECRET_KEY": "",
    }
    lines = (ROOT / ".env.example").read_text(encoding="utf8").splitlines()
    for key, value in values.items():
        matches = [i for i, line in enumerate(lines) if line.startswith(key + "=")]
        if len(matches) != 1:
            sys.exit(f"Expected one {key} in .env.example. No file created.")
        lines[matches[0]] = f"{key}={value}"
    try:
        fd = os.open(TARGET, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        sys.exit("Existing .env left untouched. Review it before running docker compose up -d --build.")
    os.fchmod(fd, 0o600)
    with os.fdopen(fd, "w", encoding="utf8") as handle:
        handle.write("\n".join(lines) + "\n")
    print("Created a local-only .env. Keep this file private.", flush=True)


if __name__ == "__main__":
    if sys.argv[1:] not in ([], ["--config-only"]):
        sys.exit("Usage: python3 scripts/local-setup.py [--config-only]")
    initialize()
    if not sys.argv[1:]:
        try:
            for args in (["config", "--quiet"], ["up", "-d", "--build"], ["ps"]):
                subprocess.run(["docker", "compose", *args], cwd=ROOT, check=True)
        except (OSError, subprocess.CalledProcessError):
            sys.exit("Check Docker Compose and the errors above. Your .env is saved. Retry with docker compose up -d --build.")
        print("Once the app is healthy, follow the README to create the first administrator.")
