#!/usr/bin/env bash
set -euo pipefail

# 从已确认并推送到 origin 的发布提交构建并上传 iOS TestFlight
# 用法：
#   ./mobile/scripts/release-ios-testflight.sh [RELEASE_SHA]
# 默认使用当前仓库 HEAD 的完整 SHA。

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
MOBILE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$MOBILE_DIR/.." && pwd)"

TEAM_ID="NV68YN2K8C"
ASC_KEY_ID="${ASC_KEY_ID:-Q3UJ756NM6}"
ASC_ISSUER_ID="${ASC_ISSUER_ID:-26ea1f9f-830a-4cb7-8a57-22ecdada0773}"
ASC_KEY_PATH="${ASC_KEY_PATH:-$HOME/.private_keys/AuthKey_${ASC_KEY_ID}.p8}"
ASC_AUTH_ARGS=()
if [[ "${USE_ASC_API_KEY_FOR_XCODE:-0}" == "1" && -f "$ASC_KEY_PATH" ]]; then
  ASC_AUTH_ARGS=(
    -authenticationKeyPath "$ASC_KEY_PATH"
    -authenticationKeyID "$ASC_KEY_ID"
    -authenticationKeyIssuerID "$ASC_ISSUER_ID"
  )
fi
RELEASE_SHA="${1:-$(git -C "$REPO_ROOT" rev-parse HEAD)}"
SHORT_SHA="${RELEASE_SHA:0:7}"
WORKTREE_DIR="/tmp/review-testflight-${SHORT_SHA}"
EXPORT_OPTIONS="$MOBILE_DIR/scripts/ios-export-options.plist"

rm -rf "$WORKTREE_DIR"
git -C "$REPO_ROOT" worktree add --detach "$WORKTREE_DIR" "$RELEASE_SHA"
trap 'git -C "$REPO_ROOT" worktree remove --force "$WORKTREE_DIR" 2>/dev/null || true' EXIT

VERSION="$(node -e "console.log(require('$WORKTREE_DIR/mobile/app.json').expo.version)")"
BUILD_NUMBER="$(node -e "console.log(require('$WORKTREE_DIR/mobile/app.json').expo.ios.buildNumber)")"

echo "==> Release SHA: $RELEASE_SHA"
echo "==> Version: $VERSION ($BUILD_NUMBER)"
echo "==> Team ID: $TEAM_ID"

cd "$WORKTREE_DIR/mobile"
npm ci
npm run typecheck
npm test

REVIEW_BUILD_REVISION="$RELEASE_SHA" npx expo prebuild --platform ios --clean --no-install
cd "$WORKTREE_DIR/mobile/ios"
pod install

# 确认 AppIcon 无 Alpha 通道（避免 ITMS-90717）
if sips -g hasAlpha app/Images.xcassets/AppIcon.appiconset/*.png | grep -q "hasAlpha: yes"; then
  echo "ERROR: AppIcon contains alpha channel! Strip alpha from mobile/assets/icon.png first." >&2
  exit 1
fi

REVIEW_BUILD_REVISION="$RELEASE_SHA" \
xcodebuild archive \
  -workspace app.xcworkspace \
  -scheme app \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath "$WORKTREE_DIR/Review.xcarchive" \
  -allowProvisioningUpdates \
  "${ASC_AUTH_ARGS[@]}" \
  CODE_SIGN_STYLE=Automatic \
  DEVELOPMENT_TEAM="$TEAM_ID" \
  CURRENT_PROJECT_VERSION="$BUILD_NUMBER" \
  MARKETING_VERSION="$VERSION"

# 确保使用系统 /usr/bin/rsync，避免 Homebrew rsync 3.x 与 -E 参数冲突
PATH="/usr/bin:/bin:/usr/sbin:/sbin:$PATH" \
xcodebuild -exportArchive \
  -archivePath "$WORKTREE_DIR/Review.xcarchive" \
  -exportOptionsPlist "$EXPORT_OPTIONS" \
  -exportPath "$WORKTREE_DIR/export" \
  -allowProvisioningUpdates \
  "${ASC_AUTH_ARGS[@]}"

echo "==> TestFlight upload succeeded: $VERSION ($BUILD_NUMBER) @ $RELEASE_SHA"

ASSIGN_SCRIPT="$SCRIPT_DIR/assign-testflight-build.mjs"
if [[ -f "$ASSIGN_SCRIPT" ]]; then
  echo "==> Assigning build $BUILD_NUMBER to TestFlight beta group(s)..."
  node "$ASSIGN_SCRIPT" "$BUILD_NUMBER"
fi
