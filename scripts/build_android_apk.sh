#!/usr/bin/env bash
set -euo pipefail

# OpenAgentOS — Android Companion APK Build & ADB Sideload Script

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/android_client"
MODE="${1:-debug}"

cd "$ANDROID_DIR"

echo "============================================================"
echo "  OpenAgentOS Android Companion Builder ($MODE)"
echo "============================================================"

if [ -z "${ANDROID_HOME:-}" ] && [ -z "${ANDROID_SDK_ROOT:-}" ]; then
  if [ -d "$HOME/Android/Sdk" ]; then
    export ANDROID_HOME="$HOME/Android/Sdk"
    export ANDROID_SDK_ROOT="$HOME/Android/Sdk"
  else
    echo "[Error] ANDROID_HOME / ANDROID_SDK_ROOT is not set and ~/Android/Sdk was not found."
    echo "Install Android Studio or Android SDK Command-line Tools (API 34) + JDK 17, then re-run."
    exit 1
  fi
fi

if [ ! -f "$ANDROID_DIR/local.properties" ]; then
  echo "sdk.dir=${ANDROID_HOME:-$ANDROID_SDK_ROOT}" > "$ANDROID_DIR/local.properties"
fi

GRADLE_CMD=""
if [ -x "$ANDROID_DIR/gradlew" ]; then
  GRADLE_CMD="./gradlew"
elif command -v gradle >/dev/null 2>&1; then
  GRADLE_CMD="gradle"
else
  echo "[Error] Neither ./gradlew nor system 'gradle' is installed."
  echo "Install Gradle 8.x (or open android_client/ once in Android Studio to generate gradlew)."
  exit 1
fi

if [ "$MODE" = "release" ]; then
  $GRADLE_CMD assembleRelease
  APK_PATH="$ANDROID_DIR/app/build/outputs/apk/release/app-release-unsigned.apk"
else
  $GRADLE_CMD assembleDebug
  APK_PATH="$ANDROID_DIR/app/build/outputs/apk/debug/app-debug.apk"
fi

echo "[Build] APK generated: $APK_PATH"

if command -v adb >/dev/null 2>&1 && adb get-state >/dev/null 2>&1; then
  echo "[ADB] Device detected — installing APK..."
  adb install -r "$APK_PATH"
  echo "[ADB] Installed! Open OpenAgentOS on your Android device to grant Accessibility, Notification, and Unrestricted Battery permissions."
else
  echo "[ADB] No device connected. Sideload manually with: adb install -r \"$APK_PATH\""
fi
