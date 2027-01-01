#!/usr/bin/env node
/**
 * Assign an uploaded iOS build to TestFlight beta group(s) via App Store Connect API.
 *
 * Usage:
 *   node mobile/scripts/assign-testflight-build.mjs <buildNumber> [groupName1,groupName2]
 *
 * Credentials default to the local private key outside Git (~/.private_keys/AuthKey_<KEY_ID>.p8).
 * Override with env vars: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH, ASC_APP_ID, ASC_BETA_GROUPS.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const APP_ID = process.env.ASC_APP_ID || '6847586365';
const KEY_ID = process.env.ASC_KEY_ID || 'Q3UJ756NM6';
const ISSUER_ID = process.env.ASC_ISSUER_ID || '26ea1f9f-830a-4cb7-8a57-22ecdada0773';
const KEY_PATH = process.env.ASC_KEY_PATH || path.join(os.homedir(), '.private_keys', `AuthKey_${KEY_ID}.p8`);

const buildNumber = process.argv[2];
const targetGroupsArg = process.argv[3] || process.env.ASC_BETA_GROUPS || 'Beta Testers';
const targetGroupNames = targetGroupsArg
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

if (!buildNumber) {
  console.error('Usage: node mobile/scripts/assign-testflight-build.mjs <buildNumber> [groupNames]');
  process.exit(1);
}
if (!fs.existsSync(KEY_PATH)) {
  console.error(`App Store Connect API key not found at ${KEY_PATH}`);
  process.exit(1);
}

const privateKey = fs.readFileSync(KEY_PATH, 'utf8');

function signJwt() {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: KEY_ID, typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ iss: ISSUER_ID, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' }),
  ).toString('base64url');
  const sig = crypto
    .sign('sha256', Buffer.from(`${header}.${payload}`), { key: privateKey, dsaEncoding: 'ieee-p1363' })
    .toString('base64url');
  return `${header}.${payload}.${sig}`;
}

async function asc(apiPath, options = {}) {
  const res = await fetch(`https://api.appstoreconnect.apple.com${apiPath}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${signJwt()}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  if (!res.ok) {
    throw new Error(`ASC ${options.method || 'GET'} ${apiPath} failed (${res.status}): ${JSON.stringify(json)}`);
  }
  return json;
}

async function waitForValidBuild(version) {
  const maxAttempts = 40;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await asc(
      `/v1/builds?filter[app]=${encodeURIComponent(APP_ID)}&filter[version]=${encodeURIComponent(version)}&sort=-uploadedDate&limit=5`,
    );
    const build = res?.data?.[0];
    if (build) {
      const state = build.attributes?.processingState;
      console.log(`Build ${version} (id=${build.id}) processingState=${state}`);
      if (state === 'VALID') {
        try {
          const detail = await asc(`/v1/builds/${encodeURIComponent(build.id)}/buildBetaDetail`);
          if (detail?.data) return build;
        } catch {
          console.log(`Waiting for buildBetaDetail to become available (${attempt}/${maxAttempts})...`);
        }
      }
      if (state === 'FAILED' || state === 'INVALID') {
        throw new Error(`Build ${version} ended in processingState=${state}`);
      }
    } else {
      console.log(`Waiting for build ${version} to appear on App Store Connect (${attempt}/${maxAttempts})...`);
    }
    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 15_000));
    }
  }
  throw new Error(`Timed out waiting for build ${version} to finish processing`);
}

async function main() {
  const build = await waitForValidBuild(buildNumber);
  const groupsRes = await asc(`/v1/apps/${encodeURIComponent(APP_ID)}/betaGroups?limit=50`);
  const allGroups = groupsRes?.data || [];

  for (const name of targetGroupNames) {
    const group = allGroups.find((g) => g.attributes?.name === name);
    if (!group) {
      throw new Error(`Beta group "${name}" not found. Available: ${allGroups.map((g) => g.attributes?.name).join(', ')}`);
    }
    await asc(`/v1/betaGroups/${encodeURIComponent(group.id)}/relationships/builds`, {
      method: 'POST',
      body: JSON.stringify({ data: [{ type: 'builds', id: build.id }] }),
    });
    console.log(`Assigned build ${buildNumber} (${build.id}) -> "${name}" (${group.id})`);
  }

  const detail = await asc(`/v1/builds/${encodeURIComponent(build.id)}/buildBetaDetail`);
  const extState = detail?.data?.attributes?.externalBuildState;
  if (extState === 'READY_FOR_BETA_SUBMISSION') {
    await asc('/v1/betaAppReviewSubmissions', {
      method: 'POST',
      body: JSON.stringify({
        data: {
          type: 'betaAppReviewSubmissions',
          relationships: { build: { data: { type: 'builds', id: build.id } } },
        },
      }),
    });
    const after = await asc(`/v1/builds/${encodeURIComponent(build.id)}/buildBetaDetail`);
    console.log(`Submitted for beta distribution -> externalBuildState=${after?.data?.attributes?.externalBuildState}`);
  } else {
    console.log(`Current externalBuildState=${extState}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
