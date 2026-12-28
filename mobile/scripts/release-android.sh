#!/usr/bin/env bash
set -euo pipefail

# 从已确认并推送到 origin 的发布提交构建签名 Android APK，自动上传并发布到线上自动更新服务器。
# 用法：
#   ./mobile/scripts/release-android.sh "<更新说明>" [RELEASE_SHA] [BRANCH]
# 示例：
#   ./mobile/scripts/release-android.sh "新增小纸条功能，优化输入框与语音交互。"

if [[ $# -lt 1 || -z "${1// }" ]]; then
  echo "Usage: $0 \"<RELEASE_NOTES>\" [RELEASE_SHA] [BRANCH]" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
MOBILE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$MOBILE_DIR/.." && pwd)"

RELEASE_NOTES="$1"
RELEASE_SHA="${2:-$(git -C "$REPO_ROOT" rev-parse HEAD)}"
BRANCH="${3:-$(git -C "$REPO_ROOT" branch --show-current)}"
SHORT_SHA="${RELEASE_SHA:0:7}"

DEPLOY_SERVER="${REVIEW_DEPLOY_SERVER:-root@118.31.44.140}"
IDENTITY="${REVIEW_DEPLOY_IDENTITY:-$HOME/.ssh/id_rsa}"
KEYSTORE_SRC="$MOBILE_DIR/.signing/review-android-existing.keystore"
EXPECTED_SIGNER="fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c"
WORKTREE_DIR="/tmp/review-android-${SHORT_SHA}"

if [[ ! -f "$KEYSTORE_SRC" ]]; then
  echo "ERROR: Missing Android signing keystore at $KEYSTORE_SRC" >&2
  exit 1
fi

if [[ -z "$BRANCH" ]]; then
  echo "ERROR: Cannot determine git branch. Pass BRANCH explicitly as arg 3." >&2
  exit 1
fi

REMOTE_SHA="$(git -C "$REPO_ROOT" ls-remote --exit-code origin "refs/heads/$BRANCH" | awk '{print $1}')"
if [[ "$REMOTE_SHA" != "$RELEASE_SHA" ]]; then
  echo "ERROR: origin/$BRANCH ($REMOTE_SHA) != RELEASE_SHA ($RELEASE_SHA)." >&2
  echo "Please commit and push to origin first per .agents/rules/release-workflow.md." >&2
  exit 1
fi

echo "==> Verified origin/$BRANCH == $RELEASE_SHA"

rm -rf "$WORKTREE_DIR"
git -C "$REPO_ROOT" worktree add --detach "$WORKTREE_DIR" "$RELEASE_SHA"
trap 'git -C "$REPO_ROOT" worktree remove --force "$WORKTREE_DIR" 2>/dev/null || true' EXIT

VERSION_NAME="$(node -e "console.log(require('$WORKTREE_DIR/mobile/app.json').expo.android.version)")"
VERSION_CODE="$(node -e "console.log(require('$WORKTREE_DIR/mobile/app.json').expo.android.versionCode)")"
APK_OUT="$REPO_ROOT/output/review-${VERSION_CODE}.apk"

echo "==> Building Android $VERSION_NAME (versionCode=$VERSION_CODE) @ $RELEASE_SHA"

cd "$WORKTREE_DIR/mobile"
npm ci
npm run typecheck
npm test

export REVIEW_BUILD_REVISION="$RELEASE_SHA"
npx expo prebuild --platform android --clean --no-install
cp "$KEYSTORE_SRC" "$WORKTREE_DIR/mobile/android/app/debug.keystore"

cd "$WORKTREE_DIR/mobile/android"
REVIEW_BUILD_REVISION="$RELEASE_SHA" ./gradlew assembleRelease

mkdir -p "$REPO_ROOT/output"
cp "$WORKTREE_DIR/mobile/android/app/build/outputs/apk/release/app-release.apk" "$APK_OUT"

LOCAL_SHA256="$(shasum -a 256 "$APK_OUT" | awk '{print $1}')"
echo "==> Built APK: $APK_OUT (sha256=$LOCAL_SHA256)"

# 校验包内 assets/app.config 的 buildRevision 与线上地址配置
python3 - "$APK_OUT" "$RELEASE_SHA" <<'PY'
import json, sys, zipfile
apk_path, expected_sha = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(apk_path) as zf:
    cfg = json.loads(zf.read("assets/app.config"))
extra = cfg.get("extra", {})
if extra.get("buildRevision") != expected_sha:
    raise SystemExit(f"ERROR: APK buildRevision={extra.get('buildRevision')} != {expected_sha}")
if extra.get("defaultApiUrl") != "https://review.studynote.me" or extra.get("allowLocalApi"):
    raise SystemExit(f"ERROR: Unexpected APK extra config: {extra}")
print("==> Verified assets/app.config: buildRevision & defaultApiUrl OK")
PY

# 本地若有 apksigner 则先校验签名指纹
APKSIGNER="$(ls -1 "${ANDROID_HOME:-$HOME/Library/Android/sdk}"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -n 1 || true)"
if [[ -n "$APKSIGNER" && -x "$APKSIGNER" ]]; then
  SIG_OUT="$("$APKSIGNER" verify --verbose --print-certs "$APK_OUT")"
  if ! grep -qi "$EXPECTED_SIGNER" <<<"$SIG_OUT"; then
    echo "ERROR: APK signing digest does not match expected official signer $EXPECTED_SIGNER" >&2
    exit 1
  fi
  echo "==> Verified local APK signature digest OK"
fi

# 上传到服务器并调用 review-api publish-android（校验签名/版本、上传 OSS、原子更新 latest.json）
SSH_ARGS=(-i "$IDENTITY" -o IdentitiesOnly=yes -o BatchMode=yes)
REMOTE_APK="/tmp/review-android-upload-${VERSION_CODE}-$$.apk"
NOTES_B64="$(printf '%s' "$RELEASE_NOTES" | base64 | tr -d '\n')"

echo "==> Uploading APK to $DEPLOY_SERVER:$REMOTE_APK ..."
scp "${SSH_ARGS[@]}" "$APK_OUT" "$DEPLOY_SERVER:$REMOTE_APK"

echo "==> Publishing Android release on server (OSS upload + latest.json)..."
ssh "${SSH_ARGS[@]}" "$DEPLOY_SERVER" bash -s -- "$REMOTE_APK" "$NOTES_B64" <<'REMOTE_SH'
set -euo pipefail
REMOTE_APK="$1"
NOTES_B64="$2"
trap 'rm -f "$REMOTE_APK"' EXIT
chmod 644 "$REMOTE_APK"
NOTES_TEXT="$(printf '%s' "$NOTES_B64" | base64 -d)"
su -s /bin/bash review-api -c '
  set -euo pipefail
  set -a
  source /etc/review-api.env
  set +a
  /opt/review-api/review-api publish-android "$1" "$2"
' -- "$REMOTE_APK" "$NOTES_TEXT"
REMOTE_SH

echo "==> Verifying live Android update manifest and download redirect..."
LIVE_JSON="$(curl -fsS https://review.studynote.me/downloads/android/latest.json)"
python3 - "$LIVE_JSON" "$VERSION_CODE" "$VERSION_NAME" "$RELEASE_SHA" "$LOCAL_SHA256" <<'PY'
import json, sys
data = json.loads(sys.argv[1])
exp_code, exp_name, exp_rev, exp_sha = int(sys.argv[2]), sys.argv[3], sys.argv[4], sys.argv[5]
assert data.get("versionCode") == exp_code, f"versionCode mismatch: {data.get('versionCode')} != {exp_code}"
assert data.get("versionName") == exp_name, f"versionName mismatch: {data.get('versionName')} != {exp_name}"
assert data.get("revision") == exp_rev, f"revision mismatch: {data.get('revision')} != {exp_rev}"
assert data.get("sha256") == exp_sha, f"sha256 mismatch: {data.get('sha256')} != {exp_sha}"
print(f"==> Live latest.json verified: v{exp_name} ({exp_code}), ossKey={data.get('ossKey')}")
PY

HTTP_STATUS="$(curl -s -o /dev/null -w '%{http_code}' "https://review.studynote.me/downloads/android/review-${VERSION_CODE}.apk")"
if [[ "$HTTP_STATUS" != "302" && "$HTTP_STATUS" != "200" ]]; then
  echo "ERROR: Unexpected HTTP status $HTTP_STATUS for /downloads/android/review-${VERSION_CODE}.apk" >&2
  exit 1
fi
echo "==> Download endpoint verified (HTTP $HTTP_STATUS)"
echo "==> Android release $VERSION_NAME ($VERSION_CODE) published successfully!"
